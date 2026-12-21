import { invoke } from "@tauri-apps/api/core";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification as pluginSendNotification,
  createChannel,
  Importance,
  Visibility
} from '@tauri-apps/plugin-notification';
import { type } from '@tauri-apps/plugin-os';
import { writable, get } from "svelte/store";

import {
  getLocalFilePath,
  getFallbackAvatarLocalPath
} from "$lib/utils/images";
import API, { currentUser } from "$lib/stores/api";
import { getChat, getChatSettings } from "$lib/stores/messages";
import { getCurrentAccount } from "$lib/stores/accounts";
import { getContactDirect } from "$lib/stores/contacts";
import { getMessagePreview } from "$lib/utils/text";
import { decryptMessages, resolveMessageView } from "$lib/crypto/messageCache";
import Session from "$lib/stores/session";
import { lockScreenState } from "$lib/stores/lockScreen";
import { clientSettings, reloadClientSettings, updateClientSetting } from "$lib/stores/clientSettings";

export const MESSAGES_CHANNEL_ID = 'MESSAGES_CHANNEL_ID';

let desktopHiddenCount = 0;
if (typeof window !== "undefined") {
  lockScreenState.subscribe((state) => {
    if (!state) {
      desktopHiddenCount = 0;
      invoke("reset_privacy_notifications", { accountId: null }).catch(() => {});
    }
  });
}

export async function clearChatNotification(chatId, accountId = null) {
  if (!currentOs) currentOs = type();
  if (currentOs === 'android') {
    try {
      let acct = accountId;
      if (acct == null) {
        const current = await getCurrentAccount().catch(() => null);
        acct = current?.id ?? 0;
      }
      await invoke("cancel_notification", { chatId: Number(chatId), accountId: Number(acct || 0) });
    } catch (e) {}
  }
}

let _activeAccountId = null;
let currentOs = null;

function getOs() {
  if (!currentOs) {
    try {
      currentOs = type();
    } catch {
      currentOs = 'linux';
    }
  }
  return currentOs;
}

export const clientNotificationsEnabled = writable(true);
export const messagePreviewEnabled = writable(true);
export const notificationSoundEnabled = writable(true);
export const callNotificationsEnabled = writable(true);
export const callSoundEnabled = writable(true);
export const callVibrationEnabled = writable(true);
export const newContactsNotificationsEnabled = writable(false);

export function setCallSoundEnabled(enabled) {
  const val = Boolean(enabled);
  callSoundEnabled.set(val);
  updateClientSetting("callSoundEnabled", val);
  syncNativeCallSettings();
}

export function setCallVibrationEnabled(enabled) {
  const val = Boolean(enabled);
  callVibrationEnabled.set(val);
  updateClientSetting("callVibrationEnabled", val);
  syncNativeCallSettings();
}

async function syncNativeCallSettings() {
  if (!currentOs) currentOs = type();
  if (currentOs === 'android') {
    try {
      await invoke('update_call_notification_config', {
        enabled: get(callNotificationsEnabled),
        sound: get(callSoundEnabled),
        vibration: get(callVibrationEnabled),
      });
    } catch {}
  }
}

export function isClientNotificationsEnabled() {
  return get(clientNotificationsEnabled);
}

export function setClientNotificationsEnabled(enabled) {
  clientNotificationsEnabled.set(Boolean(enabled));
}

export function toggleClientNotifications() {
  const current = isClientNotificationsEnabled();
  setAllNotificationsServer(!current);
  return !current;
}

