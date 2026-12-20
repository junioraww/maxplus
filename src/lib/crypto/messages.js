import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { getProxiedMediaUrl } from "$lib/utils/images";
import { CryptoPluginRegistry } from "./plugins";
import { ensureBuiltinCryptoPlugins } from "./builtinPlugins";

ensureBuiltinCryptoPlugins();

const PROTOCOL_VERSION = 1;
const CUSTOM_CIPHER_MAGIC = 0xc0;

function toUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) return new Uint8Array(value);
  return null;
}

function isPacketBytes(bytes) {
  return Boolean(bytes && bytes.length > 0 && ((bytes[0] >> 6) & 0x03) === PROTOCOL_VERSION);
}

export function packCustomCipherEnvelope(cipherId, payloadBytes) {
  const idBytes = new TextEncoder().encode(String(cipherId));
  if (idBytes.length === 0 || idBytes.length > 0xffff) {
    throw new Error(`Invalid cipher id length for "${cipherId}"`);
  }
  const body = toUint8Array(payloadBytes) || new TextEncoder().encode(String(payloadBytes ?? ""));
  const out = new Uint8Array(3 + idBytes.length + body.length);
  out[0] = CUSTOM_CIPHER_MAGIC;
  out[1] = (idBytes.length >> 8) & 0xff;
  out[2] = idBytes.length & 0xff;
  out.set(idBytes, 3);
  out.set(body, 3 + idBytes.length);
  return out;
}

export function unpackCustomCipherEnvelope(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== CUSTOM_CIPHER_MAGIC) return null;
  const idLen = (bytes[1] << 8) | bytes[2];
  if (idLen === 0 || 3 + idLen > bytes.length) return null;
  const cipherId = new TextDecoder().decode(bytes.subarray(3, 3 + idLen));
  const payloadBytes = bytes.subarray(3 + idLen);
  return { cipherId, payloadBytes };
}

export function resolveChatCryptoConfig(settings = null) {
  ensureBuiltinCryptoPlugins();
  const s = settings || {};
  const hasSession = Boolean(s?.session?.shared_secret || s?.session?.fingerprint || s?.keys?.current);
  const password = s?.password || null;
  const hasPassword = Boolean(password);
  const isE2eActive = Boolean(hasSession || hasPassword);

  const rawCipher = s?.cipher || "v1";
  const cipherId = rawCipher === "v2" ? "v1" : rawCipher;
  const cipherMeta = CryptoPluginRegistry.getCipherMeta(cipherId);
  const cipherMissing = Boolean(cipherId && cipherId !== "v1" && !cipherMeta);

  const explicitObf = s?.obfs ?? s?.obfuscation;
  let defaultE2eObf = "none";
  if (isE2eActive) {
    if (CryptoPluginRegistry.hasObfuscator("ru")) {
      defaultE2eObf = "ru";
    } else {
      const firstActive = CryptoPluginRegistry.listObfuscators({ includeNone: false })[0];
      defaultE2eObf = firstActive?.id || "none";
    }
  }
  const rawObf = explicitObf ?? defaultE2eObf;
  const obf = rawObf || "none";
  const obfMeta = CryptoPluginRegistry.getObfuscatorMeta(obf);
  const obfMissing = Boolean(obf && obf !== "none" && !obfMeta);
  const hasObf = Boolean(obf && obf !== "none");

  return {
    hasSession,
    password,
    hasPassword,
    isE2eActive,
    cipherId,
    cipherMeta,
    cipherMissing,
    obf,
    obfMeta,
    obfMissing,
    hasObf,
    isActive: Boolean(isE2eActive || hasObf || (cipherId && cipherId !== "v1")),
  };
}

