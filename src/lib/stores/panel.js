import { writable } from "svelte/store";
import { browser } from "$app/environment";
import { invoke } from "@tauri-apps/api/core";

export const CATALOG = {
  digital_id: {
    id: "digital_id",
    name: "Цифровой ID",
    icon: "digital_id",
    required: false,
  },
  calls: {
    id: "calls",
    name: "Звонки",
    icon: "calls",
    required: false,
  },
  chats: {
    id: "chats",
    name: "Чаты",
    icon: "chats",
    required: false,
  },
  settings: {
    id: "settings",
    name: "Настройки",
    icon: "settings",
    required: true,
  },
  contacts: {
    id: "contacts",
    name: "Контакты",
    icon: "contacts",
    required: false,
  },
  sferum: {
    id: "sferum",
    name: "Сферум",
    icon: "book",
    required: false,
  },
  logs: {
    id: "logs",
    name: "Сетевые логи",
    icon: "logs",
    required: false,
  },
  notifications: {
    id: "notifications",
    name: "Уведомления",
    icon: "bell",
    required: false,
  },
};

const DEFAULT_ITEMS = ["digital_id", "calls", "chats", "settings"];
const DEFAULT_MAIN = "chats";
const UI_STATE_STORE = "ui_state";

export const pluginPanelItems = writable(new Map());

let knownPluginTabsCache = new Set();

function sanitizePanelConfig(parsed) {
  if (!parsed || typeof parsed !== "object") {
    return { items: DEFAULT_ITEMS, defaultItem: DEFAULT_MAIN };
  }
  let items = Array.isArray(parsed.items)
    ? parsed.items.filter((id) => CATALOG[id] || (typeof id === "string" && id.startsWith("plugin:")))
    : DEFAULT_ITEMS;
  if (!items.includes("settings")) {
    items.push("settings");
  }
  if (items.length === 0) {
    items = DEFAULT_ITEMS;
  }
  let defaultItem = parsed.defaultItem;
  if (!defaultItem || !items.includes(defaultItem)) {
    defaultItem = items.includes("chats") ? "chats" : items[0];
  }
  return { items, defaultItem };
}

async function saveUiStatePatch(patch) {
  if (!browser) return;
  try {
    const cur = (await invoke("common_store_load", { store: UI_STATE_STORE }).catch(() => null)) || {};
    await invoke("common_store_save", {
      store: UI_STATE_STORE,
      data: { ...(typeof cur === "object" && cur ? cur : {}), ...patch },
    });
  } catch {}
}

function saveKnownPluginTabs(setVal) {
  knownPluginTabsCache = new Set(setVal);
  saveUiStatePatch({ knownPluginTabs: [...knownPluginTabsCache] });
}

function createPanelStore() {
  const { subscribe, set, update } = writable({ items: DEFAULT_ITEMS, defaultItem: DEFAULT_MAIN });

  function save(state) {
    saveUiStatePatch({ panelConfig: state });
  }

  if (browser) {
    invoke("common_store_load", { store: UI_STATE_STORE })
      .then((res) => {
        if (Array.isArray(res?.knownPluginTabs)) {
          knownPluginTabsCache = new Set(res.knownPluginTabs);
        }
        if (res?.panelConfig) {
          set(sanitizePanelConfig(res.panelConfig));
        }
      })
      .catch(() => {});
  }

  return {
    subscribe,
    set: (val) => {
      save(val);
      set(val);
    },
    reorder: (newItems) => {
      update((state) => {
        const next = { ...state, items: newItems };
        save(next);
        return next;
      });
    },
    addItem: (id) => {
      let hasPlugin = false;
      pluginPanelItems.subscribe((m) => { hasPlugin = m.has(id); })();
      if (!CATALOG[id] && !hasPlugin) return;
      update((state) => {
        if (state.items.includes(id)) return state;
        const next = { ...state, items: [...state.items, id] };
        save(next);
        return next;
      });
    },
    removeItem: (id) => {
      if (id === "settings") return;
      update((state) => {
        if (!state.items.includes(id) || state.items.length <= 1) return state;
        const nextItems = state.items.filter((x) => x !== id);
        let nextDefault = state.defaultItem;
        if (nextDefault === id) {
          nextDefault = nextItems.includes("chats") ? "chats" : nextItems[0];
        }
        const next = { items: nextItems, defaultItem: nextDefault };
        save(next);
        return next;
      });
    },
    setDefaultItem: (id) => {
      update((state) => {
        if (!state.items.includes(id)) return state;
        const next = { ...state, defaultItem: id };
        save(next);
        return next;
      });
    },
    reset: () => {
      const def = { items: DEFAULT_ITEMS, defaultItem: DEFAULT_MAIN };
      save(def);
      set(def);
    },
  };
}

export const panelConfig = createPanelStore();

export function registerPluginPanelItem(item) {
  if (!item?.id) return;
  const fullId = item.id.startsWith("plugin:") ? item.id : `plugin:${item.id}`;
  pluginPanelItems.update((map) => {
    const next = new Map(map);
    next.set(fullId, { ...item, id: fullId, isPlugin: true });
    return next;
  });

  if (!knownPluginTabsCache.has(fullId)) {
    knownPluginTabsCache.add(fullId);
    saveKnownPluginTabs(knownPluginTabsCache);
    panelConfig.addItem(fullId);
  }
  return fullId;
}

export function unregisterPluginPanelItem(id) {
  const fullId = id?.startsWith("plugin:") ? id : `plugin:${id}`;
  pluginPanelItems.update((map) => {
    const next = new Map(map);
    next.delete(fullId);
    return next;
  });
}
