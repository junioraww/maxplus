import { invoke } from "@tauri-apps/api/core";
import { writable, get } from "svelte/store";

import {
  getCurrentAccount
} from "$lib/stores/accounts";

/** @type {Record<number, { store: import("svelte/store").Writable<any>, unsubscribe?: () => void }>} */
const cache = {};
let generation = 0;
/** @type {ReturnType<typeof getCurrentAccount> | null} */
let accountRead = null;

// A snapshot can create hundreds of contact stores in one turn.
function readContactAccount() {
  if (!accountRead) {
    const revision = generation;
    accountRead = getCurrentAccount().finally(() => {
      if (revision === generation) accountRead = null;
    });
  }
  return accountRead;
}

const emptyContactStore = writable(null);

export const getContact = contactId => {
  const cid = Number(contactId);
  if (!cid || cid <= 0 || !Number.isSafeInteger(cid)) return emptyContactStore;
  if (cache[cid]) return cache[cid].store;

  const store = writable(undefined);
  cache[cid] = { store };

  readContactAccount().then(async account => {
    if (!account?.id || cache[cid]?.store !== store) return;
    try {
      if (get(store) === undefined) {
        const cached = await invoke("get_contact", { account: +account.id, contactId: cid });
        if (cached && get(store) === undefined && cache[cid]?.store === store) store.set(cached);
      }
    } catch {}

    if (cache[cid]?.store !== store) return;
    let initial = true;
    cache[cid].unsubscribe = store.subscribe(async data => {
      if (initial) {
        initial = false;
        return;
      }
      if (data !== undefined) {
        try {
          const _account = await readContactAccount();
          if (_account?.id !== account.id || cache[cid]?.store !== store) return;
          await invoke("set_contact", { account: +account.id, contactId: cid, data });
        } catch {}
      }
    });
  }).catch(() => {});

  return store;
};

export function getContactDisplayName(contact) {
  if (!contact) return '';
  if (contact.names?.[0]?.firstName) {
    const fn = contact.names[0].firstName;
    const ln = contact.names[0].lastName || '';
    return `${fn} ${ln}`.trim();
  }
  if (contact.firstName) {
    const ln = contact.lastName || '';
    return `${contact.firstName} ${ln}`.trim();
  }
  return contact.name || contact.displayName || contact.title || '';
}

export function getContactAvatarUrl(contact) {
  if (!contact) return null;
  return contact.baseUrl || contact.baseRawUrl || contact.photo || contact.iconUrl || null;
}

export const getContactDirect = async contactId => {
  const revision = generation;
  const id = Number(contactId);
  if (!id || id <= 0) return null;
  if (cache[id]) {
    const val = get(cache[id].store);
    if (val !== undefined && val !== null) {
      return {
        ...val,
        displayName: getContactDisplayName(val),
      };
    }
  }
  try {
    const account = await getCurrentAccount();
    if (!account?.id) return null;
    const cached = await invoke("get_contact", { account: +account.id, contactId: id });
    if (revision !== generation) return null;
    if (cached) {
      const normalized = {
        ...cached,
        displayName: getContactDisplayName(cached),
      };
      if (cache[id]) {
        cache[id].store.set(normalized);
      }
      return normalized;
    }
    const resp = await invoke("fetch_contacts", { userIds: [id] });
    if (revision !== generation) return null;
    if (resp?.contacts && resp.contacts.length > 0) {
      const raw = resp.contacts[0];
      const contact = {
        ...raw,
        displayName: getContactDisplayName(raw),
      };
      await updateContact(contact);
      return contact;
    }
  } catch (_) {}
  return null;
};

export const updateContact = async contact => {
  if (!contact) throw new Error("Contact can't be undefined");
  if (!contact.id) throw new Error("No contact id!");
  getContact(contact.id).set(contact);
  const key = String(contact.id);
  const idx = contactIndices.get(key);
  if (idx === undefined) {
    contactIndices.set(key, cachedContacts.length);
    cachedContacts.push(contact);
  } else {
    cachedContacts[idx] = contact;
  }
};

let contactsLoaded = false;
/** @type {any[]} */
let cachedContacts = [];
/** @type {Map<string, number>} */
const contactIndices = new Map();
/** @type {Promise<any[]> | null} */
let cachedContactsPromise = null;

/** @param {number} id */
export const hasCachedContact = id => contactIndices.has(String(id));

export const clearContactsCache = () => {
  generation++;
  accountRead = null;
  for (const cid of Object.keys(cache).map(Number)) {
    cache[cid].unsubscribe?.();
    delete cache[cid];
  }
  contactsLoaded = false;
  cachedContacts = [];
  contactIndices.clear();
  cachedContactsPromise = null;
};

export const getCachedContacts = async () => {
  if (contactsLoaded) return cachedContacts;
  if (cachedContactsPromise) return cachedContactsPromise;

  const revision = generation;
  cachedContactsPromise = (async () => {
    try {
      const account = await getCurrentAccount();
      if (!account?.id || revision !== generation) return [];
      const res = await invoke("get_contacts", { account: +account.id });
      if (revision !== generation) return [];
      if (Array.isArray(res)) {
        // Live updates received before this disk read take precedence.
        for (const contact of res) {
          const key = String(contact?.id ?? contact);
          if (!contact || contactIndices.has(key)) continue;
          contactIndices.set(key, cachedContacts.length);
          cachedContacts.push(contact);
        }
        contactsLoaded = true;
      }
      return cachedContacts;
    } catch {
      return revision === generation ? cachedContacts : [];
    } finally {
      if (revision === generation) cachedContactsPromise = null;
    }
  })();

  return cachedContactsPromise;
};
