import { writable, derived, get } from "svelte/store";
import { browser } from "$app/environment";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { platform } from "@tauri-apps/plugin-os";
import { clearAllSafeAvatarCaches } from "$lib/services/AvatarSyncManager";
import {
  DEFAULT_FONT_TIER,
  clampFontTier,
  resolveFontTierFromLegacyPx,
  getMsgFontSizeForTier,
  applyTypographyTier,
} from "$lib/utils/typography";

const STORE_NAME = "client_settings";
const AVATAR_STORE_KEY = "avatar_settings";

const DEFAULTS = {
  sendByEnter: true,
  fontSize: getMsgFontSizeForTier(DEFAULT_FONT_TIER),
  fontSizeTier: DEFAULT_FONT_TIER,
  largeEmoji: true,
  autoDownloadPhotos: true,
  autoDownloadVideos: false,
  autoDownloadFiles: false,
  autoPlayGifs: true,
  autoPlayVideos: true,
  saveToGallery: false,
  animationsEnabled: true,
  animojiEnabled: true,
  stickersAutoPlay: true,
  reducedMotion: false,
  doubleTapReaction: "👍",
  language: "ru",
  contactsImportPromptedByAccount: {},
  androidBackgroundNotifications: true,
  saveOthersDeletedMessages: true,
  hideMyDeletedMessages: true,
  autoDownloadEncryptedMedia: true,
  callSoundEnabled: true,
  callVibrationEnabled: true,
  desktopPreviewEnabled: true,
  rememberVideoPlaybackSpeed: false,
  videoPlaybackSpeed: 1.0,
  loopVideo: true,
  snowConfig: [null, 0, 1, 1, 1, 1],
};

export const clientSettings = writable({ ...DEFAULTS });

/** @type {Promise<void> | null} */
let settingsLoad = null;
let settingsRevision = 0;
let listening = false;

function isAndroidPlatform() {
  try {
    return platform() === "android";
  } catch {
    return typeof navigator !== "undefined" && /android/i.test(navigator.userAgent || "");
  }
}

const avatarDisabledStore = writable(false);

function setDisableAvatars(val) {
  const bool = Boolean(val);
  avatarDisabledStore.set(bool);
  if (browser) {
    invoke("common_store_save", {
      store: AVATAR_STORE_KEY,
      data: { disableMaxPlusAvatars: bool },
    }).catch(() => {});
  }
  if (bool) clearAllSafeAvatarCaches().catch(() => {});
}

export const disableMaxPlusAvatars = {
  subscribe: avatarDisabledStore.subscribe,
  set: setDisableAvatars,
  toggle: () => setDisableAvatars(!get(avatarDisabledStore)),
};

function createClientBoolStore(key) {
  const view = derived(clientSettings, (s) => Boolean(s[key]));
  return {
    subscribe: view.subscribe,
    set: (val) => updateClientSetting(key, Boolean(val)),
    toggle: () => updateClientSetting(key, !Boolean(get(clientSettings)[key])),
  };
}

export const saveOthersDeletedMessages = createClientBoolStore("saveOthersDeletedMessages");
export const hideMyDeletedMessages = createClientBoolStore("hideMyDeletedMessages");
export const autoDownloadEncryptedMedia = createClientBoolStore("autoDownloadEncryptedMedia");

export function isSeasonalSnowWindow(date = new Date()) {
  const month = date.getMonth();
  const day = date.getDate();
  return (month === 11 && day >= 1) || (month === 0 && day <= 14);
}

export function updateSnowConfig(index, value) {
  const cur = get(clientSettings).snowConfig;
  const next = Array.isArray(cur) ? [...cur] : [...DEFAULTS.snowConfig];
  while (next.length < DEFAULTS.snowConfig.length) {
    next.push(DEFAULTS.snowConfig[next.length]);
  }
  next[index] = value;
  return updateClientSetting("snowConfig", next);
}

function getLocalDayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
}

const dayKey = writable(getLocalDayKey(), (set) => {
  if (!browser) return;
  const syncDay = () => set(getLocalDayKey());
  const timer = setInterval(syncDay, 300_000);
  const onVisible = () => {
    if (document.visibilityState === "visible") syncDay();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", syncDay);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", syncDay);
  };
});

