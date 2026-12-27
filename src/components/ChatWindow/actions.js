import API, {
  currentUser,
  currentRealChats,
} from "$lib/stores/api";
import {
  getChat,
  saveChats,
} from "$lib/stores/messages";
import { getCurrentAccount } from "$lib/stores/accounts";
import { encryptMessage, resolveChatCryptoConfig } from "$lib/crypto/messages";
import { setDecodedMessage } from "$lib/crypto/messageCache";
import { get } from "svelte/store";
import { showAlert } from "$lib/utils/alert";
import { parseApiError } from "$lib/utils/errors";
import { openRestrictedSendSheet } from "./RestrictedSendSheet.svelte";
import { markLocalReaction } from "$lib/stores/reactions";

export async function sendMessage(
  chat,
  chatSettings,
  messages,
  newMessage,
  replyTo,
  attaches,
  elements,
  forceObfuscation = false,
  mediaDescriptor = null,
  decodedMessagesStore = null
) {
  if (!newMessage?.trim() && (!attaches || !attaches.length)) return;
  const originalPlaintext = newMessage ? newMessage.trim() : "";
  let text = originalPlaintext;

  const settings = get(chatSettings) || {};
  const cfg = resolveChatCryptoConfig(settings);
  const { hasSession, password, isE2eActive, obf, hasObf, cipherId, isActive } = cfg;

  let effectiveMediaList = Array.isArray(mediaDescriptor)
    ? mediaDescriptor.filter(Boolean)
    : mediaDescriptor
      ? [mediaDescriptor]
      : [];
  if (effectiveMediaList.length === 0 && attaches?.length && isActive) {
    const firstAttach = attaches[0];
    effectiveMediaList = [{
      attach_index: 0,
      name: firstAttach.name || "attachment",
      mime: firstAttach.mime || "application/octet-stream",
      media_type: firstAttach._type || firstAttach.type || "FILE",
      size: Number(firstAttach.size || 0),
      width: firstAttach.width ? Number(firstAttach.width) : null,
      height: firstAttach.height ? Number(firstAttach.height) : null,
      duration: firstAttach.duration ? Number(firstAttach.duration) : null,
      wave: Array.isArray(firstAttach.wave) ? firstAttach.wave : null,
      video_type: firstAttach.videoType != null ? Number(firstAttach.videoType) : null,
    }];
  }
  const effectiveMedia = effectiveMediaList[0] || null;

  if (!forceObfuscation && isActive) {
    const account = await getCurrentAccount();
    text = await encryptMessage({
      account: Number(account?.id || 0),
      chatId: Number(chat.id),
      text,
      media: effectiveMedia,
      mediaList: effectiveMediaList,
      password,
      useSession: hasSession,
      obf,
      cipher: cipherId,
    });
  }
  const chatId = chat.id;
  const id = Date.now();
  const cid = -id;

  const plainEntry = (!forceObfuscation && isActive) ? {
    text: originalPlaintext,
    media: effectiveMedia,
    media_list: effectiveMediaList,
    is_encrypted: true,
    obf: obf,
    cipher: cipherId,
    error: null,
  } : null;

  if (decodedMessagesStore && plainEntry) {
    decodedMessagesStore.update((curr) => ({
      ...curr,
      [String(id)]: plainEntry,
      [String(cid)]: plainEntry,
    }));
  }

  const displayMessageEarlyEntry = {
    id,
    cid,
    chatId: chat.id,
    text,
    sender: get(currentUser),
    reactionInfo: {},
    attaches: (attaches || []).map((a, idx) => {
      if (effectiveMedia && idx === (effectiveMedia.attach_index ?? 0)) {
        return {
          ...a,
          localPath: a.path || a.localPath,
        };
      }
      return a;
    }),
    elements,
    type: "USER",
    time: Date.now(),
    ...(replyTo && { link: { type: "REPLY", messageId: replyTo } }),
    status: 0,
    sending: true,
    retryPayload: {
      text: originalPlaintext,
      replyTo,
      attaches,
      elements,
      forceObfuscation,
      mediaDescriptor,
    },
  };

  if (messages?.update) {
    messages.update((msgs) => [...msgs, displayMessageEarlyEntry]);
  }
  const chatCache = getChat(chat.id);
  chatCache.receivedMessage.set(displayMessageEarlyEntry);

  const params = {
    notify: true,
    cid,
    replyTo,
    attaches,
    elements: !forceObfuscation && isActive ? [] : elements,
    detectShare: !(isE2eActive || hasObf || (attaches && attaches.length > 0)),
  };

  const markFailed = (errorText = "Не удалось отправить сообщение") => {
    let failedSnapshot = null;
    if (messages?.update) {
      messages.update((msgs) => {
        const idx = msgs.findIndex((x) => String(x.id) === String(id));
        if (idx !== -1) {
          failedSnapshot = {
            ...msgs[idx],
            sending: false,
            status: "failed",
            error: errorText,
          };
          msgs[idx] = failedSnapshot;
        }
        return [...msgs];
      });
    }
    if (failedSnapshot) {
      chatCache.receivedMessage.set(failedSnapshot);
    }
  };

  const isAttachmentNotReady = (obj) => {
    const code = obj?.error || obj?.payload?.error || "";
    if (code === "attachment.not.ready") return true;
    const rawText = typeof obj?.text === "string" ? obj.text : "";
    return rawText.includes("attachment.not.ready");
  };

  const waitAttachReadyOrDelay = async () => {
    const api = get(API);
    const pendingIds = (params.attaches || [])
      .map((a) => a?.videoId ?? a?.fileId)
      .filter((id) => id != null);
    if (pendingIds.length > 0 && typeof api?.waitForProcessing === "function") {
      await Promise.all(pendingIds.map((id) => api.waitForProcessing(id, 4000)));
      return;
    }
    await new Promise((r) => setTimeout(r, 1400));
  };

  let response;
  const maxNotReadyRetries = 15;
  for (let attempt = 0; attempt <= maxNotReadyRetries; attempt++) {
    try {
      response = await get(API).sendMessage(text, chatId, params);
      if (isAttachmentNotReady(response) && attempt < maxNotReadyRetries) {
        await waitAttachReadyOrDelay();
        continue;
      }
      break;
    } catch (err) {
      if (isAttachmentNotReady(err) && attempt < maxNotReadyRetries) {
        await waitAttachReadyOrDelay();
        continue;
      }
      console.error(err);
      const errText = parseApiError(err);
      markFailed(errText);
      if (err?.error === "error.user.restricted.send" || err?.payload?.error === "error.user.restricted.send") {
        openRestrictedSendSheet();
      } else {
        showAlert(errText);
      }
      throw err;
    }
  }

  if (response?.error) {
    const errorText = parseApiError(response);
    markFailed(errorText);
    if (response.error === "error.user.restricted.send") {
      openRestrictedSendSheet();
    } else {
      showAlert(errorText);
    }
    return response;
  }

  const message = response?.message;

  if (!message || typeof message !== "object") {
    markFailed("Сервер не подтвердил отправку");
    showAlert("Сервер не подтвердил отправку");
    return response || { error: "Сервер не подтвердил отправку" };
  }
  else {
    if (decodedMessagesStore && plainEntry && message.id) {
      decodedMessagesStore.update((curr) => ({
        ...curr,
        [String(message.id)]: plainEntry,
      }));
    }

    const mergedAttaches = Array.isArray(message.attaches)
      ? message.attaches.map((a, idx) => {
          const earlyLocal = displayMessageEarlyEntry.attaches?.[idx]?.localPath;
          return earlyLocal && !a?.localPath ? { ...a, localPath: earlyLocal } : a;
        })
      : displayMessageEarlyEntry.attaches;

    const fullMsg = {
      ...displayMessageEarlyEntry,
      ...message,
      id: message.id || id,
      attaches: mergedAttaches,
      elements: (message?.elements && message.elements.length > 0)
        ? message.elements
        : (displayMessageEarlyEntry.elements || []),
      text: message.text || text,
      sender: message.sender || get(currentUser),
      chatId: chat.id,
      time: message.time || Date.now(),
      status: 1,
      sending: false,
    };

    chatCache.receivedMessage.set(fullMsg);
    await chatCache.updateMessages([fullMsg]);
    if (plainEntry) {
      setDecodedMessage(chat.id, fullMsg, plainEntry);
    }

    if (messages?.update) {
      messages.update(msgs => {
        const withoutOptimistic = msgs.filter(m => String(m.id) !== String(id));
        const existingIdx = withoutOptimistic.findIndex(m => String(m.id) === String(fullMsg.id));
        if (existingIdx !== -1) {
          withoutOptimistic[existingIdx] = fullMsg;
          return withoutOptimistic;
        }
        return [...withoutOptimistic, fullMsg];
      });
    }

    const now = fullMsg.time || Date.now();
    const chatEntry = getChat(chat.id);
    chatEntry.chatInfo.update((existing) => ({
      ...(existing || chat),
      id: chat.id,
      lastMessage: fullMsg,
      lastEventTime: now,
    }));

    currentRealChats.update((ids) => {
      const idStr = String(chat.id);
      const filtered = (ids || []).filter(id => String(id) !== idStr);
      return [chat.id, ...filtered];
    });

    saveChats([
      {
        ...chat,
        id: chat.id,
        lastMessage: fullMsg,
        lastEventTime: fullMsg.time || Date.now(),
      }
    ]).catch(() => {});
  }

  return response;
}

