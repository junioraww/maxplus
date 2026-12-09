import { get } from "svelte/store";
import Session from "$lib/stores/session";
import { currentUser } from "$lib/stores/api";
import { lockScreenState } from "$lib/stores/lockScreen";

export function isAppReadyForLaunchActions() {
  const session = get(Session);
  const userId = get(currentUser);
  const isLocked = Boolean(get(lockScreenState));
  return Boolean(session?.loaded && userId && !isLocked);
}

/**
 * @param {{
 *   onDispatch: (item: any) => Promise<any> | any;
 *   getDedupeKey?: ((item: any) => any) | null;
 * }} opts
 */
export function createLaunchQueue({ onDispatch, getDedupeKey = null }) {
  /** @type {any[]} */
  let pending = [];
  let unsubSession = null;
  let unsubUser = null;
  let unsubLock = null;
  let watchersActive = false;

  function stopWatchers() {
    if (unsubSession) {
      unsubSession();
      unsubSession = null;
    }
    if (unsubUser) {
      unsubUser();
      unsubUser = null;
    }
    if (unsubLock) {
      unsubLock();
      unsubLock = null;
    }
    watchersActive = false;
  }

  async function flush() {
    if (!isAppReadyForLaunchActions() || pending.length === 0) {
      return;
    }
    const queue = [...pending];
    pending = [];
    for (const item of queue) {
      await onDispatch(item);
    }
  }

  function ensureWatchers() {
    if (watchersActive) return;
    watchersActive = true;
    unsubSession = Session.subscribe(() => {
      flush();
    });
    unsubUser = currentUser.subscribe(() => {
      flush();
    });
    unsubLock = lockScreenState.subscribe(() => {
      flush();
    });
  }

  async function enqueue(item) {
    if (!item) return false;
    ensureWatchers();

    if (!isAppReadyForLaunchActions()) {
      const key = getDedupeKey ? getDedupeKey(item) : null;
      if (!key || !pending.some((existing) => getDedupeKey(existing) === key)) {
        pending.push(item);
      }
      return false;
    }

    await onDispatch(item);
    return true;
  }

  return {
    enqueue,
    flush,
    destroy() {
      pending = [];
      stopWatchers();
    },
  };
}
