import { writable } from "svelte/store";

export const foldersState = writable({
  folders: [],
  activeFolderId: "all.chat.folder",
  unreadMap: new Map(),
});

const handlers = {
  selectFolder: null,
  editFolder: null,
  addFolder: null,
  readFolder: null,
  deleteFolder: null,
  reorderFolders: null,
  switchToChatsTab: null,
};

let registrationToken = 0;
let activeAccountId = null;
let pendingFolder = null;
let pendingActions = [];

function normalizeAccountId(userId) {
  return userId != null && userId !== "" ? String(userId) : null;
}

export function clearPendingFolderActions() {
  pendingFolder = null;
  pendingActions = [];
}

export function syncFoldersAccount(nextUserId) {
  const normalized = normalizeAccountId(nextUserId);
  if (normalized === null) {
    if (activeAccountId !== null) {
      clearPendingFolderActions();
    }
    activeAccountId = null;
    return;
  }
  if (activeAccountId !== null && activeAccountId !== normalized) {
    clearPendingFolderActions();
  }
  activeAccountId = normalized;
}

function isActionForCurrentAccount(accountId) {
  return accountId == null || activeAccountId == null || accountId === activeAccountId;
}

function invokeOrQueue(handlerName, arg, shouldSwitchToChats = false) {
  const fn = handlers[handlerName];
  if (typeof fn === "function") {
    fn(arg);
    return;
  }
  pendingActions.push({ handlerName, arg, accountId: activeAccountId });
  if (shouldSwitchToChats && typeof handlers.switchToChatsTab === "function") {
    handlers.switchToChatsTab();
  }
}

export function registerFoldersHandlers(nextHandlers) {
  const myToken = ++registrationToken;
  Object.assign(handlers, nextHandlers);
  return () => {
    if (registrationToken !== myToken) return;
    for (const key of Object.keys(nextHandlers)) {
      if (key in handlers && handlers[key] === nextHandlers[key]) {
        handlers[key] = null;
      }
    }
  };
}

export function flushPendingFolderActions() {
  if (pendingFolder && typeof handlers.selectFolder === "function") {
    const entry = pendingFolder;
    pendingFolder = null;
    if (isActionForCurrentAccount(entry.accountId)) {
      handlers.selectFolder(entry.folder);
    }
  }
  if (pendingActions.length > 0) {
    const remaining = [];
    for (const item of pendingActions) {
      if (!isActionForCurrentAccount(item.accountId)) {
        continue;
      }
      const fn = handlers[item.handlerName];
      if (typeof fn === "function") {
        Promise.resolve(fn(item.arg)).catch((e) => {
          console.error("[foldersState] deferred action failed:", item.handlerName, e);
        });
      } else {
        remaining.push(item);
      }
    }
    pendingActions = remaining;
  }
}

export function resetFoldersSnapshot() {
  foldersState.set({
    folders: [],
    activeFolderId: "all.chat.folder",
    unreadMap: new Map(),
  });
}

export function registerChatsTabSwitcher(fn) {
  handlers.switchToChatsTab = fn;
}

export function updateFoldersSnapshot({ folders, activeFolderId, unreadMap }) {
  foldersState.set({
    folders: folders || [],
    activeFolderId: activeFolderId ?? "all.chat.folder",
    unreadMap: unreadMap || new Map(),
  });
}

export function triggerSelectFolder(folder) {
  if (typeof handlers.switchToChatsTab === "function") {
    handlers.switchToChatsTab();
  }
  if (typeof handlers.selectFolder === "function") {
    pendingFolder = null;
    handlers.selectFolder(folder);
  } else {
    pendingFolder = { folder, accountId: activeAccountId };
  }
}

export function triggerEditFolder(folder) {
  invokeOrQueue("editFolder", folder, true);
}

export function triggerAddFolder() {
  invokeOrQueue("addFolder", undefined, true);
}

export function triggerReadFolder(folder) {
  invokeOrQueue("readFolder", folder, true);
}

export function triggerDeleteFolder(folder) {
  invokeOrQueue("deleteFolder", folder, true);
}

export function triggerReorderFolders(nextFolders) {
  invokeOrQueue("reorderFolders", nextFolders, false);
}
