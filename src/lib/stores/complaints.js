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
export const complaintReasonsByType = writable({});

let cacheLoaded = false;
async function ensureCacheLoaded() {
  if (cacheLoaded || !browser) return;
  cacheLoaded = true;
  try {
    const saved = await invoke("common_store_load", { store: STORE_NAME });
    if (Array.isArray(saved) && saved.length > 0) {
      complaintReasons.set(saved);
    } else if (saved && typeof saved === "object") {
      if (Array.isArray(saved.flat) && saved.flat.length > 0) {
        complaintReasons.set(saved.flat);
      }
      if (saved.byType && typeof saved.byType === "object") {
        complaintReasonsByType.set(saved.byType);
      }
    }
  } catch {}
}

let preloading = null;

function normalizeReasonList(reasons) {
  const out = [];
  const seen = new Set();
  for (const r of reasons || []) {
    const id = r.reasonId ?? r.id;
    const title = r.reasonTitle ?? r.title;
    if (id && title && !seen.has(id)) {
      seen.add(id);
      out.push({ id, title: String(title) });
    }
  }
  return out;
}

export async function preloadComplaintReasons() {
  await ensureCacheLoaded();
  if (preloading) return preloading;
  preloading = (async () => {
    try {
      const api = get(API);
      if (!api?.getComplaintReasons) return;
      const resp = await api.getComplaintReasons();
      const list = [];
      const byType = {};
      const complains = resp?.complains;
      if (Array.isArray(complains)) {
        for (const item of complains) {
          const normalized = normalizeReasonList(item?.reasons);
          if (item?.typeId != null && normalized.length > 0) {
            const key = String(item.typeId);
            byType[key] = normalizeReasonList([...(byType[key] || []), ...normalized]);
          }
          list.push(...normalized);
        }
      }
      const unique = normalizeReasonList(list);
      if (unique.length > 0) {
        complaintReasons.set(unique);
      }
      if (Object.keys(byType).length > 0) {
        complaintReasonsByType.set(byType);
      }
      if ((unique.length > 0 || Object.keys(byType).length > 0) && browser) {
        invoke("common_store_save", {
          store: STORE_NAME,
          data: { flat: unique, byType }
        }).catch(() => {});
      }
    } catch (e) {
      console.warn("Failed to preload complaint reasons:", e);
    } finally {
      preloading = null;
    }
  })();
  return preloading;
}
