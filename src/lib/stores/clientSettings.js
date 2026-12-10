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
  stickersAutoPlay: true,
  reducedMotion: false,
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
};

export const clientSettings = writable({ ...DEFAULTS });

let loaded = false;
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

export async function reloadClientSettings() {
  if (!browser) return;
  loaded = true;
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
    applyTypographyTier(next.fontSizeTier);
    if (typeof lang === "string" && lang.trim()) {
      next.language = lang;
    }
    if (avatarRes && typeof avatarRes.disableMaxPlusAvatars === "boolean") {
      avatarDisabledStore.set(avatarRes.disableMaxPlusAvatars);
    }
    if (isAndroidPlatform()) {
      const bgEnabled = await invoke("get_background_notifications_enabled").catch(() => null);
      if (typeof bgEnabled === "boolean") {
        next.androidBackgroundNotifications = bgEnabled;
      }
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
  if (loaded) return;
  await reloadClientSettings();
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
