import { writable, get } from "svelte/store";
import { batchDecrypt } from "./messages";
import { getCurrentAccount } from "$lib/stores/accounts";
import { getSystemText, getAttachText } from "$lib/utils/attachs";
import { stripBgMarkerElements, parseBgMarker } from "$lib/utils/bgMarker";
import { parseStegoMessage } from "$lib/formatting/stego";
import "$lib/formatting/colorStego";

const chatDecodedStores = new Map();
const checkedPlaintextByChat = new Map();
const inFlightByChat = new Map();

export function getMessageSignature(msg) {
  if (!msg || msg.id == null) return "";
  const text = typeof msg.text === "string" ? msg.text : "";
  const edited = msg.edited || msg.status === "EDITED" ? "1" : "0";
  const editTime = msg.edited_at || msg.editTime || "";
  return `${msg.id}:${edited}:${editTime}:${text}`;
}

export function getChatDecodedStore(chatId) {
  if (chatId == null) return writable({});
  const key = String(chatId);
  let store = chatDecodedStores.get(key);
  if (!store) {
    store = writable({});
    chatDecodedStores.set(key, store);
  }
  return store;
}

export function clearDecodedMessageCache(chatId = null) {
  if (chatId != null) {
    const key = String(chatId);
    const store = chatDecodedStores.get(key);
    if (store) store.set({});
    checkedPlaintextByChat.delete(key);
    return;
  }
  for (const store of chatDecodedStores.values()) {
    store.set({});
  }
  checkedPlaintextByChat.clear();
}

export function setDecodedMessage(chatId, msg, dto) {
  if (chatId == null || !msg || msg.id == null || !dto) return;
  const chatKey = String(chatId);
  const msgId = String(msg.id);
  const sig = getMessageSignature(msg);

  let checked = checkedPlaintextByChat.get(chatKey);
  if (checked) checked.delete(msgId);

  const store = getChatDecodedStore(chatKey);
  store.update((curr) => ({
    ...curr,
    [msgId]: { ...dto, _sig: sig },
  }));
}

export function setDecodedMessagesMap(chatId, messages, updates) {
  if (chatId == null || !updates || typeof updates !== "object") return;
  const chatKey = String(chatId);
  const sigById = new Map();
  for (const m of messages || []) {
    if (m?.id != null) sigById.set(String(m.id), getMessageSignature(m));
  }

  let checked = checkedPlaintextByChat.get(chatKey);
  const store = getChatDecodedStore(chatKey);
  store.update((curr) => {
    let changed = false;
    const next = { ...curr };
    for (const [idStr, dto] of Object.entries(updates)) {
      if (!dto) continue;
      if (checked) checked.delete(idStr);
      const sig = sigById.get(idStr) ?? dto._sig ?? "";
      next[idStr] = { ...dto, _sig: sig };
      changed = true;
    }
    return changed ? next : curr;
  });
}

export function getDecodedEntry(chatId, msg) {
  if (chatId == null || !msg || msg.id == null) return null;
  const map = get(getChatDecodedStore(chatId));
  const entry = map?.[String(msg.id)];
  if (!entry) return null;
  if (entry._sig && entry._sig !== getMessageSignature(msg)) {
    return null;
  }
  return entry;
}

export function isDecodedEntryFresh(entry, msg) {
  if (!entry || !msg) return false;
  if (entry.error) return false;
  if (!entry._sig) return true;
  return entry._sig === getMessageSignature(msg);
}

export async function decryptMessages(accountId, chatId, messages, password = null) {
  if (chatId == null || !Array.isArray(messages) || !messages.length) return {};

  const chatKey = String(chatId);
  const store = getChatDecodedStore(chatKey);
  const currentMap = get(store) || {};

  let checked = checkedPlaintextByChat.get(chatKey);
  if (!checked) {
    checked = new Map();
    checkedPlaintextByChat.set(chatKey, checked);
  }

  let inFlight = inFlightByChat.get(chatKey);
  if (!inFlight) {
    inFlight = new Map();
    inFlightByChat.set(chatKey, inFlight);
  }

  const toDecode = [];
  const awaitedPromises = [];

  for (const msg of messages) {
    if (!msg || msg.id == null) continue;
    const rawText = typeof msg.text === "string" ? msg.text.trim() : "";
    if (!rawText) continue;

    const idStr = String(msg.id);
    const sig = getMessageSignature(msg);

    const existing = currentMap[idStr];
    if (existing && !existing.error && (!existing._sig || existing._sig === sig)) {
      continue;
    }
    if (!existing && checked.get(idStr) === sig) {
      continue;
    }
    const inflightEntry = inFlight.get(idStr);
    if (inflightEntry && inflightEntry.sig === sig) {
      awaitedPromises.push(inflightEntry.promise);
      continue;
    }

    toDecode.push(msg);
  }

  if (toDecode.length) {
    let effAccountId = Number(accountId || 0);
    if (!effAccountId) {
      const acc = await getCurrentAccount().catch(() => null);
      effAccountId = Number(acc?.id || 0);
    }

    if (effAccountId) {
      const batchPromise = (async () => {
        try {
          const updates = await batchDecrypt(effAccountId, Number(chatId), toDecode, password).catch(() => ({}));
          for (const msg of toDecode) {
            const idStr = String(msg.id);
            const sig = getMessageSignature(msg);
            if (!updates?.[idStr]) {
              checked.set(idStr, sig);
            } else {
              checked.delete(idStr);
            }
          }
          setDecodedMessagesMap(chatId, toDecode, updates);
          return updates || {};
        } finally {
          for (const msg of toDecode) {
            const idStr = String(msg.id);
            const sig = getMessageSignature(msg);
            const cur = inFlight.get(idStr);
            if (cur && cur.sig === sig) {
              inFlight.delete(idStr);
            }
          }
        }
      })();

      for (const msg of toDecode) {
        inFlight.set(String(msg.id), { sig: getMessageSignature(msg), promise: batchPromise });
      }
      awaitedPromises.push(batchPromise);
    }
  }

  if (awaitedPromises.length) {
    await Promise.all(awaitedPromises);
  }

  const latestMap = get(store) || {};
  const result = {};
  for (const msg of messages) {
    if (msg?.id == null) continue;
    const idStr = String(msg.id);
    if (latestMap[idStr]) {
      result[idStr] = latestMap[idStr];
    }
  }
  return result;
}

