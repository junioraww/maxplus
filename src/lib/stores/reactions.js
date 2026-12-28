import { writable, get } from "svelte/store";
import { invoke, isInvokeError } from "$lib/utils/invoke";
import {
  animojisById,
  animojisByEmoji,
  ensureAnimojiLoaded,
  normalizeEmojiKey,
  upsertAnimojiItems,
} from "$lib/stores/animoji";

const FALLBACK_REACTIONS = [
  "❤️", "👍", "🔥", "😆", "😭", "😍", "👌", "💩",
  "💯", "😁", "✅", "😡", "🎉", "👎", "😱", "🥺",
  "💔", "🤩", "💀", "🤟", "🤡", "😎", "🙄", "😐",
  "🤯", "🤪", "😌", "🤤", "😇", "😘", "🥰", "🥳",
  "🌚", "🌝", "😴", "😈", "🤬", "🙂", "🤔", "🫡",
  "🙈", "🙉", "🙊", "🐱", "🐶", "✊", "🤞", "✌️",
  "🤝", "👏", "🙏", "💪", "🖕", "👀", "✨", "⚡️"
];
const STORE_KEY = "reaction_emojis";
const EXPIRATION_MS = 24 * 60 * 60 * 1000;

let lastServerSync = 0;
let lastSyncAt = 0;
let cachedPopularIds = [];
let storeEpoch = 0;
const pendingLocalReactions = new Map();

export function markLocalReaction(msgId, reaction) {
  if (msgId == null || !reaction) return;
  pendingLocalReactions.set(String(msgId), { reaction, at: Date.now() });
}

export function consumeRecentLocalReaction(msgId, reaction) {
  if (msgId == null || !reaction) return false;
  const key = String(msgId);
  const entry = pendingLocalReactions.get(key);
  if (!entry) return false;
  pendingLocalReactions.delete(key);
  return entry.reaction === reaction && Date.now() - entry.at < 2000;
}

export const reactionEmojis = writable(FALLBACK_REACTIONS);
export const reactionAnimojiIds = writable(new Map());

export function getEmojiForAnimojiId(id, animojiMap = null) {
  const target = Number(id);
  if (!Number.isFinite(target) || target <= 0) return null;
  const catalogItem = get(animojisById)?.get(target);
  if (typeof catalogItem?.emoji === "string" && catalogItem.emoji.trim().length > 0) {
    return catalogItem.emoji.trim();
  }
  const map = animojiMap || get(reactionAnimojiIds);
  if (!(map instanceof Map)) return null;
  for (const [emoji, animojiId] of map.entries()) {
    if (Number(animojiId) === target) return emoji;
  }
  return null;
}

function persistState(emojis, popularIds) {
  if (typeof window === "undefined") return;
  invoke("common_store_save", {
    store: STORE_KEY,
    data: {
      emojis,
      popularIds,
      sync: lastServerSync,
      timestamp: Date.now(),
    },
  }).catch(() => {});
}

function collectUnique(source) {
  const result = [];
  const tracked = new Set();
  for (const item of source) {
    if (!tracked.has(item)) {
      tracked.add(item);
      result.push(item);
    }
  }
  return result;
}

function rebuildReactionIdMap(ids, catalog) {
  const idMap = new Map();
  for (const id of ids) {
    const item = catalog.get(id);
    if (!item?.emoji) continue;
    const key = normalizeEmojiKey(item.emoji);
    if (key && !idMap.has(key)) {
      idMap.set(key, id);
    }
  }
  reactionAnimojiIds.set(idMap);
}

let cacheLoadPromise = null;

function loadCachedReactions() {
  if (typeof window === "undefined") return Promise.resolve();
  const epoch = storeEpoch;
  return invoke("common_store_load", { store: STORE_KEY })
    .then((parsed) => {
      if (epoch !== storeEpoch) return;
      if (!parsed || typeof parsed !== "object") return;
      if (typeof parsed.sync === "number" && Number.isFinite(parsed.sync)) {
        lastServerSync = parsed.sync;
      }
      if (typeof parsed.timestamp === "number") {
        lastSyncAt = parsed.timestamp;
      }
      if (Array.isArray(parsed.popularIds)) {
        cachedPopularIds = parsed.popularIds
          .map((v) => Number(v))
          .filter((n) => Number.isFinite(n) && n > 0);
        if (cachedPopularIds.length > 0) {
          rebuildReactionIdMap(cachedPopularIds, get(animojisById));
        }
      }
      if (
        Array.isArray(parsed.emojis) &&
        parsed.emojis.length > 0 &&
        Date.now() - (parsed.timestamp || 0) < EXPIRATION_MS
      ) {
        reactionEmojis.set(collectUnique(parsed.emojis));
      }
    })
    .catch(() => {});
}

cacheLoadPromise = loadCachedReactions();

export function reloadReactionsStore() {
  storeEpoch += 1;
  ongoingFetch = null;
  lastServerSync = 0;
  lastSyncAt = 0;
  cachedPopularIds = [];
  pendingLocalReactions.clear();
  reactionEmojis.set(FALLBACK_REACTIONS);
  reactionAnimojiIds.set(new Map());
  cacheLoadPromise = loadCachedReactions();
}

