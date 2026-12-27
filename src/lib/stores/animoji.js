import { writable, get } from "svelte/store";
import { invoke, isInvokeError } from "$lib/utils/invoke";

const CATALOG_STORE = "animoji_catalog";
const RECENT_STORE = "recent_emojis";
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_RECENTS = 32;

export const animojiSets = writable(new Map());
export const orderedAnimojiSetIds = writable([]);
export const animojisById = writable(new Map());
export const animojisByEmoji = writable(new Map());
export const animojiLoading = writable(false);
export const recentEmojiEntries = writable([]);

let loadPromise = null;
let lastSyncAt = 0;
let lastServerSync = 0;
let storeEpoch = 0;
let currentLocalAccountId = null;
let recentsLoaded = false;
let recentsLoadPromise = null;
let recentsLoadEpoch = -1;
let pendingMissingIds = new Set();
let inflightMissingIds = new Set();
const failedMissingIds = new Map();
const MISSING_NEGATIVE_TTL_MS = 5 * 60 * 1000;
let missingTimer = null;
let missingResolvers = [];

/**
 * Normalize an emoji string for lookup (strip variation selector-16 and trim).
 * @param {string} raw
 * @returns {string}
 */
export function normalizeEmojiKey(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/\uFE0F/g, "");
}

function normalizeAnimojiItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = Number(raw.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  const emoji = typeof raw.emoji === "string" ? raw.emoji.trim() : "";
  if (!emoji) return null;
  const rawSetId = raw.setId != null ? Number(raw.setId) : NaN;
  return {
    id,
    emoji,
    setId: Number.isFinite(rawSetId) && rawSetId > 0 ? rawSetId : null,
    iconUrl: typeof raw.iconUrl === "string" && raw.iconUrl ? raw.iconUrl : null,
    lottieUrl: typeof raw.lottieUrl === "string" && raw.lottieUrl ? raw.lottieUrl : null,
    lottiePlayUrl:
      typeof raw.lottiePlayUrl === "string" && raw.lottiePlayUrl ? raw.lottiePlayUrl : null,
    updateTime: Number(raw.updateTime) || 0,
  };
}

