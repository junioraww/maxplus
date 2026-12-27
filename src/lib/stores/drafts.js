import { writable, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";

export const chatDrafts = writable(new Map());

let isInitialized = false;
let persistTimeout = null;

export async function initDrafts() {
  try {
    const raw = await invoke("common_store_load", { store: "chat_drafts" });
    if (raw && typeof raw === "object") {
      const map = new Map();
      const entries = Array.isArray(raw) ? raw : Object.entries(raw);
      for (const [k, v] of entries) {
        if (v && typeof v === "object" && v.text) {
          map.set(String(k), v);
          if (!isNaN(Number(k))) map.set(Number(k), v);
        } else if (typeof v === "string" && v) {
          map.set(String(k), { text: v, time: Date.now() });
          if (!isNaN(Number(k))) map.set(Number(k), { text: v, time: Date.now() });
        }
      }
      chatDrafts.set(map);
    } else {
      chatDrafts.set(new Map());
    }
    isInitialized = true;
  } catch (e) {
    console.error("Failed to load drafts from rust store:", e);
  }
}

function persistDrafts(draftsMap) {
  if (persistTimeout) clearTimeout(persistTimeout);
  persistTimeout = setTimeout(async () => {
    try {
      const data = {};
      for (const [k, v] of draftsMap.entries()) {
        const idStr = String(k);
        if (!data[idStr] && v?.text) {
          data[idStr] = v;
        }
      }
      await invoke("common_store_save", { store: "chat_drafts", data });
    } catch (e) {
      console.error("Failed to persist drafts to rust store:", e);
    }
  }, 150);
}

export function setChatDraft(chatId, text, elements = null) {
  if (chatId == null) return;
  chatDrafts.update((map) => {
    const next = new Map(map);
    const trimmed = typeof text === "string" ? text.trim() : "";
    const idStr = String(chatId);
    const idNum = Number(chatId);
    if (!trimmed) {
      next.delete(chatId);
      next.delete(idStr);
      if (!isNaN(idNum)) next.delete(idNum);
    } else {
      const hasElements = Array.isArray(elements) && elements.length > 0;
      const entry = hasElements
        ? { text, elements, time: Date.now() }
        : { text, time: Date.now() };
      next.set(chatId, entry);
      next.set(idStr, entry);
      if (!isNaN(idNum)) next.set(idNum, entry);
    }
    persistDrafts(next);
    return next;
  });
}

export function getChatDraftData(chatId) {
  if (chatId == null) return { text: "", elements: [] };
  const map = get(chatDrafts);
  const found = map.get(chatId) || map.get(String(chatId)) || (!isNaN(Number(chatId)) ? map.get(Number(chatId)) : null);
  return {
    text: found?.text || "",
    elements: Array.isArray(found?.elements) ? found.elements : [],
  };
}

export function getChatDraft(chatId) {
  return getChatDraftData(chatId).text;
}

export function clearChatDraft(chatId) {
  setChatDraft(chatId, "");
}

const pendingAttachesMap = new Map();

export function setChatPendingAttaches(chatId, list) {
  if (chatId == null) return;
  const key = String(chatId);
  if (Array.isArray(list) && list.length > 0) {
    pendingAttachesMap.set(key, [...list]);
  } else {
    pendingAttachesMap.delete(key);
  }
}

export function getChatPendingAttaches(chatId) {
  if (chatId == null) return [];
  const saved = pendingAttachesMap.get(String(chatId));
  return Array.isArray(saved) ? [...saved] : [];
}

export function clearChatPendingAttaches(chatId) {
  if (chatId == null) return;
  pendingAttachesMap.delete(String(chatId));
}
