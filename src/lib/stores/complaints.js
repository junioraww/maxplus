import { writable, get } from "svelte/store";
import { browser } from "$app/environment";
import { invoke } from "@tauri-apps/api/core";
import API from "$lib/stores/api";

const STORE_NAME = "complaints";

const FALLBACK_REASONS = [
  { id: 1, title: "Спам" },
  { id: 2, title: "Насилие и угрозы" },
  { id: 3, title: "Материалы для взрослых" },
  { id: 4, title: "Мошенничество" },
  { id: 5, title: "Оскорбления" },
  { id: 6, title: "Другое" },
];

export const complaintReasons = writable(FALLBACK_REASONS);

let cacheLoaded = false;
async function ensureCacheLoaded() {
  if (cacheLoaded || !browser) return;
  cacheLoaded = true;
  try {
    const saved = await invoke("common_store_load", { store: STORE_NAME });
    if (Array.isArray(saved) && saved.length > 0) {
      complaintReasons.set(saved);
    }
  } catch {}
}

let preloading = null;

export async function preloadComplaintReasons() {
  await ensureCacheLoaded();
  if (preloading) return preloading;
  preloading = (async () => {
    try {
      const api = get(API);
      if (!api?.getComplaintReasons) return;
      const resp = await api.getComplaintReasons();
      const list = [];
      const complains = resp?.complains;
      if (Array.isArray(complains)) {
        for (const item of complains) {
          if (Array.isArray(item?.reasons)) {
            for (const r of item.reasons) {
              const id = r.reasonId ?? r.id;
              const title = r.reasonTitle ?? r.title;
              if (id && title) {
                list.push({ id, title: String(title) });
              }
            }
          }
        }
      }
      if (list.length > 0) {
        const unique = [];
        const seen = new Set();
        for (const r of list) {
          if (!seen.has(r.id)) {
            seen.add(r.id);
            unique.push(r);
          }
        }
        complaintReasons.set(unique);
        if (browser) {
          invoke("common_store_save", { store: STORE_NAME, data: unique }).catch(() => {});
        }
      }
    } catch (e) {
      console.warn("Failed to preload complaint reasons:", e);
    } finally {
      preloading = null;
    }
  })();
  return preloading;
}