function normalizeAnimojiSet(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = Number(raw.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  const rawIds = [
    ...(Array.isArray(raw.animojis) ? raw.animojis : []),
    ...(Array.isArray(raw.animojiIds) ? raw.animojiIds : []),
  ];
  const animojiIds = [];
  const seen = new Set();
  for (const entry of rawIds) {
    const aid = typeof entry === "object" && entry !== null ? Number(entry.id) : Number(entry);
    if (Number.isFinite(aid) && aid > 0 && !seen.has(aid)) {
      seen.add(aid);
      animojiIds.push(aid);
    }
  }
  return {
    id,
    name: typeof raw.name === "string" ? raw.name : "",
    iconUrl: typeof raw.iconUrl === "string" && raw.iconUrl ? raw.iconUrl : null,
    iconLottieUrl:
      typeof raw.iconLottieUrl === "string" && raw.iconLottieUrl ? raw.iconLottieUrl : null,
    updateTime: Number(raw.updateTime) || 0,
    animojiIds,
  };
}

function rebuildEmojiLookup(itemsMap) {
  const byEmoji = new Map();
  for (const item of itemsMap.values()) {
    const key = normalizeEmojiKey(item.emoji);
    if (!key) continue;
    let list = byEmoji.get(key);
    if (!list) {
      list = [];
      byEmoji.set(key, list);
    }
    list.push(item);
  }
  animojisByEmoji.set(byEmoji);
}

function applyCatalogData(setsList, itemsList, setOrder = null, pruneSets = false) {
  const nextSets = new Map(get(animojiSets));
  const currentOrder = get(orderedAnimojiSetIds);
  const nextOrder = [];
  const seenOrder = new Set();

  if (!setOrder && Array.isArray(currentOrder)) {
    for (const id of currentOrder) {
      if (!seenOrder.has(id)) {
        seenOrder.add(id);
        nextOrder.push(id);
      }
    }
  }

  for (const rawSet of setsList) {
    const normalized = normalizeAnimojiSet(rawSet);
    if (!normalized) continue;
    nextSets.set(normalized.id, normalized);
    if (!setOrder && !seenOrder.has(normalized.id)) {
      seenOrder.add(normalized.id);
      nextOrder.push(normalized.id);
    }
  }

  if (Array.isArray(setOrder)) {
    if (pruneSets) {
      const allowedSetIds = new Set(setOrder);
      for (const existingId of nextSets.keys()) {
        if (!allowedSetIds.has(existingId)) {
          nextSets.delete(existingId);
        }
      }
    }
    for (const id of setOrder) {
      if (nextSets.has(id) && !seenOrder.has(id)) {
        seenOrder.add(id);
        nextOrder.push(id);
      }
    }
  }

  const nextItems = new Map(get(animojisById));
  for (const rawItem of itemsList) {
    const normalized = normalizeAnimojiItem(rawItem);
    if (!normalized) continue;
    const prevItem = nextItems.get(normalized.id);
    if (prevItem && (prevItem.updateTime || 0) > (normalized.updateTime || 0)) {
      continue;
    }
    nextItems.set(normalized.id, normalized);
  }

  animojiSets.set(nextSets);
  if (nextOrder.length > 0 || (pruneSets && Array.isArray(setOrder) && setOrder.length === 0)) {
    orderedAnimojiSetIds.set(nextOrder);
  }
  animojisById.set(nextItems);
  rebuildEmojiLookup(nextItems);
}

let catalogSaveChain = Promise.resolve();

async function resolveLocalAccountId(explicitId = null) {
  const num = Number(explicitId);
  if (Number.isFinite(num) && num > 0) return num;
  if (Number.isFinite(Number(currentLocalAccountId)) && Number(currentLocalAccountId) > 0) {
    return Number(currentLocalAccountId);
  }
  const meta = await invoke("current_account_meta").catch(() => null);
  const accId = Number(meta?.id || 0);
  if (Number.isFinite(accId) && accId > 0) {
    if (currentLocalAccountId == null) currentLocalAccountId = accId;
    return accId;
  }
  return 0;
}

function persistCatalog(epoch = storeEpoch, explicitAccountId = currentLocalAccountId) {
  if (typeof window === "undefined") return;
  const sets = Array.from(get(animojiSets).values());
  const items = Array.from(get(animojisById).values());
  const order = get(orderedAnimojiSetIds);
  const payload = {
    sets,
    items,
    order,
    sync: lastServerSync,
    timestamp: lastSyncAt,
  };
  catalogSaveChain = catalogSaveChain
    .then(async () => {
      if (epoch !== storeEpoch) return;
      const accountId = await resolveLocalAccountId(explicitAccountId);
      if (!accountId || epoch !== storeEpoch) return;
      return invoke("common_store_save", {
        store: CATALOG_STORE,
        data: payload,
        accountId,
      });
    })
    .catch(() => {});
}

let cacheLoadPromise = null;

function loadCachedCatalog() {
  if (typeof window === "undefined") return Promise.resolve();
  const epoch = storeEpoch;
  const catalogReq = invoke("common_store_load", { store: CATALOG_STORE })
    .then((cached) => {
      if (epoch !== storeEpoch) return;
      if (!cached || typeof cached !== "object") return;
      const sets = Array.isArray(cached.sets) ? cached.sets : [];
      const items = Array.isArray(cached.items) ? cached.items : [];
      const order = Array.isArray(cached.order) ? cached.order : null;
      if (sets.length > 0 || items.length > 0) {
        applyCatalogData(sets, items, order);
      }
      if (typeof cached.sync === "number" && Number.isFinite(cached.sync)) {
        lastServerSync = cached.sync;
      }
      if (typeof cached.timestamp === "number") {
        lastSyncAt = cached.timestamp;
      }
    })
    .catch(() => {});

  const recentsReq = invoke("common_store_load", { store: RECENT_STORE })
    .then((entries) => {
      if (epoch !== storeEpoch) return;
      if (Array.isArray(entries)) {
        recentsLoaded = true;
        recentEmojiEntries.set(
          entries.filter(
            (e) => e && typeof e === "object" && (e.type === "emoji" || e.type === "animoji")
          )
        );
      }
    })
    .catch(() => {});

  return Promise.all([catalogReq, recentsReq]);
}

cacheLoadPromise = loadCachedCatalog();

export function reloadAnimojiStore(localAccountId = null) {
  storeEpoch += 1;
  currentLocalAccountId = localAccountId != null ? Number(localAccountId) : null;
  loadPromise = null;
  lastSyncAt = 0;
  lastServerSync = 0;
  recentsLoaded = false;
  recentsLoadPromise = null;
  recentsLoadEpoch = -1;
  pendingMissingIds = new Set();
  inflightMissingIds = new Set();
  failedMissingIds.clear();
  if (missingTimer) {
    clearTimeout(missingTimer);
    missingTimer = null;
  }
  const resolvers = missingResolvers;
  missingResolvers = [];
  resolvers.forEach((r) => r());
  animojiSets.set(new Map());
  orderedAnimojiSetIds.set([]);
  animojisById.set(new Map());
  animojisByEmoji.set(new Map());
  recentEmojiEntries.set([]);
  cacheLoadPromise = loadCachedCatalog();
}

function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

export function upsertAnimojiItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return;
  const normalized = [];
  for (const raw of rawItems) {
    const item = normalizeAnimojiItem(raw);
    if (item) normalized.push(item);
  }
  if (normalized.length > 0) {
    applyCatalogData([], normalized);
    persistCatalog();
  }
}

