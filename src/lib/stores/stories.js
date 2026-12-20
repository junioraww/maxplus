import { writable, derived, get } from "svelte/store";
import { invoke } from "$lib/utils/invoke";
import { openScreen, openViewer, dismissLayer } from "$lib/services/layerManager";
import { getContact, updateContact } from "$lib/stores/contacts";
import { getChat } from "$lib/stores/messages";

const STORE_KEY = "stories_cache";

let accountEpoch = 0;
let feedLoadGen = 0;
export const storiesFeedGeneration = writable(0);

export const storiesCurrentUserId = writable(null);
export function setStoriesCurrentUserId(id) {
  const nextId = id != null ? Number(id) : null;
  const prevId = get(storiesCurrentUserId);
  storiesCurrentUserId.set(nextId);
  if (prevId !== nextId) {
    accountEpoch += 1;
    feedLoadGen += 1;
    storiesFeedGeneration.set(feedLoadGen);
    requestedOwnerKeys.clear();
    storiesPreviews.set([]);
    peerStoriesCache.set({});
    lastViewedStories.set({});
    storiesFeedCursor.set(null);
    hasMoreStories.set(false);
    isFeedLoading.set(false);
    if (nextId != null) {
      loadStoriesCacheFromDisk().catch(() => {});
    }
  }
}

export const storiesPreviews = writable([]);
export const peerStoriesCache = writable({});
export const lastViewedStories = writable({});
export const isFeedLoading = writable(false);
export const storiesFeedCursor = writable(null);
export const hasMoreStories = writable(false);
export const activeStoryViewer = writable(null);
const requestedOwnerKeys = new Set();
export const storyComposerState = writable({
  isOpen: false,
  file: null,
  attach: null,
  onSave: null,
  existingEditMeta: null,
  audioFile: null,
  initialDrawer: "none",
  disableVideoSwitch: false
});
export const isStoryComposerOpen = derived(storyComposerState, ($s) => $s.isOpen);

let activeComposerLayerId = null;
let activeViewerLayerId = null;

export async function openStoryComposer(options = null) {
  storyComposerState.set({
    isOpen: true,
    file: options?.file || null,
    attach: options?.attach || null,
    onSave: options?.onSave || null,
    existingEditMeta: options?.existingEditMeta || null,
    audioFile: options?.audioFile || null,
    initialDrawer: options?.initialDrawer || "none",
    disableVideoSwitch: Boolean(options?.disableVideoSwitch)
  });
  if (activeComposerLayerId) return;
  const mod = await import("$components/stories/StoryComposerModal.svelte");
  if (!get(storyComposerState).isOpen || activeComposerLayerId) return;
  const res = openScreen(
    mod.default || mod,
    { isOpen: true },
    {
      canSwipe: false,
      onClose: () => {
        activeComposerLayerId = null;
        storyComposerState.set({
          isOpen: false,
          file: null,
          attach: null,
          onSave: null,
          existingEditMeta: null,
          audioFile: null,
          initialDrawer: "none",
          disableVideoSwitch: false
        });
      }
    }
  );
  activeComposerLayerId = res.id;
}

export function closeStoryComposer() {
  storyComposerState.set({
    isOpen: false,
    file: null,
    attach: null,
    onSave: null,
    existingEditMeta: null,
    audioFile: null,
    initialDrawer: "none",
    disableVideoSwitch: false
  });
  if (activeComposerLayerId) {
    const id = activeComposerLayerId;
    activeComposerLayerId = null;
    dismissLayer(id);
  }
}

function normalizeMs(t) {
  if (!t || t <= 0) return 0;
  return t < 1000000000000 ? t * 1000 : t;
}