export function applyUserConfig(userConfig, accountId) {
  if (!userConfig || typeof userConfig !== 'object') return;
  if (accountId) _activeAccountId = accountId;

  if (userConfig.CHATS_PUSH_NOTIFICATION !== undefined) {
    const on = userConfig.CHATS_PUSH_NOTIFICATION === 'ON';
    clientNotificationsEnabled.set(on);
  }
  if (userConfig.PUSH_DETAILS !== undefined) {
    if (!currentOs) currentOs = type();
    // On Desktop, local notification previews are controlled locally (default: true)
    // so mobile/server PUSH_DETAILS=false does not hide desktop message text.
    if (currentOs === 'android') {
      const preview =
        userConfig.PUSH_DETAILS !== false &&
        userConfig.PUSH_DETAILS !== 0 &&
        userConfig.PUSH_DETAILS !== "0" &&
        userConfig.PUSH_DETAILS !== "OFF" &&
        userConfig.PUSH_DETAILS !== "false";
      messagePreviewEnabled.set(preview);
    }
  }
  if (userConfig.PUSH_SOUND !== undefined || userConfig.CHATS_PUSH_SOUND !== undefined) {
    const snd = Boolean(userConfig.PUSH_SOUND || userConfig.CHATS_PUSH_SOUND);
    notificationSoundEnabled.set(snd);
  }
  if (userConfig.M_CALL_PUSH_NOTIFICATION !== undefined) {
    const calls = userConfig.M_CALL_PUSH_NOTIFICATION === 'ON';
    callNotificationsEnabled.set(calls);
    syncNativeCallSettings();
  }
  if (userConfig.PUSH_NEW_CONTACTS !== undefined) {
    const nc = Boolean(userConfig.PUSH_NEW_CONTACTS);
    newContactsNotificationsEnabled.set(nc);
  }
}

async function ensureActiveAccountId() {
  if (!_activeAccountId) {
    try {
      const acc = await getCurrentAccount();
      if (acc?.id) _activeAccountId = acc.id;
    } catch (_) {}
  }
  return _activeAccountId;
}

export async function loadAccountNotificationSettings(accountId) {
  _activeAccountId = accountId;
  try {
    await reloadClientSettings();
    const cs = get(clientSettings);
    callSoundEnabled.set(cs.callSoundEnabled !== false);
    callVibrationEnabled.set(cs.callVibrationEnabled !== false);
    if (getOs() !== 'android') {
      messagePreviewEnabled.set(cs.desktopPreviewEnabled !== false);
    }
  } catch {}
  if (accountId) {
    try {
      const cfg = await invoke('get_user_settings', { accountId: Number(accountId) });
      if (cfg && typeof cfg === 'object') {
        applyUserConfig(cfg, accountId);
      }
    } catch {}
  }
  syncNativeCallSettings();
}

export async function setAllNotificationsServer(enabled) {
  await ensureActiveAccountId();
  setClientNotificationsEnabled(enabled);
  try {
    await get(API).updateUserSettings({
      CHATS_PUSH_NOTIFICATION: enabled ? 'ON' : 'OFF',
    });
  } catch (e) {
    console.error(e);
  }
}

export async function setMessagePreviewServer(enabled) {
  await ensureActiveAccountId();
  const val = Boolean(enabled);
  messagePreviewEnabled.set(val);
  if (getOs() !== 'android') {
    updateClientSetting("desktopPreviewEnabled", val);
    return;
  }
  try {
    await get(API).updateUserSettings({
      PUSH_DETAILS: val,
    });
  } catch (e) {
    console.error(e);
  }
}

export async function setNotificationSoundServer(enabled) {
  await ensureActiveAccountId();
  notificationSoundEnabled.set(Boolean(enabled));
  const sound = enabled ? 'oki.aiff' : '';
  try {
    await get(API).updateUserSettings({
      PUSH_SOUND: sound,
      CHATS_PUSH_SOUND: sound,
    });
  } catch (e) {
    console.error(e);
  }
}

export async function setCallNotificationsServer(enabled) {
  await ensureActiveAccountId();
  callNotificationsEnabled.set(Boolean(enabled));
  syncNativeCallSettings();
  try {
    await get(API).updateUserSettings({
      M_CALL_PUSH_NOTIFICATION: enabled ? 'ON' : 'OFF',
    });
  } catch (e) {
    console.error(e);
  }
}