export async function ensureAnimojiLoaded(forceRefresh = false) {
  if (loadPromise) return loadPromise;
  const epoch = storeEpoch;
  if (cacheLoadPromise) {
    await cacheLoadPromise.catch(() => {});
  }
  if (epoch !== storeEpoch) return;
  if (loadPromise) return loadPromise;
  const hasData = get(animojiSets).size > 0;
  if (!forceRefresh && hasData && Date.now() - lastSyncAt < CATALOG_TTL_MS) {
    return;
  }

  loadPromise = (async () => {
    animojiLoading.set(true);
    try {
      const syncArg = forceRefresh || !hasData ? 0 : lastServerSync;
      const syncRes = await invoke("get_animoji_sets", { sync: syncArg }).catch(() => null);
      if (!syncRes || isInvokeError(syncRes) || epoch !== storeEpoch) return;

      const existingSets = get(animojiSets);
      const existingItems = get(animojisById);
      const setIds = [];
      const seenSetIds = new Set();
      const setIdsToFetch = [];
      const seenSetsToFetch = new Set();

      if (Array.isArray(syncRes.sections)) {
        for (const section of syncRes.sections) {
          if (Array.isArray(section?.animojiSetIds)) {
            for (const rawId of section.animojiSetIds) {
              const id = Number(rawId);
              if (Number.isFinite(id) && id > 0 && !seenSetIds.has(id)) {
                seenSetIds.add(id);
                setIds.push(id);
                if (!existingSets.has(id) && !seenSetsToFetch.has(id)) {
                  seenSetsToFetch.add(id);
                  setIdsToFetch.push(id);
                }
              }
            }
          }
        }
      }

      if (syncRes.animojiSetUpdates && typeof syncRes.animojiSetUpdates === "object") {
        for (const [rawId, rawTime] of Object.entries(syncRes.animojiSetUpdates)) {
          const id = Number(rawId);
          const updateTime = Number(rawTime) || 0;
          if (!Number.isFinite(id) || id <= 0) continue;
          const cachedSet = existingSets.get(id);
          if ((!cachedSet || cachedSet.updateTime < updateTime) && !seenSetsToFetch.has(id)) {
            seenSetsToFetch.add(id);
            setIdsToFetch.push(id);
          }
        }
      }

      const fetchedSets = [];
      const targetItemIds = [];
      const seenItemIds = new Set();
      const mergedSets = new Map(existingSets);
      let assetFetchFailed = false;

      for (const batch of chunkArray(setIdsToFetch, 50)) {
        const res = await invoke("get_assets_by_ids", {
          assetType: "ANIMOJI_SET",
          ids: batch,
        }).catch(() => null);
        if (!res || isInvokeError(res)) {
          assetFetchFailed = true;
          continue;
        }
        if (Array.isArray(res?.animojiSets)) {
          for (const rawSet of res.animojiSets) {
            const normalized = normalizeAnimojiSet(rawSet);
            if (!normalized) continue;
            fetchedSets.push(normalized);
            mergedSets.set(normalized.id, normalized);
          }
        }
      }

      const allowedOnFullSync = syncArg === 0 && setIds.length > 0 ? new Set(setIds) : null;
      for (const set of mergedSets.values()) {
        if (allowedOnFullSync && !allowedOnFullSync.has(set.id)) continue;
        for (const aid of set.animojiIds) {
          if (!existingItems.has(aid) && !seenItemIds.has(aid)) {
            seenItemIds.add(aid);
            targetItemIds.push(aid);
          }
        }
      }

      if (syncRes.animojiUpdates && typeof syncRes.animojiUpdates === "object") {
        for (const [rawId, rawTime] of Object.entries(syncRes.animojiUpdates)) {
          const id = Number(rawId);
          const updateTime = Number(rawTime) || 0;
          if (!Number.isFinite(id) || id <= 0) continue;
          const cachedItem = existingItems.get(id);
          if ((!cachedItem || cachedItem.updateTime < updateTime) && !seenItemIds.has(id)) {
            seenItemIds.add(id);
            targetItemIds.push(id);
          }
        }
      }

      const fetchedItems = [];
      for (const batch of chunkArray(targetItemIds, 100)) {
        const res = await invoke("get_assets_by_ids", {
          assetType: "ANIMOJI",
          ids: batch,
        }).catch(() => null);
        if (!res || isInvokeError(res)) {
          assetFetchFailed = true;
          continue;
        }
        if (Array.isArray(res?.animojis)) {
          for (const rawItem of res.animojis) {
            const normalized = normalizeAnimojiItem(rawItem);
            if (normalized) fetchedItems.push(normalized);
          }
        }
      }

      if (epoch !== storeEpoch) return;
      if (!assetFetchFailed) {
        if (typeof syncRes.sync === "number" && Number.isFinite(syncRes.sync)) {
          lastServerSync = syncRes.sync;
        }
        lastSyncAt = Date.now();
      }
      const shouldPrune = setIds.length > 0;
      if (fetchedSets.length > 0 || fetchedItems.length > 0 || setIds.length > 0) {
        applyCatalogData(
          fetchedSets,
          fetchedItems,
          setIds.length > 0 ? setIds : null,
          shouldPrune
        );
        persistCatalog();
      } else {
        persistCatalog();
      }
    } finally {
      if (epoch === storeEpoch) {
        animojiLoading.set(false);
        loadPromise = null;
      }
    }
  })();

  return loadPromise;
}

