import { derived, get, writable } from "svelte/store";
import API from "./api";
import { getContact } from "./contacts";
import Session from "./session";

// Background lookups must not trigger MobileApi.waitSync() reconnections.
export const botLookupReady = derived(Session, (/** @type {Record<string, any>} */ session) =>
  Boolean(session.connected && session.sync)
);

// Contact stores belong to the current account and are discarded on account change.
const profiles = new WeakMap();
const TTL = 5 * 60_000;

/** @param {number} botId */
export function getBotProfile(botId) {
  const contact = getContact(botId);
  if (profiles.has(contact)) return profiles.get(contact);

  /** @type {import("svelte/store").Writable<Record<string, any> | null>} */
  const info = writable(null);
  let expires = 0;
  /** @type {Promise<any> | null} */
  let pending = null;
  async function refresh() {
    try {
      const result = await get(API).getBotInfo(botId);
      if (result && !result.error) {
        info.set(result);
        expires = Date.now() + TTL;
      }
    } catch {
      // Keep the last known profile and allow a retry when the chat opens.
    }
    return get(info);
  }
  function load() {
    if (Date.now() < expires) return Promise.resolve(get(info));
    pending ??= refresh().finally(() => { pending = null; });
    return pending;
  }
  const profile = { subscribe: info.subscribe, load };
  profiles.set(contact, profile);
  return profile;
}