export async function setNewContactsServer(enabled) {
  await ensureActiveAccountId();
  newContactsNotificationsEnabled.set(Boolean(enabled));
  try {
    await get(API).updateUserSettings({
      PUSH_NEW_CONTACTS: enabled,
    });
  } catch (e) {
    console.error(e);
  }
}

export function readDontDisturbUntil(obj) {
  if (!obj || typeof obj !== "object") return undefined;
  return (
    obj.dontDisturbUntil ??
    obj.settings?.dontDisturbUntil ??
    obj.chatSettings?.dontDisturbUntil ??
    obj.options?.sound?.dontDisturbUntil ??
    obj.options?.dontDisturbUntil
  );
}

export function isChatMuted(chat) {
  if (!chat) return false;
  let chatObj = typeof chat === "object" && chat !== null && typeof chat.getInfo === "function" ? chat.getInfo() : chat;
  const id = typeof chat === "number" || typeof chat === "string" ? Number(chat) : Number(chatObj?.id);

  let ddu = readDontDisturbUntil(chatObj) ?? (typeof chat === "object" ? readDontDisturbUntil(chat) : undefined);
  if ((ddu === undefined || ddu === null) && !isNaN(id)) {
    try {
      const found = getChat(id)?.getInfo?.();
      const foundDdu = readDontDisturbUntil(found);
      if (foundDdu !== undefined) ddu = foundDdu;
      if (found && !chatObj) chatObj = found;
    } catch {}
  }
  if (ddu === -1 || ddu === "-1") return true;
  if (ddu != null && ddu !== 0 && ddu !== "0") {
    let ts = Number(ddu);
    if (!Number.isNaN(ts) && ts > 0) {
      if (ts < 1e12) ts *= 1000;
      return ts > Date.now();
    }
  }
  return Boolean(
    chatObj?.muted ||
    chatObj?.isMuted ||
    chatObj?.options?.MUTED ||
    chatObj?.options?.IS_MUTED ||
    (typeof chat === "object" && (chat?.muted || chat?.isMuted || chat?.options?.MUTED || chat?.options?.IS_MUTED))
  );
}

let granted = false;

export async function suggestNotifications() {
  let permissionGranted = await isPermissionGranted();

  if (!permissionGranted) {
    const permission = await requestPermission();
    permissionGranted = permission === 'granted';
  }

  granted = permissionGranted;
  return granted;
}

async function ensureMessagesChannel() {
  if (currentOs !== 'android') return;

  try {
    await createChannel({
      id: MESSAGES_CHANNEL_ID,
      name: "Сообщения",
      description: "Входящие сообщения чатов",
      importance: Importance.High,
      visibility: Visibility.Private,
      vibration: true
    });
  } catch (e) {
    console.error("Push error:", e);
  }
}

export async function setupPushNotifications() {
  if (!isClientNotificationsEnabled()) return;
  if (!currentOs) currentOs = type();

  if (!granted) await suggestNotifications();
  if (!granted) return;

  if (currentOs === 'android') {
    await ensureMessagesChannel();

    const isStandalone = await invoke('is_standalone_mode').catch(() => true);
    if (isStandalone) {
      return;
    }

    try {
      const fcmToken = await invoke('get_push_token');

      if (fcmToken) {
        await get(API).call(22, {
          pushToken: fcmToken,
          pushOptions: 0
        });
      }
    } catch (error) {
      console.error("Push error:", error);
    }
  }
}