export const effectiveSnowConfig = derived([clientSettings, dayKey], ([$s]) => {
  const cfg = Array.isArray($s.snowConfig) ? $s.snowConfig : DEFAULTS.snowConfig;
  const rawEnabled = cfg[0];
  const rawScope = cfg[1];
  const rawDensity = cfg[2];
  const rawGarland = cfg[3];
  const rawBlockSettle = cfg[4];
  const rawSpeed = cfg[5];

  const animationsAllowed = !$s.reducedMotion && $s.animationsEnabled !== false;
  let active = false;
  if (animationsAllowed) {
    if (rawEnabled === 1 || rawEnabled === true) {
      active = true;
    } else if (rawEnabled === null || rawEnabled === undefined) {
      active = isSeasonalSnowWindow();
    }
  }
  const speed = Number(rawSpeed);
  const density = rawDensity === 0 ? "low" : rawDensity === 2 ? "high" : "normal";
  const densityFactor = density === "low" ? 0.6 : density === "high" ? 1.6 : 1.0;
  return {
    active,
    scope: rawScope === 1 ? "chats" : "everywhere",
    speedMultiplier: Number.isFinite(speed) ? Math.max(1, Math.min(100, speed)) : 1,
    blockSettleEnabled: rawBlockSettle !== 0 && rawBlockSettle !== false,
    density,
    densityFactor,
    garlandsEnabled: active && rawGarland !== 0 && rawGarland !== false,
  };
});

export async function reloadClientSettings() {
  if (!browser) return;
  settingsLoad = loadClientSettings(++settingsRevision);
  return settingsLoad;
}

/** @param {number} revision */
async function loadClientSettings(revision) {
  try {
    const [res, lang, avatarRes] = await Promise.all([
      invoke("common_store_load", { store: STORE_NAME }).catch(() => null),
      invoke("common_store_load", { store: "language" }).catch(() => null),
      invoke("common_store_load", { store: AVATAR_STORE_KEY }).catch(() => null),
    ]);
    const next = { ...DEFAULTS };
    if (res && typeof res === "object") {
      Object.assign(next, res);
      if (typeof res.fontSizeTier !== "number" && typeof res.fontSize === "number") {
        next.fontSizeTier = resolveFontTierFromLegacyPx(res.fontSize);
      }
    }
    next.fontSizeTier = clampFontTier(next.fontSizeTier);
    next.fontSize = getMsgFontSizeForTier(next.fontSizeTier);
    if (typeof lang === "string" && lang.trim()) {
      next.language = lang;
    }
    if (isAndroidPlatform()) {
      const bgEnabled = await invoke("get_background_notifications_enabled").catch(() => null);
      if (typeof bgEnabled === "boolean") {
        next.androidBackgroundNotifications = bgEnabled;
      }
    }
    if (revision !== settingsRevision) return;
    applyTypographyTier(next.fontSizeTier);
    if (avatarRes && typeof avatarRes.disableMaxPlusAvatars === "boolean") {
      avatarDisabledStore.set(avatarRes.disableMaxPlusAvatars);
    }
    clientSettings.set(next);
  } catch (e) {
    console.error("Failed to load client_settings:", e);
  }
}

export async function initClientSettings() {
  if (!browser) return;
  if (!listening) {
    listening = true;
    listen("client-settings:changed", (event) => {
      const patch = event?.payload;
      if (patch && typeof patch === "object") {
        clientSettings.update((cur) => {
          const updated = { ...cur, ...patch };
          if (typeof patch.fontSizeTier === "number") {
            updated.fontSizeTier = clampFontTier(patch.fontSizeTier);
            updated.fontSize = getMsgFontSizeForTier(updated.fontSizeTier);
            applyTypographyTier(updated.fontSizeTier);
          }
          return updated;
        });
      }
    }).catch(() => {});
  }
  // The home screen can check the import prompt while startup or an account switch is loading settings.
  if (!settingsLoad) reloadClientSettings();
  let pending;
  do {
    pending = settingsLoad;
    await pending;
  } while (pending !== settingsLoad);
}

export async function setAndroidBackgroundNotifications(enabled) {
  const nextVal = Boolean(enabled);
  clientSettings.update((cur) => ({ ...cur, androidBackgroundNotifications: nextVal }));
  if (!browser) return;
  try {
    await invoke("set_background_notifications_enabled", { enabled: nextVal });
  } catch (e) {
    console.error("Failed to set android background notifications:", e);
  }
}

export async function updateClientSetting(key, value) {
  let nextState;
  clientSettings.update((cur) => {
    if (key === "fontSizeTier") {
      const tier = clampFontTier(value);
      applyTypographyTier(tier);
      nextState = { ...cur, fontSizeTier: tier, fontSize: getMsgFontSizeForTier(tier) };
    } else {
      nextState = { ...cur, [key]: value };
    }
    return nextState;
  });
  if (!browser || !nextState) return;
  try {
    if (key === "language") {
      await invoke("common_store_save", { store: "language", data: value });
      return;
    }
    const { androidBackgroundNotifications: _bg, language: _lang, ...accountPayload } = nextState;
    await invoke("common_store_save", { store: STORE_NAME, data: accountPayload });
  } catch (e) {
    console.error("Failed to save client_settings:", e);
  }
}