export async function loadStoriesCacheFromDisk() {
  const expectedAcc = get(storiesCurrentUserId);
  const expectedEpoch = accountEpoch;
  try {
    const raw = await invoke("common_store_load", { store: STORE_KEY }).catch(() => null);
    if (!raw || get(storiesCurrentUserId) !== expectedAcc || accountEpoch !== expectedEpoch) return;
    const now = Date.now();
    if (Array.isArray(raw.previews) && get(storiesPreviews).length === 0) {
      const validPreviews = raw.previews.filter((p) => {
        if (!p?.owner?.ownerId || (p.totalCount || 0) <= 0) return false;
        const exp = normalizeMs(p.lastStoryExpirationTime);
        return exp === 0 || exp > now;
      });
      storiesPreviews.set(validPreviews);
    }
    if (raw.peers && typeof raw.peers === "object") {
      peerStoriesCache.update((cur) => ({ ...raw.peers, ...cur }));
    }
    if (raw.lastViewed && typeof raw.lastViewed === "object") {
      lastViewedStories.update((cur) => ({ ...raw.lastViewed, ...cur }));
    }
  } catch (_) {}
}

async function persistStoriesCacheToDisk() {
  try {
    const data = {
      previews: get(storiesPreviews),
      peers: get(peerStoriesCache),
      lastViewed: get(lastViewedStories)
    };
    await invoke("common_store_save", { store: STORE_KEY, data }).catch(() => {});
  } catch (_) {}
}

export function updateStoryPreviewFromPush(preview) {
  if (!preview?.owner?.ownerId) return;
  const ownerId = Number(preview.owner.ownerId);
  const ownerType = Number(preview.owner?.type ?? 0);
  const now = Date.now();
  const exp = normalizeMs(preview.lastStoryExpirationTime);

  storiesPreviews.update((list) => {
    const isExpired = exp !== 0 && exp <= now;
    const isEmpty = (preview.totalCount || 0) <= 0 || isExpired;
    const idx = list.findIndex(
      (p) => Number(p.owner?.type ?? 0) === ownerType && Number(p.owner?.ownerId) === ownerId
    );

    if (isEmpty) {
      if (idx !== -1) list.splice(idx, 1);
      return [...list];
    }

    if (idx !== -1) {
      list[idx] = { ...list[idx], ...preview };
    } else {
      list.push(preview);
    }
    return [...list];
  });

  persistStoriesCacheToDisk();
}

function normalizeValidPreviews(previews, now = Date.now()) {
  if (!Array.isArray(previews)) return [];
  return previews.filter((p) => {
    if (!p?.owner?.ownerId || (p.totalCount || 0) <= 0) return false;
    const exp = normalizeMs(p.lastStoryExpirationTime);
    return exp === 0 || exp > now;
  });
}

function cachePeerStoriesList(peerStories) {
  if (!Array.isArray(peerStories) || peerStories.length === 0) return;
  peerStoriesCache.update((cache) => {
    const next = { ...cache };
    for (const peer of peerStories) {
      const pid = Number(peer?.owner?.ownerId);
      const oType = Number(peer?.owner?.type ?? 0);
      if (pid && Array.isArray(peer.stories)) {
        next[`${oType}:${pid}`] = peer.stories;
      }
    }
    return next;
  });
}