export async function newMessage(chatId, chat, contact, message) {
  if (!isClientNotificationsEnabled()) return;
  const resolvedChat = typeof chat?.getInfo === "function" ? chat.getInfo() : chat;
  if (isChatMuted(resolvedChat || chatId)) return;
  if (get(Session).openedChats?.some(idx => String(idx) === String(chatId))) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const latestChat = getChat(chatId);
    const currentInfo = typeof latestChat?.getInfo === "function" ? latestChat.getInfo() : (latestChat?.chatInfo ? get(latestChat.chatInfo) : null);
    const myId = Number(get(currentUser));
    const myMark = Number(currentInfo?.participants?.[myId] || 0);
    const msgTime = Number(message?.time || 0);
    const unread = Number(currentInfo?.newMessages ?? 0);
    if ((msgTime > 0 && myMark >= msgTime) || unread === 0) {
      return;
    }
  }

  const chatInfo = resolvedChat || {};
  let contactObj = contact;
  if (contactObj && typeof contactObj.subscribe === "function") {
    contactObj = get(contactObj);
  }

  const myId = Number(get(currentUser));
  let peerId = null;
  if (chatInfo.type === "DIALOG") {
    if (chatInfo.participants && Object.keys(chatInfo.participants).length > 0) {
      const other = Object.keys(chatInfo.participants).find(id => String(id) !== String(myId));
      if (other) peerId = Number(other);
    }
    if (!peerId && myId && chatId) {
      try {
        peerId = Number(BigInt(chatId) ^ BigInt(myId));
      } catch (_) {}
    }
  }

  if (!contactObj && (peerId || message?.sender)) {
    try {
      contactObj = await getContactDirect(peerId || message.sender);
    } catch (_) {}
  }

  const senderContactName = contactObj?.names?.[0]?.name;
  let title = chatInfo.title || senderContactName || "Новое сообщение";
  let senderName = senderContactName || title;

  if (chatInfo.type === "DIALOG") {
    title = senderContactName || chatInfo.title || "Новое сообщение";
    senderName = title;
  }

  let resolvedMsg = message;
  let resolvedView = null;
  if (resolvedMsg && typeof resolvedMsg === "object" && resolvedMsg.id != null) {
    try {
      const acc = await getCurrentAccount().catch(() => null);
      if (acc?.id) {
        const settingsStore = getChatSettings(Number(chatId));
        const password = (settingsStore ? get(settingsStore)?.password : null) || null;
        const decMap = await decryptMessages(Number(acc.id), Number(chatId), [resolvedMsg], password).catch(() => null);
        const dec = decMap?.[String(resolvedMsg.id)] || null;
        if (dec) {
          resolvedView = resolveMessageView(resolvedMsg, dec, { chat: chatInfo });
          resolvedMsg = {
            ...resolvedMsg,
            text: resolvedView.previewText || resolvedView.previewAttachLabel || resolvedMsg.text,
            attaches: resolvedView.effectiveAttaches,
          };
        }
      }
    } catch {}
  }

  const previewAllowed = get(messagePreviewEnabled);
  const rawBody = typeof resolvedMsg === "string"
    ? resolvedMsg
    : (
      resolvedView?.previewText ||
      resolvedView?.previewAttachLabel ||
      getMessagePreview(resolvedMsg) ||
      resolvedMsg?.text ||
      (resolvedMsg?.link?.message ? getMessagePreview(resolvedMsg.link.message) || resolvedMsg.link.message.text : "") ||
      "Новое сообщение"
    );
  const isGroupChat = (chatInfo.type === "CHAT" || chatInfo.type === "GROUP") && senderName && senderName !== title;
  const formattedPreview = isGroupChat && rawBody !== "Новое сообщение" ? `${senderName}: ${rawBody}` : rawBody;
  const bodyText = previewAllowed ? formattedPreview : "Новое сообщение";
  if (!previewAllowed || rawBody === "Новое сообщение") {
    console.debug("[notifications] fallback body", { chatId, previewAllowed, rawBody, hasText: Boolean(resolvedMsg?.text), attaches: resolvedMsg?.attaches?.length ?? 0 });
  }

  if (!currentOs) currentOs = type();

  if (currentOs === "android") {
    try {
      if (!granted) await suggestNotifications();
      const senderId = message?.sender ? String(message.sender) : (peerId ? String(peerId) : (contactObj?.id ? String(contactObj.id) : ""));
      let account = 0;
      try {
        const acc = await getCurrentAccount();
        if (acc?.id) account = Number(acc.id);
      } catch (_) {}
      const isGroup = (chatInfo.type === "CHAT" || chatInfo.type === "GROUP") && (title !== senderName);
      await invoke("show_notification", {
        chatId: Number(chatId),
        title,
        text: bodyText,
        senderId,
        account,
        senderName,
        isGroup
      });
      return;
    } catch (e) {
      console.error(e);
    }
  }

  const currentAcc = await getCurrentAccount().catch(() => null);
  const isEncrypted = Boolean(currentAcc?.encryption);
  const hideWhenLocked = currentAcc?.meta?.hide_locked_notifications !== false;
  const isLocked = Boolean(get(lockScreenState));

  if (isEncrypted && hideWhenLocked && isLocked) {
    desktopHiddenCount += 1;
    await sendNotification({
      id: 777000,
      title: "Max+",
      body: `У вас новые сообщения (${desktopHiddenCount})`,
      icon: null,
      largeIcon: null,
    });
    return;
  }

  let avatarLocalPath = null;
  const avatarUrl = chatInfo.baseUrl || chatInfo.baseIconUrl || chatInfo.baseRawUrl || contact?.baseUrl || contact?.baseRawUrl;
  if (avatarUrl) {
    avatarLocalPath = await getLocalFilePath(avatarUrl);
  } else {
    avatarLocalPath = await getFallbackAvatarLocalPath(
      chatInfo.id || contact?.id || chatId,
      title
    );
  }

  const notificationId = Number(BigInt(chatId) & 0x7fffffffn);

  const entry = {
    id: notificationId,
    title: title,
    body: bodyText,
    ...(avatarLocalPath ? { icon: avatarLocalPath } : {}),
  };

  await sendNotification(entry);
}