export function getEncryptedMediaPreviewLabel(media) {
  if (!media) return "";
  const t = String(media.media_type || "").toUpperCase();
  if (t === "PHOTO" || t === "IMAGE") return "Изображение";
  if (t === "VIDEO") return media.video_type === 1 ? "Видеосообщение" : "Видео";
  if (t === "AUDIO" || t === "VOICE") return "Голосовое сообщение";
  if (t === "STICKER") return "Стикер";
  return media.name || "Файл";
}

export function resolveMessageView(msg, decodedDto = null, options = {}) {
  const { isMe = false, chat = null } = options;

  if (!msg) {
    return {
      rawSource: "",
      cleanText: "",
      elements: [],
      bgMarkerMeta: null,
      effectiveAttaches: [],
      isE2eDisable: false,
      isCryptoError: false,
      isHandshakeRequest: false,
      isHandshakeAccept: false,
      previewText: "",
      previewAttachLabel: "",
    };
  }

  const freshDecoded = isDecodedEntryFresh(decodedDto, msg) || decodedDto?.error ? decodedDto : null;
  const rawSource = freshDecoded ? (freshDecoded.text ?? "") : (msg.text || "");
  const bgMarkerMeta = parseBgMarker(rawSource, msg.elements);
  const bgStripped = stripBgMarkerElements(rawSource, msg.elements);
  const cleanFromStego = parseStegoMessage(bgStripped.cleanText, bgStripped.elements);

  const cleanText = bgStripped.cleanText;
  const elements = bgStripped.elements;

  const isE2eDisable = Boolean(cleanText && cleanText.includes('"e2e_control":"disable"'));
  const isCryptoError = Boolean(freshDecoded?.error);
  const isHandshakeRequest = Boolean(freshDecoded?.is_handshake_request);
  const isHandshakeAccept = Boolean(freshDecoded?.is_handshake_accept);

  const decryptedMediaList =
    Array.isArray(freshDecoded?.media_list) && freshDecoded.media_list.length > 0
      ? freshDecoded.media_list
      : freshDecoded?.media
        ? [freshDecoded.media]
        : [];

  let effectiveAttaches = Array.isArray(msg.attaches) ? msg.attaches : [];
  if (effectiveAttaches.length && decryptedMediaList.length > 0) {
    const mediaByIndex = new Map();
    for (const m of decryptedMediaList) {
      if (m) mediaByIndex.set(m.attach_index ?? 0, m);
    }
    effectiveAttaches = effectiveAttaches.map((att, idx) => {
      const media = mediaByIndex.get(idx);
      if (!media) return att;
      const resolvedType = media.media_type || att._type || "FILE";
      return {
        ...att,
        _type: resolvedType,
        type: resolvedType,
        originalType: media.media_type,
        name: media.name || att.name,
        size: media.size || att.size,
        mime: media.mime || att.mime,
        width: media.width ?? att.width,
        height: media.height ?? att.height,
        duration: media.duration ?? att.duration,
        wave: media.wave ?? att.wave,
        videoType: media.video_type ?? att.videoType,
        color: media.color || null,
        isEncryptedMedia: true,
        encryptedAttach: att,
        localPath: att.localPath || (isMe ? att.path : null),
      };
    });
  }

  let previewText = "";
  if (msg.deleted) {
    previewText = "Сообщение удалено";
  } else if (isHandshakeRequest) {
    previewText = "Запрос секретного чата";
  } else if (isHandshakeAccept) {
    previewText = "Секретный чат";
  } else if (isE2eDisable) {
    previewText = isMe ? "Вы отключили сквозное шифрование" : "Собеседник отключил сквозное шифрование";
  } else if (isCryptoError) {
    previewText = "Зашифрованное сообщение";
  } else if (bgMarkerMeta && !cleanFromStego.cleanText.trim()) {
    previewText = "Фон чата Max+";
  } else {
    const base = cleanFromStego.cleanText || getSystemText(msg, false) || "";
    previewText = typeof base === "string" ? base.replace(/<[^>]*>/g, "").trim() : "";
  }

  const previewAttachLabel = decryptedMediaList.length > 0
    ? getEncryptedMediaPreviewLabel(decryptedMediaList[0])
    : (getAttachText(chat, msg) || "");

  return {
    rawSource,
    cleanText,
    elements,
    bgMarkerMeta,
    effectiveAttaches,
    isE2eDisable,
    isCryptoError,
    isHandshakeRequest,
    isHandshakeAccept,
    previewText,
    previewAttachLabel,
  };
}
