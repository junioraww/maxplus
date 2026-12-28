import "$lib/utils/browserShim";
import { invoke } from "@tauri-apps/api/core";
import { writable, get } from "svelte/store";
import { goto } from "$app/navigation";
import { getChat, isChatInUserList } from "$lib/stores/messages";

import { currentPresence, clearPresenceCache } from "$lib/stores/presence";

/** @type {import('svelte/store').Writable<number | null | undefined>} */
export const currentUser = writable(undefined);
export const currentUserDetails = writable(undefined);
export const currentSessionCalls = writable(undefined);
export const currentlySyncing = writable(false);
export const currentFolders = writable([]);
export { currentPresence };
export const serverConfig = writable({});
/** @type {import('svelte/store').Writable<number[]>} */
export const currentRealChats = writable([]);
export const currentRealContacts = writable([]);

import MobileApi from "$lib/api/MobileApi";
import MockApi from "$lib/api/MockApi";
import { isBrowserMode } from "$lib/utils/browserShim";
import * as Accounts from "$lib/stores/accounts";
import {
  get as sessionGet,
  set as sessionSet
} from "$lib/stores/session";
import { openLockScreen } from "$lib/stores/lockScreen";
import { initCamouflageOnStartup, isCamouflageLocked } from "$lib/camouflage/store";
import { setStoriesCurrentUserId } from "$lib/stores/stories";
import { syncFoldersAccount } from "$lib/stores/foldersState";
import { resetImageCaches } from "$lib/utils/images";
import { clearCachingUtils } from "$lib/utils/caching";

const API = isBrowserMode() ? new MockApi() : new MobileApi();
if (typeof window !== "undefined") {
  window.__API = API;
}
export default writable(API);

let accountRevision = 0;

// The disk read races the network. A late cache must never replace a newer
// snapshot or populate another account's chat stores.
/** @param {number} accountId @param {number} userId @param {number} revision */
async function showCachedChats(accountId, userId, revision) {
  const chats = await invoke("load_chats", { account: accountId });
  if (!Array.isArray(chats) || !chats.length || sessionGet("sync")) return;
  const active = chats.filter(chat => isChatInUserList(chat, userId));
  if (!active.length) return;
  const current = await Accounts.getCurrentAccount();
  if (revision !== accountRevision || current?.id !== accountId ||
      current.contact?.id !== userId || (current.encryption && !current.unlocked) ||
      sessionGet("sync") || get(currentRealChats).length || get(isCamouflageLocked)) return;

  for (const chat of active) getChat(chat.id).chatInfo.set(chat);
  currentRealChats.set(active.map(chat => chat.id));
  sessionSet("loaded", true);
}

currentUser.subscribe(async userId => {
  const revision = ++accountRevision;
  setStoriesCurrentUserId(userId);
  syncFoldersAccount(userId);
  clearCachingUtils();
  const account = await Accounts.getCurrentAccount().catch(() => null);
  if (revision !== accountRevision) return;
  resetImageCaches(account?.id || 0);

  if (userId === undefined) {
    // current_account_meta already returns the complete account.
    if (!account) return currentUser.set(null);
    await initCamouflageOnStartup();
    if (revision !== accountRevision) return;
    if (account.encryption && (!account.unlocked || !account.meta?.device)) {
      if (!get(isCamouflageLocked)) {
        const type = account.encryption.type;
        if (type !== "pin-1" && type !== "hardware-1") {
          alert("Данные зашифрованы неизвестным способом!");
          return currentUser.set(null);
        }
        openLockScreen({ mode: "decrypt", from: "/auth/select" });
      }
      sessionSet("loaded", true);
      return;
    }
    if (account.contact?.id) {
      currentUserDetails.set(account.contact);
      return currentUser.set(account.contact.id);
    }
  } else if (userId === null) {
    currentRealChats.set([]);
    currentRealContacts.set([]);
    currentFolders.set([]);
    currentSessionCalls.set(undefined);
    sessionSet("sync", false);
    sessionSet("connected", false);
    API.latest_init = 0;
    clearPresenceCache();
    invoke("disconnect").catch(() => {});
    return openAuth();
  }

  if (userId && !sessionGet("loaded") && !isBrowserMode() && !get(isCamouflageLocked) &&
      account?.contact?.id === userId && account.meta?.device &&
      (!account.encryption || account.unlocked)) {
    showCachedChats(account.id, userId, revision).catch(() => {});
  }

  try {
    if (sessionGet("sync")) return;
    if (!sessionGet("connected")) {
      const ok = await API.init(true);
      if (ok && !sessionGet("sync")) await API.sync();
    } else {
      await API.sync();
    }
  } catch (e) {
    console.error(e);
  } finally {
    if (revision === accountRevision) {
      if (userId === undefined) currentUser.set(null);
      else sessionSet("loaded", true);
    }
  }
});

async function openAuth() {
  try {
    const acs = await Accounts.getAccounts().catch(() => []);
    const target = "/auth/" + (acs && acs[0] ? "select" : "login");
    await goto(target, { replaceState: true });
  } finally {
    sessionSet("loaded", true);
  }
}