export async function handleReaction(chat, msg, emoji) {
  if (!chat?.id || !msg?.id || !emoji) return msg;

  const currentInfo = msg.reactionInfo || {};
  const currentCounters = Array.isArray(currentInfo.counters)
    ? currentInfo.counters.map(c => ({ ...c }))
    : [];
  const currentTotal = Number(currentInfo.totalCount || 0);
  const yourPrev = currentInfo.yourReaction;

  let newYour = yourPrev;
  let newCounters = [...currentCounters];
  let newTotal = currentTotal;

  if (yourPrev === emoji) {
    newYour = undefined;
    newTotal = Math.max(0, currentTotal - 1);
    const idx = newCounters.findIndex(c => c.reaction === emoji);
    if (idx !== -1) {
      if (newCounters[idx].count <= 1) {
        newCounters.splice(idx, 1);
      } else {
        newCounters[idx].count -= 1;
      }
    }
    get(API)
      .react(chat.id, msg.id)
      .catch(console.error);
  } else {
    if (yourPrev) {
      const prevIdx = newCounters.findIndex(c => c.reaction === yourPrev);
      if (prevIdx !== -1) {
        if (newCounters[prevIdx].count <= 1) {
          newCounters.splice(prevIdx, 1);
        } else {
          newCounters[prevIdx].count -= 1;
        }
      }
    } else {
      newTotal += 1;
    }

    newYour = emoji;
    markLocalReaction(msg.id, emoji);
    const targetIdx = newCounters.findIndex(c => c.reaction === emoji);
    if (targetIdx !== -1) {
      newCounters[targetIdx].count += 1;
    } else {
      newCounters.push({ reaction: emoji, count: 1 });
    }

    get(API)
      .react(chat.id, msg.id, emoji)
      .catch(console.error);
  }

  const updatedReactionInfo = newTotal > 0
    ? {
        counters: newCounters,
        totalCount: newTotal,
        yourReaction: newYour,
      }
    : {};

  msg.reactionInfo = updatedReactionInfo;

  const chatCache = getChat(chat.id);
  if (chatCache?.reactionUpdate) {
    chatCache.reactionUpdate.set({
      chatId: chat.id,
      messageId: String(msg.id),
      totalCount: newTotal,
      counters: newCounters,
      yourReaction: newYour,
    });
  }

  let updatedChat = null;
  chatCache.chatInfo.update((current) => {
    if (!current) return current;
    updatedChat = {
      ...current,
      hasReaction: false,
      unreadReactions: 0,
      lastReaction: null,
    };
    return updatedChat;
  });
  if (updatedChat) {
    saveChats([updatedChat]).catch(() => {});
  }

  return {
    ...msg,
    reactionInfo: updatedReactionInfo,
  };
}

