import { writable, derived, get } from "svelte/store";
import { browser } from "$app/environment";
import { invoke } from "@tauri-apps/api/core";
import {
  MIN_LEFT_COL_WIDTH,
  MAX_LEFT_COL_WIDTH,
  MIN_MAIN_COL_WIDTH,
  COMPACT_LEFT_COL_WIDTH,
  COMPACT_COLLAPSE_THRESHOLD,
  COMPACT_EXPAND_THRESHOLD,
  SPLIT_BODY_MIN_WIDTH,
  RAIL_AUTO_MIN_WIDTH,
  TABLET_MAX_WIDTH,
  DEFAULT_FOLDERS_RAIL_WIDTH,
  MIN_FOLDERS_RAIL_WIDTH,
  MAX_FOLDERS_RAIL_WIDTH,
  DEFAULT_LEFT_RATIO,
  DEFAULT_PREFS,
  computeAdaptiveMetrics,
  resolveLeftDragState,
  resolveRailDragWidth,
} from "./adaptiveLayoutMath.js";

export {
  MIN_LEFT_COL_WIDTH,
  MAX_LEFT_COL_WIDTH,
  MIN_MAIN_COL_WIDTH,
  COMPACT_LEFT_COL_WIDTH,
  COMPACT_COLLAPSE_THRESHOLD,
  COMPACT_EXPAND_THRESHOLD,
  SPLIT_BODY_MIN_WIDTH,
  RAIL_AUTO_MIN_WIDTH,
  TABLET_MAX_WIDTH,
  DEFAULT_FOLDERS_RAIL_WIDTH,
  MIN_FOLDERS_RAIL_WIDTH,
  MAX_FOLDERS_RAIL_WIDTH,
  DEFAULT_LEFT_RATIO,
  computeAdaptiveMetrics,
  resolveLeftDragState,
  resolveRailDragWidth,
};

const UI_STATE_STORE = "ui_state";

const initialViewport =
  browser && typeof window !== "undefined" ? window.innerWidth : 1024;

export const viewportWidth = writable(initialViewport);
export const layoutPrefs = writable({ ...DEFAULT_PREFS });

let prefsLoaded = false;
let prefsLoadDone = false;
let initPromise = null;
const dirtyKeysBeforeLoad = new Set();
let persistChain = Promise.resolve();

function applyDensityAttr(density) {
  if (!browser || typeof document === "undefined") return;
  if (density === "compact") {
    document.documentElement.setAttribute("data-chat-density", "compact");
  } else {
    document.documentElement.removeAttribute("data-chat-density");
  }
}

function persistLayoutPrefs() {
  if (!browser) return Promise.resolve();
  persistChain = persistChain
    .then(async () => {
      if (initPromise) {
        await initPromise.catch(() => {});
      }
      try {
        const cur = await invoke("common_store_load", { store: UI_STATE_STORE });
        if (cur !== null && cur !== undefined && typeof cur !== "object") return;
        await invoke("common_store_save", {
          store: UI_STATE_STORE,
          data: {
            ...(cur || {}),
            adaptiveLayout: get(layoutPrefs),
          },
        });
      } catch {}
    })
    .catch(() => {});
  return persistChain;
}

export function initAdaptiveLayout() {
  if (!browser) return Promise.resolve();
  if (typeof window !== "undefined") {
    viewportWidth.set(window.innerWidth);
  }
  if (prefsLoaded) return initPromise || Promise.resolve();
  prefsLoaded = true;
  initPromise = (async () => {
    try {
      const res = await invoke("common_store_load", { store: UI_STATE_STORE }).catch(() => null);
      if (res?.adaptiveLayout && typeof res.adaptiveLayout === "object") {
        layoutPrefs.update((cur) => {
          const merged = { ...DEFAULT_PREFS, ...res.adaptiveLayout };
          for (const key of dirtyKeysBeforeLoad) {
            if (key in cur) {
              merged[key] = cur[key];
            }
          }
          applyDensityAttr(merged.chatListDensity);
          return merged;
        });
      }
    } catch {}
    prefsLoadDone = true;
  })();
  return initPromise;
}

export function setViewportWidth(nextWidth) {
  if (!Number.isFinite(nextWidth) || nextWidth <= 0) return;
  const rounded = Math.round(nextWidth);
  if (get(viewportWidth) !== rounded) {
    viewportWidth.set(rounded);
  }
}

export function updateLayoutPrefs(patch) {
  if (!prefsLoadDone && patch && typeof patch === "object") {
    for (const key of Object.keys(patch)) {
      dirtyKeysBeforeLoad.add(key);
    }
  }
  let next;
  layoutPrefs.update((cur) => {
    next = { ...cur, ...patch };
    return next;
  });
  if (next) {
    applyDensityAttr(next.chatListDensity);
    persistLayoutPrefs();
  }
}

export function commitLeftColumnResize(widthPx, isCompact) {
  const current = get(adaptiveLayout);
  if (!current.isSplitMode) return;
  if (isCompact) {
    updateLayoutPrefs({ isCompactLeft: true });
    return;
  }
  const safeBody = Math.max(SPLIT_BODY_MIN_WIDTH, current.bodyWidth);
  const clamped = Math.max(MIN_LEFT_COL_WIDTH, Math.min(current.maxLeftWidth, Math.round(widthPx)));
  const nextRatio = Math.max(0.01, Math.min(0.72, clamped / safeBody));
  updateLayoutPrefs({ isCompactLeft: false, leftRatio: nextRatio });
}

export function commitFoldersRailResize(widthPx) {
  const vw = get(viewportWidth);
  const clamped = resolveRailDragWidth(widthPx, vw);
  updateLayoutPrefs({ foldersRailWidth: clamped });
}

export function toggleCompactLeft() {
  const cur = get(layoutPrefs);
  updateLayoutPrefs({ isCompactLeft: !cur.isCompactLeft });
}

export function setFoldersLayout(mode) {
  if (mode !== "auto" && mode !== "rail" && mode !== "tabs") return;
  updateLayoutPrefs({ foldersLayout: mode });
}

export function setChatListDensity(density) {
  if (density !== "comfortable" && density !== "compact") return;
  updateLayoutPrefs({ chatListDensity: density });
}

export function resetColumnSizes() {
  updateLayoutPrefs({
    leftRatio: null,
    isCompactLeft: false,
    foldersRailWidth: DEFAULT_FOLDERS_RAIL_WIDTH,
    foldersLayout: "auto",
  });
}

export const adaptiveLayout = derived(
  [viewportWidth, layoutPrefs],
  ([$vw, $prefs]) => computeAdaptiveMetrics($vw, $prefs)
);

export const isSplitMode = derived(adaptiveLayout, ($m) => $m.isSplitMode);
export const showFoldersRail = derived(adaptiveLayout, ($m) => $m.showFoldersRail);
export const isCompactLeft = derived(adaptiveLayout, ($m) => $m.isCompactLeft);