async function prepareMatchingObfuscators(texts, { onlyNonNative = false } = {}) {
  const entries = CryptoPluginRegistry.listObfuscators({ includeHidden: true, includeNone: false });
  const tasks = [];
  for (const entry of entries) {
    if (onlyNonNative && entry.native) continue;
    if (typeof entry.prepare !== "function") continue;
    const anyCandidate = entry.quickCheck
      ? texts.some((t) => typeof t === "string" && entry.quickCheck(t))
      : texts.length > 0;
    if (anyCandidate) {
      tasks.push(entry.prepare().catch(() => {}));
    }
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

export async function detectObfuscation(text) {
  if (!text || typeof text !== "string") return null;
  ensureBuiltinCryptoPlugins();
  await prepareMatchingObfuscators([text]);

  const pluginMatch = CryptoPluginRegistry.findObfuscator(text);
  if (pluginMatch) {
    const isBuiltin = Boolean(pluginMatch.meta?.native || pluginMatch.meta?.builtin);
    return { name: pluginMatch.name, plugin: !isBuiltin };
  }

  return null;
}

export async function obfuscate(bytesOrText, obfuscatorName) {
  ensureBuiltinCryptoPlugins();
  if (CryptoPluginRegistry.hasObfuscator(obfuscatorName)) {
    const meta = CryptoPluginRegistry.getObfuscatorMeta(obfuscatorName);
    return meta.handler.obfuscate(bytesOrText);
  }
  return bytesOrText;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function makeDecryptedErrorDto(rawText, obfName, err) {
  const errMsg = String(err?.message || err || "Decryption error");
  return {
    text: `<b style="color:#f66">Ошибка!</b> ${escapeHtml(errMsg)}`,
    obf: obfName || null,
    is_encrypted: true,
    media: null,
    media_list: [],
    is_handshake_request: false,
    is_handshake_accept: false,
    handshake_data: null,
    error: errMsg,
    raw_text: rawText,
  };
}

async function decryptCustomCipherItem(envelope, obfName, msg, account, chatId, password) {
  const cipherHandler = CryptoPluginRegistry.getCipher(envelope.cipherId);
  if (!cipherHandler || typeof cipherHandler.decrypt !== "function") {
    return makeDecryptedErrorDto(
      msg.text,
      obfName,
      `Алгоритм шифрования "${envelope.cipherId}" не найден (плагин не установлен или отключен)`
    );
  }
  try {
    const dec = await cipherHandler.decrypt(envelope.payloadBytes, {
      account: Number(account),
      chatId: Number(chatId),
      msg,
      password: password || null,
    });
    if (typeof dec === "string") {
      return {
        text: dec,
        obf: obfName || null,
        cipher: envelope.cipherId,
        is_encrypted: true,
        media: null,
        media_list: [],
        is_handshake_request: false,
        is_handshake_accept: false,
        handshake_data: null,
        error: null,
      };
    }
    return {
      text: String(dec?.text ?? ""),
      obf: obfName || null,
      cipher: envelope.cipherId,
      is_encrypted: dec?.is_encrypted ?? true,
      media: dec?.media || null,
      media_list: Array.isArray(dec?.media_list) ? dec.media_list : [],
      is_handshake_request: Boolean(dec?.is_handshake_request),
      is_handshake_accept: Boolean(dec?.is_handshake_accept),
      handshake_data: dec?.handshake_data || null,
      error: dec?.error || null,
    };
  } catch (e) {
    return makeDecryptedErrorDto(msg.text, obfName, e);
  }
}

export async function batchDecrypt(account, chatId, messages, password = null) {
  if (!messages || !messages.length) return {};
  ensureBuiltinCryptoPlugins();

  const payloadMessages = messages.map((m) => ({
    id: m.id,
    text: m.text,
    sender: m.sender,
    time: m.time || m.created_at || null,
  }));

  const rustDecrypted = await invoke("batch_decrypt_messages", {
    account: Number(account),
    chatId: Number(chatId),
    messages: payloadMessages,
    password: password || null,
  });

  for (const [id, dec] of Object.entries(rustDecrypted)) {
    if (dec?.media) {
      console.log("[E2E Decrypted Media]", {
        messageId: id,
        realFileName: dec.media.name,
        size: dec.media.size,
        mediaType: dec.media.media_type,
        color: dec.media.color,
        metaText: dec.text,
      });
    }
  }

  const remaining = messages.filter((m) => !rustDecrypted[String(m.id)]);
  if (remaining.length === 0) return rustDecrypted;

  await prepareMatchingObfuscators(
    remaining.map((m) => m.text),
    { onlyNonNative: true }
  );

  const rawPacketItems = [];
  const customCipherTasks = [];
  const msgById = new Map(remaining.map((m) => [String(m.id), m]));

  // 1) JS/WASM obfuscator plugins
  const unresolvedAfterJsObf = [];
  for (const msg of remaining) {
    const msgId = String(msg.id);
    const pluginMatch = CryptoPluginRegistry.findObfuscator(msg.text, { onlyNonNative: true });
    if (!pluginMatch) {
      unresolvedAfterJsObf.push(msg);
      continue;
    }

    try {
      const recovered = await pluginMatch.handler.deobfuscate(msg.text);
      const bytes = toUint8Array(recovered);
      if (bytes) {
        if (isPacketBytes(bytes)) {
          rawPacketItems.push({
            id: msg.id,
            bytes: Array.from(bytes),
            obf: pluginMatch.name,
            time: msg.time || msg.created_at || null,
          });
        } else {
          const envelope = unpackCustomCipherEnvelope(bytes);
          if (envelope) {
            customCipherTasks.push({ msgId, msg, obfName: pluginMatch.name, envelope });
          } else {
            let decodedText = null;
            try {
              const candidate = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
              if (!/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(candidate)) {
                decodedText = candidate;
              }
            } catch {}
            if (decodedText !== null) {
              rustDecrypted[msgId] = {
                text: decodedText,
                obf: pluginMatch.name,
                is_encrypted: true,
                media: null,
                media_list: [],
                is_handshake_request: false,
                is_handshake_accept: false,
                handshake_data: null,
                error: null,
              };
            } else if (!pluginMatch.meta?.builtin) {
              rustDecrypted[msgId] = makeDecryptedErrorDto(msg.text, pluginMatch.name, "Invalid UTF-8 payload");
            }
          }
        }
      } else {
        rustDecrypted[msgId] = {
          text: String(recovered ?? ""),
          obf: pluginMatch.name,
          is_encrypted: true,
          media: null,
          media_list: [],
          is_handshake_request: false,
          is_handshake_accept: false,
          handshake_data: null,
          error: null,
        };
      }
    } catch (e) {
      if (!pluginMatch.meta?.builtin) {
        rustDecrypted[msgId] = makeDecryptedErrorDto(msg.text, pluginMatch.name, e);
      }
    }
  }

  // 2) Check if any remaining messages are raw-b64 custom-cipher envelopes (even if cipher plugin is disabled)
  if (unresolvedAfterJsObf.length > 0) {
    const noneHandler = CryptoPluginRegistry.getObfuscator("none");
    if (noneHandler) {
      for (const m of unresolvedAfterJsObf) {
        const msgId = String(m.id);
        if (typeof m.text !== "string") continue;
        try {
          const b = noneHandler.deobfuscate(m.text);
          const envelope = unpackCustomCipherEnvelope(b);
          if (envelope) {
            customCipherTasks.push({ msgId, msg: m, obfName: null, envelope });
          }
        } catch {}
      }
    }
  }

  // 3) Single-IPC batch decrypt for all JS/WASM-recovered packets
  if (rawPacketItems.length > 0) {
    const decodedPackets = await invoke("batch_decrypt_bytes", {
      account: Number(account),
      chatId: Number(chatId),
      items: rawPacketItems,
      password: password || null,
    });
    Object.assign(rustDecrypted, decodedPackets);
  }

  // 4) Decrypt custom-cipher envelopes
  if (customCipherTasks.length > 0) {
    let effectivePassword = password || null;
    if (!effectivePassword && chatId != null && typeof window !== "undefined") {
      try {
        const [{ get }, { getChatSettings }] = await Promise.all([
          import("svelte/store"),
          import("$lib/stores/messages"),
        ]);
        const storedPwd = get(getChatSettings(Number(chatId)))?.password;
        if (storedPwd) effectivePassword = storedPwd;
      } catch {}
    }
    const resolved = await Promise.all(
      customCipherTasks.map(async ({ msgId, msg, obfName, envelope }) => [
        msgId,
        await decryptCustomCipherItem(envelope, obfName, msg, account, chatId, effectivePassword),
      ])
    );
    for (const [id, dto] of resolved) {
      rustDecrypted[id] = dto;
    }
  }

  return rustDecrypted;
}

export async function encryptMessage({
  account,
  chatId,
  text = "",
  media = null,
  mediaList = null,
  password = null,
  useSession = false,
  obf = null,
  cipher = null,
}) {
  ensureBuiltinCryptoPlugins();
  const rawCipher = cipher || "v1";
  const targetCipher = rawCipher === "v2" ? "v1" : rawCipher;
  const targetObf = obf || "none";
  const obfMeta = CryptoPluginRegistry.getObfuscatorMeta(targetObf);
  const isNativeObf = targetObf === "none" || Boolean(obfMeta?.native);

  if (targetCipher === "v1" && isNativeObf) {
    return invoke("encrypt_message", {
      account: Number(account),
      chatId: Number(chatId),
      text,
      media: media || null,
      mediaList: Array.isArray(mediaList) && mediaList.length > 0 ? mediaList : null,
      password: password || null,
      useSession: Boolean(useSession),
      obf: targetObf,
    });
  }

  let packetBytes;
  if (targetCipher === "v1") {
    const rawArr = await invoke("pack_message_bytes", {
      account: Number(account),
      chatId: Number(chatId),
      text,
      media: media || null,
      mediaList: Array.isArray(mediaList) && mediaList.length > 0 ? mediaList : null,
      password: password || null,
      useSession: Boolean(useSession),
    });
    packetBytes = toUint8Array(rawArr);
  } else {
    const cipherMeta = CryptoPluginRegistry.getCipherMeta(targetCipher);
    if (!cipherMeta || typeof cipherMeta.encrypt !== "function") {
      throw new Error(`Алгоритм шифрования "${targetCipher}" не найден или отключен`);
    }
    const rawCipherOut = await cipherMeta.encrypt(
      {
        text,
        media: media || null,
        mediaList: Array.isArray(mediaList) && mediaList.length > 0 ? mediaList : null,
        password: password || null,
        useSession: Boolean(useSession),
      },
      { account: Number(account), chatId: Number(chatId) }
    );
    packetBytes = packCustomCipherEnvelope(targetCipher, rawCipherOut);
  }

  if (targetObf !== "none" && !obfMeta) {
    throw new Error(`Плагин маскировки "${targetObf}" не найден или отключен`);
  }
  return obfuscate(packetBytes, targetObf);
}

const DECOY_BASENAMES = [
  "document_scan",
  "report_draft",
  "financial_statement",
  "project_overview",
  "presentation_summary",
  "meeting_notes",
  "invoice_archive",
  "specs_v2",
  "contract_agreement",
  "lecture_summary",
  "research_data",
  "quarterly_review",
  "system_log",
  "backup_archive",
  "budget_overview"
];

const DECOY_FORMATS = {
  pdf: { ext: "pdf", mime: "application/pdf" },
  docx: { ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  xlsx: { ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  mp3: { ext: "mp3", mime: "audio/mpeg" },
  ogg: { ext: "ogg", mime: "audio/ogg" }
};

export async function extractDominantColor(filePath) {
  if (!filePath) return "#3a506b";
  const cleanPath = String(filePath).replace(/^file:\/\//, "");

  if (typeof document !== "undefined") {
    try {
      const hex = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 1200);
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
          clearTimeout(timer);
          try {
            const canvas = document.createElement("canvas");
            canvas.width = 1;
            canvas.height = 1;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (!ctx) { resolve(null); return; }
            ctx.drawImage(img, 0, 0, 1, 1);
            const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
            const res = "#" + [r, g, b].map(x => x.toString(16).padStart(2, "0")).join("");
            resolve(res);
          } catch {
            resolve(null);
          }
        };
        img.onerror = () => {
          clearTimeout(timer);
          resolve(null);
        };
        img.src = typeof convertFileSrc === "function" ? convertFileSrc(cleanPath) : cleanPath;
      });
      if (hex) return hex;
    } catch (_) {}
  }

  let hash = 0;
  for (let i = 0; i < cleanPath.length; i++) {
    hash = ((hash << 5) - hash) + cleanPath.charCodeAt(i);
    hash |= 0;
  }
  const fallbackColors = [
    "#3a506b", "#5bc0be", "#1c2541", "#4a4e69",
    "#2b2d42", "#8d99ae", "#386641", "#6a4c93",
    "#197278", "#c44900", "#5c4d7d", "#283618"
  ];
  return fallbackColors[Math.abs(hash) % fallbackColors.length];
}

export async function encryptMediaAttachment({
  account,
  chatId,
  attach,
  password = null,
}) {
  const origType = attach._type || attach.type || "FILE";
  const origName = attach.name || (
    origType === "PHOTO" ? "photo.jpg" :
    origType === "AUDIO" ? "audio.ogg" :
    origType === "VIDEO" ? "video.mp4" : "file"
  );
  const origMime = attach.mime || (
    origType === "PHOTO" ? "image/jpeg" :
    origType === "AUDIO" ? "audio/ogg" :
    origType === "VIDEO" ? "video/mp4" : "application/octet-stream"
  );

  let possibleTypes = ["pdf", "docx", "xlsx"];
  if (origType === "AUDIO") {
    possibleTypes = ["mp3", "ogg"];
  } else if (origType === "VIDEO") {
    possibleTypes = ["docx", "pdf", "xlsx"];
  }
  const dummyType = possibleTypes[Math.floor(Math.random() * possibleTypes.length)];
  const formatInfo = DECOY_FORMATS[dummyType] || DECOY_FORMATS.pdf;
  const baseName = DECOY_BASENAMES[Math.floor(Math.random() * DECOY_BASENAMES.length)];
  const decoyName = `${baseName}.${formatInfo.ext}`;
  const decoyMime = formatInfo.mime;

  const targetPath = attach.path || attach.localPath;

  let color = null;
  let probedW = attach.width ? Number(attach.width) : null;
  let probedH = attach.height ? Number(attach.height) : null;

  if (origType === "PHOTO") {
    color = await extractDominantColor(targetPath);
  } else if (origType === "VIDEO" && (!probedW || !probedH) && typeof document !== "undefined" && targetPath) {
    const dims = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 1200);
      const vid = document.createElement("video");
      vid.preload = "metadata";
      vid.muted = true;
      vid.playsInline = true;
      const cleanup = () => {
        clearTimeout(timer);
        vid.onloadedmetadata = null;
        vid.onerror = null;
        vid.removeAttribute("src");
        vid.load();
      };
      vid.onloadedmetadata = () => {
        const w = Number(vid.videoWidth) || 0;
        const h = Number(vid.videoHeight) || 0;
        cleanup();
        resolve(w > 0 && h > 0 ? { width: w, height: h } : null);
      };
      vid.onerror = () => {
        cleanup();
        resolve(null);
      };
      vid.src = getProxiedMediaUrl(targetPath) || convertFileSrc(String(targetPath).replace(/^file:\/\//, ""));
    }).catch(() => null);
    if (dims) {
      probedW = dims.width;
      probedH = dims.height;
    }
  }

  const encPath = await invoke("encrypt_media_file", {
    account: Number(account),
    chatId: Number(chatId),
    filePath: targetPath,
    dummyType,
    password: password || null,
  });

  const mediaDescriptor = {
    attach_index: 0,
    name: origName,
    mime: origMime,
    media_type: origType,
    size: Number(attach.size || 0),
    width: probedW,
    height: probedH,
    duration: attach.duration ? Number(attach.duration) : null,
    wave: Array.isArray(attach.wave) ? attach.wave : null,
    video_type: attach.videoType != null ? Number(attach.videoType) : (attach.video_type != null ? Number(attach.video_type) : null),
    color: color || null,
  };

  console.log("[E2E Encrypted Media]", {
    realFileName: origName,
    size: mediaDescriptor.size,
    mediaType: origType,
    color,
    targetPath,
    decoyName,
    dummyType,
  });

  const uploadAttach = {
    type: "FILE",
    path: encPath,
    name: decoyName,
    mime: decoyMime,
  };

  return { uploadAttach, mediaDescriptor };
}
