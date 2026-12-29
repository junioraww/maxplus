import { get } from 'svelte/store';
import { currentUser, currentRealChats } from '$lib/stores/api';
import { getChat } from '$lib/stores/messages';
import { getContact, getContactDisplayName } from '$lib/stores/contacts';

function hasOptionFlag(options, flag) {
  if (!options) return false;
  if (Array.isArray(options)) return options.includes(flag);
  if (typeof options === 'object') return options[flag] === true;
  return false;
}

/** @param {unknown} selfId @param {unknown} peerId */
export function getDialogId(selfId, peerId) {
  const self = Number(selfId);
  const peer = Number(peerId);
  if (!Number.isSafeInteger(self) || self <= 0 || !Number.isSafeInteger(peer) || peer <= 0) return null;
  // Number's bitwise operators truncate IDs to signed 32-bit integers.
  return Number(BigInt(self) ^ BigInt(peer));
}

export function getDialogPeerId(chat, selfUid) {
  if (!chat) return null;
  const rawType = String(chat.type || '').toUpperCase();
  if (rawType !== 'DIALOG' && rawType !== 'PRIVATE') return null;
  const myStr = selfUid != null ? String(selfUid) : null;
  if (chat.participants && typeof chat.participants === 'object') {
    const other = Object.keys(chat.participants).find((id) => String(id) !== myStr);
    if (other) {
      const n = Number(other);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  if (chat.id != null && selfUid != null) {
    try {
      const pid = Number(BigInt(chat.id) ^ BigInt(selfUid));
      return Number.isFinite(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function isChatBot(chat, contact) {
  if (chat?.isBot || chat?.bot || contact?.isBot || contact?.bot || contact?.type === 'BOT') {
    return true;
  }
  return (
    hasOptionFlag(chat?.options, 'BOT') ||
    hasOptionFlag(chat?.options, 'IS_BOT') ||
    hasOptionFlag(contact?.options, 'BOT') ||
    hasOptionFlag(contact?.options, 'IS_BOT') ||
    chat?.options?.bot === true ||
    contact?.options?.bot === true
  );
}

const appFlags = ['HAS_WEBAPP', 'HAS_WEB_APP', 'WEBAPP', 'WEB_APP', 'APP', 'hasWebApp'];

/** @param {any} data */
function hasAppMetadata(data) {
  return Boolean(data && (
    data.webApp || data.app || data.hasWebApp || data.webAppUrl ||
    appFlags.some(flag => hasOptionFlag(data.options, flag))
  ));
}

/**
 * @param {number | null | undefined} botId
 * @param {...any} sources
 */
export function hasBotWebApp(botId, ...sources) {
  // The profile recovery bot opens directly, even without app metadata.
  return botId === 353984730 || sources.some(data =>
    hasAppMetadata(data) || hasAppMetadata(data?.bot) || hasAppMetadata(data?.contact)
  );
}

export function isServiceAccount(chat, contact) {
  if (isChatBot(chat, contact)) return false;
  return hasOptionFlag(contact?.options, 'SERVICE_ACCOUNT') || hasOptionFlag(chat?.options, 'SERVICE_ACCOUNT');
}

export function getChatDisplayTitle(chat, contact, fallback = 'Без названия') {
  if (!chat) return fallback;
  if (chat.id === 0) return 'Избранное';
  return chat.title || getContactDisplayName(contact) || contact?.names?.[0]?.name || fallback;
}

export function getChatListSummaries() {
  const ids = get(currentRealChats) || [];
  if (!Array.isArray(ids)) return [];
  const selfUid = get(currentUser);
  const typeOrder = { DIALOG: 0, CHAT: 1, CHANNEL: 2 };
  return ids
    .map((id) => {
      const info = get(getChat(id).chatInfo);
      const type = info?.type || 'DIALOG';
      const peerId = id !== 0 ? getDialogPeerId(info || { id, type }, selfUid) : null;
      const contact = peerId != null ? get(getContact(peerId)) : null;
      const title = getChatDisplayTitle(info || { id, type }, contact, `Чат ${id}`);
      return {
        id,
        title,
        type,
        isBot: isChatBot(info, contact),
        peerId,
      };
    })
    .sort((a, b) => (typeOrder[a.type] ?? 3) - (typeOrder[b.type] ?? 3));
}