export async function ensureStoryOwnersLoaded(api, previews) {
  if (!api || !Array.isArray(previews) || previews.length === 0) return;
  const expectedEpoch = accountEpoch;
  const missingUsers = [];
  const missingChats = [];

  for (const p of previews) {
    const ownerId = Number(p?.owner?.ownerId);
    const ownerType = Number(p?.owner?.type ?? 0);
    if (!ownerId) continue;
    const key = `${ownerType}:${ownerId}`;
    if (requestedOwnerKeys.has(key)) continue;

    if (ownerType === 0) {
      const existing = get(getContact(ownerId));
      if (!existing || (!existing.names?.length && !existing.firstName && !existing.name)) {
        requestedOwnerKeys.add(key);
        missingUsers.push(ownerId);
      }
    } else {
      const existingChat = get(getChat(ownerId)?.chatInfo);
      if (!existingChat || !existingChat.title) {
        requestedOwnerKeys.add(key);
        missingChats.push(ownerId);
      }
    }
  }

  if (missingUsers.length > 0 && typeof api.fetchContacts === "function") {
    try {
      const res = await api.fetchContacts(missingUsers);
      if (accountEpoch !== expectedEpoch) return;
      const list = res?.contacts || res?.users || (Array.isArray(res) ? res : []);
      const resolvedIds = new Set();
      for (const c of list) {
        if (c && c.id != null) {
          resolvedIds.add(Number(c.id));
          await updateContact(c).catch(() => {});
        }
      }
      for (const id of missingUsers) {
        if (!resolvedIds.has(Number(id))) {
          requestedOwnerKeys.delete(`0:${id}`);
        }
      }
    } catch (err) {
      for (const id of missingUsers) requestedOwnerKeys.delete(`0:${id}`);
      console.warn("[stories] ensureStoryOwnersLoaded fetchContacts failed:", err);
    }
  }

  if (missingChats.length > 0 && typeof api.getChats === "function") {
    try {
      const res = await api.getChats(missingChats);
      if (accountEpoch !== expectedEpoch) return;
      const list = res?.chats || (Array.isArray(res) ? res : []);
      const resolvedIds = new Set();
      for (const c of list) {
        if (c && c.id != null) {
          resolvedIds.add(Number(c.id));
          getChat(c.id)?.chatInfo?.set?.(c);
        }
      }
      for (const id of missingChats) {
        if (!resolvedIds.has(Number(id))) {
          requestedOwnerKeys.delete(`1:${id}`);
          requestedOwnerKeys.delete(`2:${id}`);
        }
      }
    } catch (err) {
      for (const id of missingChats) {
        requestedOwnerKeys.delete(`1:${id}`);
        requestedOwnerKeys.delete(`2:${id}`);
      }
      console.warn("[stories] ensureStoryOwnersLoaded getChats failed:", err);
    }
  }
}

export async function refreshStoriesFeed(api) {
  if (!api || typeof api.getStoriesFeed !== "function") return;
  const gen = ++feedLoadGen;
  storiesFeedGeneration.set(gen);
  isFeedLoading.set(true);
  try {
    const response = await api.getStoriesFeed("0", 30, 10);
    if (gen !== feedLoadGen) return;
    if (!response || response.error || (response.storiesPreviews == null && response.cursor == null)) {
      return;
    }
    const valid = normalizeValidPreviews(response?.storiesPreviews);
    const nextCursor = response?.cursor ? String(response.cursor) : null;
    storiesFeedCursor.set(nextCursor);
    hasMoreStories.set(Boolean(nextCursor && nextCursor !== "0"));

    cachePeerStoriesList(response?.peerStories);

    storiesPreviews.update((current) => {
      const myId = get(storiesCurrentUserId);
      const selfPrev = myId ? current.find((p) => Number(p.owner?.ownerId) === myId) : null;
      const merged = [...valid];
      if (selfPrev && (selfPrev.totalCount || 0) > 0 && !merged.some((p) => Number(p.owner?.ownerId) === myId)) {
        merged.unshift(selfPrev);
      }
      return merged;
    });
    persistStoriesCacheToDisk();
    ensureStoryOwnersLoaded(api, valid).catch(() => {});
  } catch (err) {
    console.warn("[stories] refreshStoriesFeed failed:", err);
  } finally {
    if (gen === feedLoadGen) {
      isFeedLoading.set(false);
    }
  }
}

export async function loadMoreStoriesFeed(api) {
  if (!api || typeof api.getStoriesFeed !== "function") return;
  if (get(isFeedLoading) || !get(hasMoreStories)) return;
  const cursor = get(storiesFeedCursor);
  if (!cursor || cursor === "0") return;

  const gen = feedLoadGen;
  isFeedLoading.set(true);
  try {
    const response = await api.getStoriesFeed(cursor, 30, 5);
    if (gen !== feedLoadGen) return false;
    if (!response || response.error || (response.storiesPreviews == null && response.cursor == null)) {
      return false;
    }
    const valid = normalizeValidPreviews(response?.storiesPreviews);
    const nextCursor = response?.cursor ? String(response.cursor) : null;
    storiesFeedCursor.set(nextCursor);
    hasMoreStories.set(Boolean(nextCursor && nextCursor !== "0" && nextCursor !== cursor));

    cachePeerStoriesList(response?.peerStories);

    if (valid.length > 0) {
      storiesPreviews.update((current) => {
        const byKey = new Map();
        for (const p of current) {
          byKey.set(`${Number(p.owner?.type ?? 0)}:${Number(p.owner?.ownerId)}`, p);
        }
        for (const p of valid) {
          byKey.set(`${Number(p.owner?.type ?? 0)}:${Number(p.owner?.ownerId)}`, p);
        }
        return Array.from(byKey.values());
      });
      persistStoriesCacheToDisk();
      ensureStoryOwnersLoaded(api, valid).catch(() => {});
    }
    return true;
  } catch (err) {
    console.warn("[stories] loadMoreStoriesFeed failed:", err);
    return false;
  } finally {
    if (gen === feedLoadGen) {
      isFeedLoading.set(false);
    }
  }
}

