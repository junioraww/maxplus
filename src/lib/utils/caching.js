import {
  updateContact as saveToStore,
  getCachedContacts,
  getContact as getContactStore,
  clearContactsCache
} from "$lib/stores/contacts";
import { invoke } from "$lib/utils/invoke";
import { get as sessionGet } from "$lib/stores/session";
import { writable } from "svelte/store";

const empty = writable(null);
let generation = 0;
const knownContactIds = new Set();
const pendingContactIds = new Set();
const failedContactIds = new Map();

export const clearCachingUtils = () => {
  generation++;
  knownContactIds.clear();
  contactBatch = null;
  pendingContactIds.clear();
  failedContactIds.clear();
  clearContactsCache();
};

export const updateContact = (contact) => {
  if (contact?.id) {
    knownContactIds.add(Number(contact.id));
    pendingContactIds.delete(Number(contact.id));
    failedContactIds.delete(Number(contact.id));
  }
  return saveToStore(contact);
};

/** @param {any[]} chats @param {number} myId */
export const syncContacts = async (chats, myId) => {
  const revision = generation;
  const ids = new Set();
  for (const chat of chats) {
    if (chat?.type !== "DIALOG" || !chat.participants) continue;
    for (const key of Object.keys(chat.participants)) {
      const id = Number(key);
      if (id > 0 && id !== Number(myId) && !knownContactIds.has(id)) ids.add(id);
    }
  }
  if (!ids.size) return;
  await indexCachedContacts(revision);
  if (revision !== generation) return;
  for (const id of ids) requestAndCacheContact(id);
};

/** @param {number} revision */
async function indexCachedContacts(revision) {
  const cached = await getCachedContacts();
  if (revision !== generation) return;
  for (const contact of cached) {
    const id = Number(contact?.id ?? contact);
    if (id > 0) knownContactIds.add(id);
  }
}

let contactBatch = null;

export const getContact = contactId => {
  const id = Number(contactId);
  if (!id || id <= 0) return empty;
  const store = getContactStore(id);
  if (!knownContactIds.has(id)) {
    const revision = generation;
    indexCachedContacts(revision).then(() => {
      if (revision === generation) requestAndCacheContact(id);
    });
  }
  return store;
};

const requestAndCacheContact = async contactId => {
  const id = Number(contactId);
  if (!id || id <= 0) return;
  if (knownContactIds.has(id) || pendingContactIds.has(id)) return;

  const failedAt = failedContactIds.get(id);
  if (failedAt && (Date.now() - failedAt < 15000)) return;

  if (!sessionGet("connected") || !sessionGet("sync")) return;
  const revision = generation;
  pendingContactIds.add(id);

  if (!contactBatch) {
    contactBatch = {
      ids: [],
      promise: new Promise(resolve =>
        setTimeout(resolve, 200)
      )
    };
  }

  contactBatch.ids.push(id);
  const batch = contactBatch;

  await batch.promise;

  if (contactBatch === batch) {
    contactBatch = null;

    if (!sessionGet("connected") || !sessionGet("sync")) {
      for (const cid of batch.ids) {
        pendingContactIds.delete(cid);
      }
      return;
    }

    const validIds = [...new Set(batch.ids)].filter(x => x > 0 && !knownContactIds.has(x));
    if (!validIds.length) return;

    const CHUNK_SIZE = 50;
    for (let i = 0; i < validIds.length; i += CHUNK_SIZE) {
      if (revision !== generation) return;
      const chunk = validIds.slice(i, i + CHUNK_SIZE);
      try {
        const response = await invoke("fetch_contacts", {
          userIds: chunk
        });

        if (revision !== generation) return;
        if (Array.isArray(response?.contacts)) {
          for (const raw of response.contacts) {
            updateContact(raw);
          }
        }
      } catch {
        if (revision !== generation) return;
        const now = Date.now();
        for (const cid of chunk) {
          failedContactIds.set(cid, now);
        }
      } finally {
        if (revision === generation) {
          for (const cid of chunk) pendingContactIds.delete(cid);
        }
      }

      if (i + CHUNK_SIZE < validIds.length) {
        await new Promise(r => setTimeout(r, 60));
      }
    }
  }
};

export const getContactAsync = async contactId => {
  const id = Number(contactId);
  if (!id || id <= 0) return empty;

  const store = getContactStore(id);
  if (!knownContactIds.has(id)) {
    const revision = generation;
    await indexCachedContacts(revision);
    if (revision === generation) await requestAndCacheContact(id);
  }
  return store;
};
