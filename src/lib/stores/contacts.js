import { invoke } from "@tauri-apps/api/core";
import { writable, get } from "svelte/store";

import {
  getCurrentAccount
} from "$lib/stores/accounts";

/** @type {Record<number, { store: import("svelte/store").Writable<any>, unsubscribe?: () => void, diskValue?: any }>} */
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
  const entry = cache[cid];
  const accountReady = readContactAccount();

  // Subscribe before the first asynchronous read so the first live update is saved.
  entry.unsubscribe = store.subscribe(async data => {
    if (data === undefined || data === entry.diskValue) return;
    try {
      const account = await accountReady;
      if (!account?.id || cache[cid] !== entry) return;
      const current = await readContactAccount();
      if (current?.id !== account.id || cache[cid] !== entry || get(store) !== data) return;
      await invoke("set_contact", { account: +account.id, contactId: cid, data });
    } catch (err) {
      console.error("[contacts] Failed to persist contact cache:", err);
    }
  });

  accountReady.then(async account => {
    if (!account?.id || cache[cid] !== entry || get(store) !== undefined) return;
    const cached = await invoke("get_contact", { account: +account.id, contactId: cid });
    if (cached && cache[cid] === entry && get(store) === undefined) {
      entry.diskValue = cached;
      store.set(cached);
      contactsSyncVersion.update((v) => v + 1);
    }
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

/** @param {number} id */
function readLiveContact(id) {
  const entry = cache[id];
  const contact = entry && get(entry.store);
  return contact ? { ...contact, displayName: getContactDisplayName(contact) } : null;
}

export const getContactDirect = async contactId => {
  const revision = generation;
  const id = Number(contactId);
  if (!id || id <= 0) return null;
  const existing = readLiveContact(id);
  if (existing) return existing;

  try {
    const account = await getCurrentAccount();
    if (!account?.id || revision !== generation) return null;
    const cached = await invoke("get_contact", { account: +account.id, contactId: id });
    if (revision !== generation) return null;
    const afterDisk = readLiveContact(id);
    if (afterDisk) return afterDisk;
    if (cached) {
      const normalized = { ...cached, displayName: getContactDisplayName(cached) };
      const entry = cache[id];
      if (entry) {
        entry.diskValue = normalized;
        entry.store.set(normalized);
      }
      return normalized;
    }
    const resp = await invoke("fetch_contacts", { userIds: [id] });
    if (revision !== generation) return null;
    const afterFetch = readLiveContact(id);
    if (afterFetch) return afterFetch;
    if (resp?.contacts && resp.contacts.length > 0) {
      const raw = resp.contacts[0];
      const contact = { ...raw, displayName: getContactDisplayName(raw) };
      await updateContact(contact);
      return contact;
    }
  } catch (_) {}
  return null;
};

export const contactsSyncVersion = writable(0);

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
  contactsSyncVersion.update(v => v + 1);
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
  if (contactsLoaded && cachedContacts.length > 0) return cachedContacts;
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