export async function copyMessageText(msg, decoded) {
  const text = decoded?.text ?? msg?.text ?? "";
  if (!text) return false;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    console.warn("navigator.clipboard failed:", err);
  }

  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.focus();
    el.select();
    document.execCommand("copy");
    document.body.removeChild(el);
    return true;
  } catch (e) {
    console.error("execCommand copy failed:", e);
    return false;
  }
}

export async function forwardMessages(targetChatId, messagesToForward, optionalText = "", messagesStore = null) {
  if (targetChatId == null || !messagesToForward?.length) return false;
  const api = get(API);
  const targetIdNum = Number(targetChatId);

  for (let i = 0; i < messagesToForward.length; i++) {
    const m = messagesToForward[i];
    const sourceChatId = m.chatId ?? m.chat_id ?? m.sourceChatId;
    const msgIdStr = m.id != null ? String(m.id) : null;
    if (sourceChatId == null || !msgIdStr) continue;
    const sourceChat = getChat(sourceChatId).getInfo();
    const channelName = m.link?.chatName || (sourceChat?.type === "CHANNEL" ? sourceChat.title : null);
    const channelIcon = m.link?.chatIconUrl || (sourceChat?.type === "CHANNEL" ? (sourceChat.avatar || sourceChat.baseIconUrl || sourceChat.iconUrl) : null);
    const link = {
      type: "FORWARD",
      chatId: Number(sourceChatId),
      messageId: msgIdStr,
    };
    const params = {
      notify: true,
      cid: -(Date.now() + i),
      link,
      elements: [],
      attaches: [],
    };
    const textToSend = i === 0 ? (optionalText || "") : "";
    try {
      const resp = await api.sendMessage(textToSend, targetIdNum, params);
      if (resp?.error) {
        showAlert(parseApiError(resp));
        return false;
      }
      const sentMsg = resp?.message || resp?.payload?.message;
      if (sentMsg && typeof sentMsg === "object") {
        const originalMsg = m.link?.message ? { ...m.link.message } : {
          id: msgIdStr,
          sender: m.sender,
          time: m.time,
          text: m.text || "",
          attaches: m.attaches || [],
          elements: m.elements || [],
          type: m.type || (sourceChat?.type === "CHANNEL" ? "CHANNEL" : "USER"),
        };
        const displayMsg = {
          ...sentMsg,
          chatId: targetIdNum,
          id: sentMsg?.id ? String(sentMsg.id) : String(Date.now() + i),
          sender: get(currentUser),
          text: textToSend || "",
          time: sentMsg?.time || Date.now(),
          link: {
            type: "FORWARD",
            chatId: Number(sourceChatId),
            messageId: msgIdStr,
            message: originalMsg,
            ...(channelName && { chatName: channelName }),
            ...(channelIcon && { chatIconUrl: channelIcon }),
          },
        };
        if (messagesStore) {
          messagesStore.update((msgs) => [...msgs, displayMsg]);
        }
        const chatCache = getChat(targetIdNum);
        if (chatCache?.receivedMessage) {
          chatCache.receivedMessage.set(displayMsg);
        }
        if (chatCache?.updateMessages) {
          chatCache.updateMessages([displayMsg]);
        }
      }
    } catch (e) {
      console.error("Failed to forward message:", m.id, e);
      return false;
    }
  }
  return true;
}

export function removeFailedMessage(messages, failedMsg) {
  if (!messages?.update || !failedMsg) return;
  messages.update((msgs) => msgs.filter((m) => String(m.id) !== String(failedMsg.id)));
}

export async function retryFailedMessage(
  chat,
  chatSettings,
  messages,
  failedMsg,
  decodedMessagesStore = null
) {
  if (!chat || !failedMsg) return;
  const payload = failedMsg.retryPayload || {
    text: failedMsg.text || "",
    replyTo: failedMsg.link?.messageId || null,
    attaches: failedMsg.attaches || [],
    elements: failedMsg.elements || [],
    forceObfuscation: false,
    mediaDescriptor: null,
  };
  removeFailedMessage(messages, failedMsg);
  return sendMessage(
    chat,
    chatSettings,
    messages,
    payload.text,
    payload.replyTo,
    payload.attaches,
    payload.elements,
    payload.forceObfuscation,
    payload.mediaDescriptor,
    decodedMessagesStore
  );
}