/**
 * Queue an animoji ID for batched fetching if it is not yet in animojisById.
 * @param {number} id
 * @returns {Promise<void>}
 */
export function queueMissingAnimojiId(id) {
  const numId = Number(id);
  if (!Number.isFinite(numId) || numId <= 0) return Promise.resolve();
  if (get(animojisById).has(numId)) return Promise.resolve();
  if (pendingMissingIds.has(numId) || inflightMissingIds.has(numId)) return Promise.resolve();
  const failedAt = failedMissingIds.get(numId);
  if (failedAt != null) {
    if (Date.now() - failedAt < MISSING_NEGATIVE_TTL_MS) {
      return Promise.resolve();
    }
    failedMissingIds.delete(numId);
  }

  pendingMissingIds.add(numId);
  return new Promise((resolve) => {
    missingResolvers.push(resolve);
    if (!missingTimer) {
      missingTimer = setTimeout(flushMissingAnimojiIds, 50);
    }
  });
}

async function flushMissingAnimojiIds() {
  missingTimer = null;
  const ids = Array.from(pendingMissingIds);
  const resolvers = missingResolvers;
  pendingMissingIds = new Set();
  missingResolvers = [];

  if (ids.length === 0) {
    resolvers.forEach((r) => r());
    return;
  }

  const epoch = storeEpoch;
  if (cacheLoadPromise) {
    await cacheLoadPromise.catch(() => {});
  }
  if (epoch !== storeEpoch) {
    resolvers.forEach((r) => r());
    return;
  }
  const inflightSet = inflightMissingIds;
  const existing = get(animojisById);
  const toFetch = ids.filter((id) => !existing.has(id) && !inflightSet.has(id));
  for (const id of toFetch) {
    inflightSet.add(id);
  }

  try {
    if (toFetch.length > 0) {
      const fetchedItems = [];
      const foundIds = new Set();
      let hadNetworkResponse = false;
      for (const batch of chunkArray(toFetch, 100)) {
        const res = await invoke("get_assets_by_ids", {
          assetType: "ANIMOJI",
          ids: batch,
        }).catch(() => null);
        if (epoch !== storeEpoch) return;
        if (res && typeof res === "object" && !isInvokeError(res)) {
          hadNetworkResponse = true;
        }
        if (Array.isArray(res?.animojis)) {
          for (const rawItem of res.animojis) {
            const normalized = normalizeAnimojiItem(rawItem);
            if (normalized) {
              fetchedItems.push(normalized);
              foundIds.add(normalized.id);
              failedMissingIds.delete(normalized.id);
            }
          }
        }
      }
      if (hadNetworkResponse) {
        const now = Date.now();
        for (const id of toFetch) {
          if (!foundIds.has(id)) {
            failedMissingIds.set(id, now);
          }
        }
      }
      if (epoch === storeEpoch && fetchedItems.length > 0) {
        applyCatalogData([], fetchedItems);
        persistCatalog();
      }
    }
  } finally {
    for (const id of toFetch) {
      inflightSet.delete(id);
    }
    resolvers.forEach((r) => r());
  }
}

