import { writable, get } from "svelte/store";
import { browser } from "$app/environment";
import { invoke } from "@tauri-apps/api/core";

const STORE_NAME = "chat_scroll";

export const chatScrollStore = writable({});

let loaded = false;
if (browser) {
  invoke("common_store_load", { store: STORE_NAME })
    .then((res) => {
      loaded = true;
      if (res && typeof res === "object" && !Array.isArray(res)) {
        chatScrollStore.update((cur) => ({ ...res, ...cur }));
      }
    })
    .catch(() => {
      loaded = true;
    });
}

function persistPositions(data) {
  if (!browser) return;
  invoke("common_store_save", { store: STORE_NAME, data }).catch(() => {});
}

export function getChatScroll(chatId) {
  if (chatId === undefined || chatId === null) return null;
  const all = get(chatScrollStore);
  return all[String(chatId)] || null;
}

export function saveChatScroll(chatId, info) {
  if (chatId === undefined || chatId === null) return;
  const stringId = String(chatId);
  chatScrollStore.update((all) => {
    const next = { ...all, [stringId]: info };
    if (loaded) persistPositions(next);
    else persistPositions(next);
    return next;
  });
}

export function clearChatScroll(chatId) {
  if (chatId === undefined || chatId === null) return;
  const stringId = String(chatId);
  chatScrollStore.update((all) => {
    const next = { ...all };
    delete next[stringId];
    persistPositions(next);
    return next;
  });
}