export async function fetchStoriesForOwner(api, ownerId, ownerType = 0) {
  const oId = Number(ownerId);
  const expectedEpoch = accountEpoch;
  const cacheKey = `${Number(ownerType ?? 0)}:${oId}`;
  if (!oId || !api || typeof api.getStoriesByOwners !== "function") {
    return get(peerStoriesCache)[cacheKey] || get(peerStoriesCache)[oId] || [];
  }

  try {
    const response = await api.getStoriesByOwners([{ ownerId: oId, type: ownerType }]);
    if (accountEpoch !== expectedEpoch) return [];
    const peerStories = response?.peerStories || [];
    let resultStories = [];

    for (const peer of peerStories) {
      const pid = Number(peer.owner?.ownerId);
      const pType = Number(peer.owner?.type ?? ownerType ?? 0);
      if (peer.stories) {
        peerStoriesCache.update((cache) => ({ ...cache, [`${pType}:${pid}`]: peer.stories }));
        if (pid === oId && pType === Number(ownerType ?? 0)) {
          resultStories = peer.stories;
        }
      }
    }

    if (response?.storiesPreviews) {
      for (const pr of response.storiesPreviews) {
        updateStoryPreviewFromPush(pr);
      }
    }

    persistStoriesCacheToDisk();
    if (resultStories.length > 0) return resultStories;
    const cached = get(peerStoriesCache);
    return cached[cacheKey] || cached[oId] || [];
  } catch (_) {
    if (accountEpoch !== expectedEpoch) return [];
    const cached = get(peerStoriesCache);
    return cached[cacheKey] || cached[oId] || [];
  }
}

export function addStoryLocally(ownerId, storyItem) {
  const oId = Number(ownerId);
  if (!oId || !storyItem) return;
  const cacheKey = `0:${oId}`;

  peerStoriesCache.update((cache) => {
    const list = cache[cacheKey] || cache[oId] || [];
    return { ...cache, [cacheKey]: [storyItem, ...list.filter((s) => Number(s.id) !== Number(storyItem.id))] };
  });

  storiesPreviews.update((list) => {
    const idx = list.findIndex((p) => Number(p.owner?.type ?? 0) === 0 && Number(p.owner?.ownerId) === oId);
    if (idx !== -1) {
      const prev = list[idx];
      list[idx] = {
        ...prev,
        totalCount: (prev.totalCount || 0) + 1,
        updateTime: Date.now(),
        lastStoryExpirationTime: Date.now() + 172800000
      };
      return [...list];
    } else {
      return [
        {
          owner: { ownerId: oId, type: 0 },
          totalCount: 1,
          readCount: 0,
          updateTime: Date.now(),
          lastStoryExpirationTime: Date.now() + 172800000,
          settings: 1
        },
        ...list
      ];
    }
  });

  persistStoriesCacheToDisk();
}