export function findAnimojiById(id) {
  const numId = Number(id);
  if (!Number.isFinite(numId) || numId <= 0) return null;
  return get(animojisById).get(numId) || null;
}

export function findAnimojiByEmoji(emoji) {
  const key = normalizeEmojiKey(emoji);
  if (!key) return null;
  const list = get(animojisByEmoji).get(key);
  return Array.isArray(list) && list.length > 0 ? list[0] : null;
}

let recentsSaveChain = Promise.resolve();

function saveRecents(list, epoch = storeEpoch, explicitAccountId = currentLocalAccountId) {
  if (typeof window === "undefined") return;
  const data = list.slice(0, MAX_RECENTS);
  recentsSaveChain = recentsSaveChain
    .then(async () => {
      if (epoch !== storeEpoch) return;
      const accountId = await resolveLocalAccountId(explicitAccountId);
      if (!accountId || epoch !== storeEpoch) return;
      return invoke("common_store_save", {
        store: RECENT_STORE,
        data,
        accountId,
      });
    })
    .catch(() => {});
}

async function loadRecentsIfNeeded(expectedEpoch) {
  if (recentsLoaded || typeof window === "undefined") return;
  if (!recentsLoadPromise || recentsLoadEpoch !== expectedEpoch) {
    recentsLoadEpoch = expectedEpoch;
    const pending = (async () => {
      const entries = await invoke("common_store_load", { store: RECENT_STORE }).catch(() => null);
      if (expectedEpoch !== storeEpoch) return;
      if (Array.isArray(entries)) {
        recentsLoaded = true;
        const valid = entries.filter(
          (e) => e && typeof e === "object" && (e.type === "emoji" || e.type === "animoji")
        );
        const cur = get(recentEmojiEntries);
        if (cur.length === 0) {
          recentEmojiEntries.set(valid);
        } else {
          const seen = new Set(cur.map((e) => (e.type === "animoji" ? `a:${e.animojiId}` : `e:${e.emoji}`)));
          const merged = [...cur, ...valid.filter((e) => !seen.has(e.type === "animoji" ? `a:${e.animojiId}` : `e:${e.emoji}`))].slice(0, MAX_RECENTS);
          recentEmojiEntries.set(merged);
        }
      }
    })().finally(() => {
      if (recentsLoadPromise === pending) {
        recentsLoadPromise = null;
        recentsLoadEpoch = -1;
      }
    });
    recentsLoadPromise = pending;
  }
  await recentsLoadPromise;
}

export async function recordRecentEmoji(emoji) {
  if (typeof emoji !== "string" || !emoji.trim()) return;
  const trimmed = emoji.trim();
  const epoch = storeEpoch;
  if (cacheLoadPromise) {
    await cacheLoadPromise.catch(() => {});
  }
  if (epoch !== storeEpoch) return;
  await loadRecentsIfNeeded(epoch);
  if (epoch !== storeEpoch) return;
  const current = get(recentEmojiEntries);
  const filtered = current.filter(
    (item) => !(item.type === "emoji" && item.emoji === trimmed)
  );
  const next = [{ type: "emoji", emoji: trimmed }, ...filtered].slice(0, MAX_RECENTS);
  recentEmojiEntries.set(next);
  recentsLoaded = true;
  saveRecents(next, epoch);
}

export async function recordRecentAnimoji(animoji) {
  if (!animoji || !Number.isFinite(Number(animoji.id))) return;
  const id = Number(animoji.id);
  const emoji = animoji.emoji || "😀";
  const epoch = storeEpoch;
  if (cacheLoadPromise) {
    await cacheLoadPromise.catch(() => {});
  }
  if (epoch !== storeEpoch) return;
  await loadRecentsIfNeeded(epoch);
  if (epoch !== storeEpoch) return;
  const current = get(recentEmojiEntries);
  const filtered = current.filter(
    (item) => !(item.type === "animoji" && Number(item.animojiId) === id)
  );
  const next = [{ type: "animoji", emoji, animojiId: id }, ...filtered].slice(0, MAX_RECENTS);
  recentEmojiEntries.set(next);
  recentsLoaded = true;
  saveRecents(next, epoch);
}
