import { writable } from "svelte/store";
import { browser } from "$app/environment";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { platform } from "@tauri-apps/plugin-os";

const STORE_NAME = "client_settings";

const DEFAULTS = {
  sendByEnter: true,
  fontSize: 15,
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

export async function initClientSettings() {
  if (!browser) return;
  if (!listening) {
    listening = true;
    listen("client-settings:changed", (event) => {
      const patch = event?.payload;
      if (patch && typeof patch === "object") {
        clientSettings.update((cur) => ({ ...cur, ...patch }));
      }
    }).catch(() => {});
  }
  if (loaded) return;
  loaded = true;
  try {
    const res = await invoke("common_store_load", { store: STORE_NAME });
    if (res && typeof res === "object") {
      clientSettings.set({ ...DEFAULTS, ...res });
    }
    if (isAndroidPlatform()) {
      const bgEnabled = await invoke("get_background_notifications_enabled").catch(() => null);
      if (typeof bgEnabled === "boolean") {
        clientSettings.update((cur) => ({ ...cur, androidBackgroundNotifications: bgEnabled }));
      }
    }
  } catch (e) {
    console.error("Failed to load client_settings:", e);
  }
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
    nextState = { ...cur, [key]: value };
    return nextState;
  });
  if (!browser || !nextState) return;
  try {
    await invoke("common_store_save", { store: STORE_NAME, data: nextState });
  } catch (e) {
    console.error("Failed to save client_settings:", e);
  }
}