export async function sendNotification(data) {
  if (!isClientNotificationsEnabled()) return;
  if (!granted) {
    await suggestNotifications();
  }
  if (!granted) return;
  try {
    await pluginSendNotification(data);
  } catch (e) {
    console.error("Failed to display notification:", e);
  }
}

export async function cancelDesktopCallNotification() {
  if (!currentOs) currentOs = type();
  if (currentOs === 'android') {
    try {
      await invoke("cancel_call_notification");
    } catch {}
    return;
  }
  try {
    await invoke("cancel_notification", { chatId: 999991 });
  } catch {}
}

export async function showDesktopCallNotification({ callerName, isVideo = false, avatar = null, chatId = null }) {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus()) {
    return;
  }
  if (!get(callNotificationsEnabled)) return;
  if (chatId && isChatMuted(chatId)) return;
  if (!granted) {
    await suggestNotifications();
  }
  if (!granted) return;
  if (!currentOs) currentOs = type();
  if (currentOs === 'android') return;
  try {
    const currentAcc = await getCurrentAccount().catch(() => null);
    const isEncrypted = Boolean(currentAcc?.encryption);
    const hideWhenLocked = currentAcc?.meta?.hide_locked_notifications !== false;
    const isLocked = Boolean(get(lockScreenState));
    const hideCall = isEncrypted && hideWhenLocked && isLocked;

    const title = isVideo ? `Входящий видеозвонок` : `Входящий аудиозвонок`;
    const body = hideCall ? `Вам звонят!` : (callerName && callerName.trim() ? callerName.trim() : `Входящий вызов`);
    let avatarPath = null;
    if (avatar && !hideCall) {
      avatarPath = await getLocalFilePath(avatar).catch(() => null);
    }
    await pluginSendNotification({
      id: 999991,
      title,
      body,
      icon: avatarPath,
      largeIcon: avatarPath,
    });
  } catch (e) {
    console.error("Failed to display call notification:", e);
  }
}