export function removeStoryLocally(ownerId, storyId) {
  const oId = Number(ownerId);
  const sId = Number(storyId);
  if (!oId || !sId) return;
  const cacheKey = `0:${oId}`;

  peerStoriesCache.update((cache) => {
    const list = cache[cacheKey] || cache[oId] || [];
    return { ...cache, [cacheKey]: list.filter((s) => Number(s.id) !== sId) };
  });

  storiesPreviews.update((list) => {
    return list
      .map((p) => {
        if (Number(p.owner?.type ?? 0) === 0 && Number(p.owner?.ownerId) === oId) {
          const newTotal = Math.max(0, (p.totalCount || 1) - 1);
          if (newTotal === 0) return null;
          return {
            ...p,
            totalCount: newTotal,
            readCount: Math.min(newTotal, p.readCount || 0)
          };
        }
        return p;
      })
      .filter(Boolean);
  });

  persistStoriesCacheToDisk();
}

export async function markStoryAsRead(api, ownerId, storyId, ownerType = 0) {
  const oId = Number(ownerId);
  const sId = Number(storyId);
  const oType = Number(ownerType ?? 0);
  if (!oId || !sId) return;

  lastViewedStories.update((map) => ({ ...map, [`${oType}:${oId}`]: sId }));

  storiesPreviews.update((list) => {
    return list.map((p) => {
      if (Number(p.owner?.type ?? 0) === oType && Number(p.owner?.ownerId) === oId) {
        const nextRead = Math.min(p.totalCount, (p.readCount || 0) + 1);
        return { ...p, readCount: nextRead };
      }
      return p;
    });
  });

  if (api && typeof api.readStory === "function") {
    try {
      await api.readStory({ ownerId: oId, type: ownerType }, sId);
    } catch (_) {}
  }

  persistStoriesCacheToDisk();
}

export const sortedStoriesFeed = derived(
  [storiesPreviews, storiesCurrentUserId],
  ([$previews, $myId]) => {
    const me = Number($myId);
    const copy = [...$previews];
    copy.sort((a, b) => {
      const aIsMe = Boolean(me && Number(a.owner?.ownerId) === me);
      const bIsMe = Boolean(me && Number(b.owner?.ownerId) === me);
      if (aIsMe) return -1;
      if (bIsMe) return 1;

      const aUnread = (a.totalCount || 0) > (a.readCount || 0);
      const bUnread = (b.totalCount || 0) > (b.readCount || 0);
      if (aUnread !== bUnread) return aUnread ? -1 : 1;

      return (b.updateTime || 0) - (a.updateTime || 0);
    });
    return copy;
  }
);

export const selfStoryPreview = derived(
  [storiesPreviews, storiesCurrentUserId],
  ([$previews, $myId]) => {
    const me = Number($myId);
    if (!me) return null;
    return $previews.find((p) => Number(p.owner?.type ?? 0) === 0 && Number(p.owner?.ownerId) === me) || null;
  }
);

export function getStoryPreviewForUser(userId, ownerType = null) {
  const id = Number(userId);
  if (!id) return null;
  const list = get(storiesPreviews);
  if (ownerType != null) {
    const t = Number(ownerType);
    const exact = list.find((p) => Number(p.owner?.ownerId) === id && Number(p.owner?.type ?? 0) === t);
    if (exact) return exact;
  }
  return list.find((p) => Number(p.owner?.ownerId) === id) || null;
}

export async function openStoriesViewer(initialOwnerId, initialStoryId = null, initialOwnerType = 0) {
  activeStoryViewer.set({
    ownerId: Number(initialOwnerId),
    ownerType: Number(initialOwnerType ?? 0),
    storyId: initialStoryId ? Number(initialStoryId) : null
  });
  if (activeViewerLayerId) return;
  const mod = await import("$components/stories/StoryViewerModal.svelte");
  if (!get(activeStoryViewer) || activeViewerLayerId) return;
  const res = openViewer(
    mod.default || mod,
    {},
    {
      onClose: () => {
        if (activeViewerLayerId === res.id) {
          activeViewerLayerId = null;
          activeStoryViewer.set(null);
        }
      },
      onBack: () => {
        closeStoriesViewer();
        return false;
      },
    }
  );
  activeViewerLayerId = res.id;
}

export function closeStoriesViewer() {
  activeStoryViewer.set(null);
  if (activeViewerLayerId) {
    const id = activeViewerLayerId;
    activeViewerLayerId = null;
    dismissLayer(id);
  }
}