export function resolveReactionAnimoji(
  emoji,
  reactionIdMap = get(reactionAnimojiIds),
  byIdMap = get(animojisById),
  byEmojiMap = get(animojisByEmoji)
) {
  const key = normalizeEmojiKey(emoji);
  if (!key) return null;
  const preferredId = reactionIdMap?.get(key);
  if (preferredId != null) {
    const preferred = byIdMap?.get(preferredId);
    if (preferred) return preferred;
  }
  const fallbackList = byEmojiMap?.get(key);
  return Array.isArray(fallbackList) && fallbackList.length > 0 ? fallbackList[0] : null;
}

let ongoingFetch = null;

function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

export async function ensureReactionsLoaded(forceRefresh = false) {
  if (ongoingFetch) return ongoingFetch;
  const epoch = storeEpoch;
  if (cacheLoadPromise) {
    await cacheLoadPromise.catch(() => {});
  }
  if (epoch !== storeEpoch) return;
  if (ongoingFetch) return ongoingFetch;
  const catalogBefore = get(animojisById);
  if (cachedPopularIds.length > 0 && get(reactionAnimojiIds).size === 0) {
    rebuildReactionIdMap(cachedPopularIds, catalogBefore);
  }
  const allPopularCached =
    cachedPopularIds.length > 0 && cachedPopularIds.every((id) => catalogBefore.has(id));
  if (!forceRefresh && allPopularCached && Date.now() - lastSyncAt < EXPIRATION_MS) {
    return;
  }

  ongoingFetch = (async () => {
    try {
      const syncArg = forceRefresh || cachedPopularIds.length === 0 ? 0 : lastServerSync;
      const [res] = await Promise.all([
        invoke("get_reactions", { sync: syncArg }).catch(() => null),
        ensureAnimojiLoaded(forceRefresh).catch(() => null),
      ]);
      if (!res || isInvokeError(res) || epoch !== storeEpoch) return;

      const sections = Array.isArray(res?.sections) ? res.sections : [];
      const popularSection =
        sections.find((s) => s?.type === "REACTION" && s?.id === "POPULAR") ||
        sections.find((s) => s?.type === "REACTION" && Array.isArray(s?.reactions) && s.reactions.length > 0) ||
        sections.find((s) => Array.isArray(s?.reactions) && s.reactions.length > 0);

      const orderedIds = Array.isArray(popularSection?.reactions)
        ? popularSection.reactions.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0)
        : [];
      const effectiveIds = orderedIds.length > 0 ? orderedIds : cachedPopularIds;

      const catalog = get(animojisById);
      const idsToFetch = [];
      const seenToFetch = new Set();

      for (const id of effectiveIds) {
        if (!catalog.has(id) && !seenToFetch.has(id)) {
          seenToFetch.add(id);
          idsToFetch.push(id);
        }
      }

      if (res?.animojiUpdates && typeof res.animojiUpdates === "object") {
        for (const [rawId, rawTime] of Object.entries(res.animojiUpdates)) {
          const id = Number(rawId);
          const updateTime = Number(rawTime) || 0;
          if (!Number.isFinite(id) || id <= 0) continue;
          const cachedItem = catalog.get(id);
          if ((!cachedItem || cachedItem.updateTime < updateTime) && !seenToFetch.has(id)) {
            seenToFetch.add(id);
            idsToFetch.push(id);
          }
        }
      }

      if (idsToFetch.length > 0) {
        const fetchedRaw = [];
        for (const batch of chunkArray(idsToFetch, 100)) {
          const byIdsRes = await invoke("get_assets_by_ids", {
            assetType: "ANIMOJI",
            ids: batch,
          }).catch(() => null);
          if (Array.isArray(byIdsRes?.animojis)) {
            fetchedRaw.push(...byIdsRes.animojis);
          }
        }
        if (epoch !== storeEpoch) return;
        if (fetchedRaw.length > 0) {
          upsertAnimojiItems(fetchedRaw);
        }
      }

      if (epoch !== storeEpoch) return;
      if (typeof res?.sync === "number" && Number.isFinite(res.sync)) {
        lastServerSync = res.sync;
      }
      lastSyncAt = Date.now();
      if (orderedIds.length > 0) {
        cachedPopularIds = orderedIds;
      }

      const updatedCatalog = get(animojisById);
      if (effectiveIds.length > 0) {
        rebuildReactionIdMap(effectiveIds, updatedCatalog);
      }

      const resolvedCharacters = [];
      if (effectiveIds.length > 0) {
        for (const id of effectiveIds) {
          const item = updatedCatalog.get(id);
          if (typeof item?.emoji === "string" && item.emoji.trim().length > 0) {
            resolvedCharacters.push(item.emoji.trim());
          }
        }
      } else {
        for (const item of updatedCatalog.values()) {
          if (typeof item?.emoji === "string" && item.emoji.trim().length > 0) {
            resolvedCharacters.push(item.emoji.trim());
          }
        }
      }

      const unique = collectUnique(resolvedCharacters);
      if (unique.length > 0) {
        reactionEmojis.set(unique);
        persistState(unique, cachedPopularIds);
      }
    } catch (err) {
      console.error("Failed to load reaction emojis:", err);
    } finally {
      if (epoch === storeEpoch) {
        ongoingFetch = null;
      }
    }
  })();
  return ongoingFetch;
}
