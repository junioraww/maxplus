import { writable, derived, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";

const CRYPTO_UI_PREFS_STORE = "crypto_ui_prefs";

const obfuscators = new Map();
const ciphers = new Map();
const extensions = new Map();
const messageCards = new Map();

const obfuscatorsVersion = writable(0);
const ciphersVersion = writable(0);

const DEFAULT_UI_PREFS = {
  hiddenObfuscators: [],
  hiddenCiphers: [],
  obfuscatorOrder: [],
  cipherOrder: [],
};

const uiPrefsStore = writable({ ...DEFAULT_UI_PREFS });
let prefsLoaded = false;
let prefsLoadPromise = null;
let uiPrefsResetSeq = 0;
const pendingPrefUpdaters = [];

function bumpObfuscators() {
  obfuscatorsVersion.update((v) => v + 1);
}

function bumpCiphers() {
  ciphersVersion.update((v) => v + 1);
}

function normalizeUiPrefs(raw) {
  const obj = raw && typeof raw === "object" ? raw : {};
  return {
    hiddenObfuscators: Array.isArray(obj.hiddenObfuscators)
      ? Array.from(new Set(obj.hiddenObfuscators.map(String)))
      : [],
    hiddenCiphers: Array.isArray(obj.hiddenCiphers)
      ? Array.from(new Set(obj.hiddenCiphers.map(String)))
      : [],
    obfuscatorOrder: Array.isArray(obj.obfuscatorOrder)
      ? Array.from(new Set(obj.obfuscatorOrder.map(String)))
      : [],
    cipherOrder: Array.isArray(obj.cipherOrder)
      ? Array.from(new Set(obj.cipherOrder.map(String)))
      : [],
  };
}

let persistQueue = Promise.resolve();

function persistUiPrefs(prefs) {
  if (typeof window === "undefined") return Promise.resolve();
  persistQueue = persistQueue
    .then(() =>
      invoke("common_store_save", {
        store: CRYPTO_UI_PREFS_STORE,
        data: prefs,
      })
    )
    .catch(() => {});
  return persistQueue;
}

function hasVisibleAfterHide(map, hiddenIds, keyToHide) {
  if (map.size === 0) return true;
  for (const id of map.keys()) {
    if (id !== keyToHide && !hiddenIds.has(id)) return true;
  }
  return false;
}

function updateUiPrefs(updater) {
  let next;
  uiPrefsStore.update((cur) => {
    next = normalizeUiPrefs(updater(cur || DEFAULT_UI_PREFS));
    return next;
  });
  if (prefsLoaded) {
    persistUiPrefs(next);
  } else {
    pendingPrefUpdaters.push(updater);
  }
  return next;
}

function sortEntries(entries, customOrder, hiddenSet) {
  const orderIndex = new Map();
  if (Array.isArray(customOrder)) {
    customOrder.forEach((id, idx) => orderIndex.set(id, idx));
  }

  return entries
    .map((entry) => ({
      ...entry,
      hidden: hiddenSet.has(entry.id),
    }))
    .sort((a, b) => {
      const aCustom = orderIndex.has(a.id) ? orderIndex.get(a.id) : null;
      const bCustom = orderIndex.has(b.id) ? orderIndex.get(b.id) : null;
      if (aCustom !== null && bCustom !== null) return aCustom - bCustom;
      if (aCustom !== null) return -1;
      if (bCustom !== null) return 1;
      if (a.order !== b.order) return a.order - b.order;
      return a.id.localeCompare(b.id);
    });
}

function normalizeObfuscatorEntry(name, handler) {
  const native = Boolean(handler?.native);
  const defaultOrder = name === "none" ? 0 : native ? (name === "ru" ? 10 : 20) : 100;
  const defaultDetectPriority =
    name === "none" ? 999 : name === "ru" ? 10 : name === "words" ? 90 : 50;

  return {
    id: name,
    name,
    label: handler?.label || name,
    description: handler?.description || "",
    native,
    builtin: Boolean(handler?.builtin),
    order: Number.isFinite(handler?.order) ? handler.order : defaultOrder,
    detectPriority: Number.isFinite(handler?.detectPriority)
      ? handler.detectPriority
      : defaultDetectPriority,
    pluginId: handler?.pluginId || null,
    beforeSelect: typeof handler?.beforeSelect === "function" ? handler.beforeSelect.bind(handler) : null,
    prepare: typeof handler?.prepare === "function" ? handler.prepare.bind(handler) : null,
    quickCheck: typeof handler?.quickCheck === "function" ? handler.quickCheck.bind(handler) : null,
    detect: typeof handler?.detect === "function" ? handler.detect.bind(handler) : null,
    obfuscate: typeof handler?.obfuscate === "function" ? handler.obfuscate.bind(handler) : null,
    deobfuscate: typeof handler?.deobfuscate === "function" ? handler.deobfuscate.bind(handler) : null,
    handler,
  };
}

function normalizeCipherEntry(cipherId, handler) {
  const native = Boolean(handler?.native);
  const defaultOrder = cipherId === "v1" || cipherId === "v2" ? 0 : native ? 10 : 100;
  return {
    id: cipherId,
    label: handler?.label || cipherId,
    description: handler?.description || "",
    native,
    builtin: Boolean(handler?.builtin),
    order: Number.isFinite(handler?.order) ? handler.order : defaultOrder,
    pluginId: handler?.pluginId || null,
    supportsSession: Boolean(handler?.supportsSession),
    supportsPassword: Boolean(handler?.supportsPassword),
    supportsMedia: Boolean(handler?.supportsMedia),
    beforeSelect: typeof handler?.beforeSelect === "function" ? handler.beforeSelect.bind(handler) : null,
    encrypt: typeof handler?.encrypt === "function" ? handler.encrypt.bind(handler) : null,
    decrypt: typeof handler?.decrypt === "function" ? handler.decrypt.bind(handler) : null,
    handler,
  };
}

export const obfuscatorsStore = derived(
  [obfuscatorsVersion, uiPrefsStore],
  ([, prefs]) => {
    const hiddenSet = new Set(prefs.hiddenObfuscators || []);
    return sortEntries(Array.from(obfuscators.values()), prefs.obfuscatorOrder, hiddenSet);
  }
);

export const ciphersStore = derived(
  [ciphersVersion, uiPrefsStore],
  ([, prefs]) => {
    const hiddenSet = new Set(prefs.hiddenCiphers || []);
    return sortEntries(Array.from(ciphers.values()), prefs.cipherOrder, hiddenSet);
  }
);

export const cryptoUiPrefsStore = {
  subscribe: uiPrefsStore.subscribe,
};

function resolveMapKey(map, id) {
  if (!id) return null;
  if (map.has(id)) return id;
  const key = String(id);
  if (!key.includes(":")) {
    const suffix = `:${key}`;
    let match = null;
    for (const candidate of map.keys()) {
      if (candidate.endsWith(suffix)) {
        if (match !== null) return null;
        match = candidate;
      }
    }
    return match;
  }
  return null;
}

function resolveRegistryEntry(map, id) {
  const resolvedKey = resolveMapKey(map, id);
  return resolvedKey !== null ? map.get(resolvedKey) : null;
}

export const CryptoPluginRegistry = {
  async loadUiPrefs(force = false) {
    if (prefsLoaded && !force) return get(uiPrefsStore);
    if (prefsLoadPromise && !force) return prefsLoadPromise;
    prefsLoadPromise = (async () => {
      if (typeof window === "undefined") {
        prefsLoaded = true;
        return get(uiPrefsStore);
      }
      const startResetSeq = uiPrefsResetSeq;
      let loadedRaw = null;
      try {
        loadedRaw = await invoke("common_store_load", { store: CRYPTO_UI_PREFS_STORE });
      } catch {
        return get(uiPrefsStore);
      }
      if (loadedRaw !== null && loadedRaw !== undefined && typeof loadedRaw !== "object") {
        return get(uiPrefsStore);
      }
      const queued = pendingPrefUpdaters.splice(0, pendingPrefUpdaters.length);
      prefsLoaded = true;
      if (uiPrefsResetSeq === startResetSeq) {
        let next = loadedRaw ? normalizeUiPrefs(loadedRaw) : normalizeUiPrefs(get(uiPrefsStore));
        for (const updater of queued) {
          next = normalizeUiPrefs(updater(next));
        }
        uiPrefsStore.set(next);
      }
      if (queued.length > 0) {
        persistUiPrefs(get(uiPrefsStore));
      }
      return get(uiPrefsStore);
    })().finally(() => {
      prefsLoadPromise = null;
    });
    return prefsLoadPromise;
  },

  setObfuscatorHidden(id, hidden) {
    const key = String(id || "");
    if (!key) return;
    updateUiPrefs((cur) => {
      const set = new Set(cur.hiddenObfuscators || []);
      if (hidden) {
        if (!hasVisibleAfterHide(obfuscators, set, key)) return cur;
        set.add(key);
      } else {
        set.delete(key);
      }
      return { ...cur, hiddenObfuscators: Array.from(set) };
    });
  },

  setCipherHidden(id, hidden) {
    const key = String(id || "");
    if (!key) return;
    updateUiPrefs((cur) => {
      const set = new Set(cur.hiddenCiphers || []);
      if (hidden) {
        if (!hasVisibleAfterHide(ciphers, set, key)) return cur;
        set.add(key);
      } else {
        set.delete(key);
      }
      return { ...cur, hiddenCiphers: Array.from(set) };
    });
  },

  setObfuscatorOrder(ids) {
    updateUiPrefs((cur) => ({
      ...cur,
      obfuscatorOrder: Array.isArray(ids) ? ids.map(String) : [],
    }));
  },

  setCipherOrder(ids) {
    updateUiPrefs((cur) => ({
      ...cur,
      cipherOrder: Array.isArray(ids) ? ids.map(String) : [],
    }));
  },

  resetUiPrefs() {
    uiPrefsResetSeq += 1;
    pendingPrefUpdaters.length = 0;
    const next = { ...DEFAULT_UI_PREFS };
    uiPrefsStore.set(next);
    persistUiPrefs(next);
    return next;
  },

  registerObfuscator(name, handler) {
    const entry = normalizeObfuscatorEntry(name, handler);
    obfuscators.set(name, entry);
    bumpObfuscators();
    return entry;
  },
  unregisterObfuscator(name) {
    const deleted = obfuscators.delete(name);
    if (deleted) bumpObfuscators();
    return deleted;
  },
  getObfuscator(name) {
    return resolveRegistryEntry(obfuscators, name)?.handler;
  },
  getObfuscatorMeta(name) {
    return resolveRegistryEntry(obfuscators, name) || null;
  },
  hasObfuscator(name) {
    return Boolean(resolveRegistryEntry(obfuscators, name));
  },
  hasExactObfuscator(name) {
    return obfuscators.has(name);
  },
  listObfuscators({ includeHidden = false, includeNone = true } = {}) {
    const all = get(obfuscatorsStore);
    return all.filter((item) => {
      if (!includeNone && item.id === "none") return false;
      if (!includeHidden && item.hidden) return false;
      return true;
    });
  },
  subscribeObfuscators(cb) {
    return obfuscatorsStore.subscribe(cb);
  },

  registerCipher(cipherId, handler) {
    const entry = normalizeCipherEntry(cipherId, handler);
    ciphers.set(cipherId, entry);
    bumpCiphers();
    return entry;
  },
  unregisterCipher(cipherId) {
    const deleted = ciphers.delete(cipherId);
    if (deleted) bumpCiphers();
    return deleted;
  },
  getCipher(cipherId) {
    return resolveRegistryEntry(ciphers, cipherId)?.handler;
  },
  getCipherMeta(cipherId) {
    return resolveRegistryEntry(ciphers, cipherId) || null;
  },
  hasCipher(cipherId) {
    return Boolean(resolveRegistryEntry(ciphers, cipherId));
  },
  hasExactCipher(cipherId) {
    return ciphers.has(cipherId);
  },
  listCiphers({ includeHidden = false } = {}) {
    const all = get(ciphersStore);
    return includeHidden ? all : all.filter((item) => !item.hidden);
  },
  subscribeCiphers(cb) {
    return ciphersStore.subscribe(cb);
  },

  registerExtension(typeId, handler) {
    extensions.set(typeId, handler);
  },
  unregisterExtension(typeId) {
    extensions.delete(typeId);
  },
  getExtension(typeId) {
    const resolvedKey = resolveMapKey(extensions, typeId);
    return resolvedKey !== null ? extensions.get(resolvedKey) : undefined;
  },

  findObfuscator(text, { onlyNonNative = false } = {}) {
    if (!text || typeof text !== "string") return null;
    const candidates = Array.from(obfuscators.values())
      .filter((entry) => {
        if (entry.id === "none" || typeof entry.detect !== "function") return false;
        if (onlyNonNative && entry.native) return false;
        return true;
      })
      .sort((a, b) => a.detectPriority - b.detectPriority);

    for (const entry of candidates) {
      try {
        if (entry.quickCheck && !entry.quickCheck(text)) {
          continue;
        }
        if (entry.detect(text)) {
          return {
            name: entry.id,
            handler: entry.handler,
            meta: entry,
          };
        }
      } catch {
        // Isolate faulty plugin detect() functions
      }
    }
    return null;
  },

  registerMessageCard(id, handler) {
    messageCards.set(id, handler);
  },
  unregisterMessageCard(id) {
    messageCards.delete(id);
  },
  findMessageCard(text, msg = null) {
    if (!text || typeof text !== "string") return null;
    for (const [id, handler] of messageCards.entries()) {
      try {
        if (typeof handler?.match === "function" && handler.match(text, msg)) {
          return { id, handler };
        }
      } catch {}
    }
    return null;
  },
};
