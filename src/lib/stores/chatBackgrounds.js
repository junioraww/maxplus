import { writable, get } from "svelte/store";
import { browser } from "$app/environment";
import { invoke } from "@tauri-apps/api/core";

const STORE_NAME = "chat_backgrounds";

/**
 * 10 official-inspired theme presets with shifted gradients (16-256 RGB delta)
 * and lightweight seamless 280x280 SVG pattern tiles.
 */
export const CHAT_BG_THEMES = [
  {
    id: "space",
    label: "Космос",
    pattern: "/patterns/space.svg",
    dark: {
      gradient: "linear-gradient(225deg, #111219 0%, #151620 52%, #0e0f14 100%)",
      radial: "radial-gradient(60% 58% at 92% 15%, rgba(84, 68, 158, 0.10) 0%, transparent 72%), radial-gradient(70% 80% at 6% 82%, rgba(52, 98, 168, 0.08) 0%, transparent 74%)",
      patternBg: "rgba(180, 192, 245, 0.055)",
      bubbleIn: "#2d3042",
      bubbleOut: "linear-gradient(135deg, #4b68f4 0%, #864af5 55%, #b178f8 100%)",
    },
    light: {
      gradient: "linear-gradient(225deg, #9ad2d8 0%, #8abfe8 52%, #7bb4f2 100%)",
      radial: "radial-gradient(60% 58% at 92% 15%, rgba(112, 98, 224, 0.14) 0%, transparent 72%), radial-gradient(70% 80% at 6% 82%, rgba(44, 134, 230, 0.14) 0%, transparent 74%)",
      patternBg: "rgba(15, 92, 168, 0.11)",
      bubbleIn: "#ffffff",
      bubbleOut: "linear-gradient(135deg, #3c6ef6 0%, #7d4bf4 100%)",
    },
  },
  {
    id: "nature",
    label: "Природа",
    pattern: "/patterns/nature.svg",
    dark: {
      gradient: "linear-gradient(225deg, #0b1412 0%, #0f1b18 52%, #09100e 100%)",
      radial: "radial-gradient(60% 58% at 90% 18%, rgba(38, 128, 102, 0.10) 0%, transparent 72%), radial-gradient(70% 80% at 10% 84%, rgba(28, 96, 108, 0.08) 0%, transparent 74%)",
      patternBg: "rgba(130, 212, 184, 0.06)",
      bubbleIn: "#213a36",
      bubbleOut: "linear-gradient(135deg, #1d9a7a 0%, #2ab88f 100%)",
    },
    light: {
      gradient: "linear-gradient(225deg, #9cd2a2 0%, #b8dbba 52%, #d4dec2 100%)",
      radial: "radial-gradient(60% 58% at 90% 18%, rgba(38, 148, 112, 0.14) 0%, transparent 72%)",
      patternBg: "rgba(38, 104, 68, 0.12)",
      bubbleIn: "#ffffff",
      bubbleOut: "linear-gradient(135deg, #198c6f 0%, #29ad86 100%)",
    },
  },
  {
    id: "neon",
    label: "Неон",
    pattern: "/patterns/neon.svg",
    dark: {
      gradient: "linear-gradient(225deg, #100d16 0%, #0e1420 52%, #0a0c12 100%)",
      radial: "radial-gradient(60% 58% at 94% 14%, rgba(136, 56, 198, 0.11) 0%, transparent 70%), radial-gradient(70% 100% at 4% 80%, rgba(0, 152, 192, 0.09) 0%, transparent 72%)",
      patternBg: "radial-gradient(circle at 90% 15%, rgba(176, 114, 240, 0.10), rgba(76, 198, 232, 0.08))",
      bubbleIn: "#252840",
      bubbleOut: "linear-gradient(135deg, #7c3aed 0%, #06b6d4 100%)",
    },
    light: {
      gradient: "linear-gradient(225deg, #c196e8 0%, #9ac3e8 55%, #b59ce6 100%)",
      radial: "radial-gradient(60% 58% at 94% 14%, rgba(148, 52, 225, 0.14) 0%, transparent 70%)",
      patternBg: "linear-gradient(135deg, rgba(102, 46, 198, 0.13), rgba(14, 120, 168, 0.13))",
      bubbleIn: "#ffffff",
      bubbleOut: "linear-gradient(135deg, #6d36e2 0%, #089ec2 100%)",
    },
  },
  {
    id: "city",
    label: "Город",
    pattern: "/patterns/city.svg",
    dark: {
      gradient: "linear-gradient(225deg, #0b1020 0%, #10172c 52%, #090d18 100%)",
      radial: "radial-gradient(60% 58% at 90% 16%, rgba(198, 156, 58, 0.09) 0%, transparent 70%), radial-gradient(70% 80% at 8% 82%, rgba(48, 102, 188, 0.10) 0%, transparent 72%)",
      patternBg: "rgba(182, 206, 250, 0.06)",
      bubbleIn: "#233458",
      bubbleOut: "linear-gradient(135deg, #2d66e8 0%, #4e8df7 100%)",
    },
    light: {
      gradient: "linear-gradient(225deg, #98bceb 0%, #b5cef2 52%, #e0d5b4 100%)",
      radial: "radial-gradient(60% 58% at 90% 16%, rgba(215, 166, 48, 0.16) 0%, transparent 70%)",
      patternBg: "rgba(28, 62, 136, 0.12)",
      bubbleIn: "#ffffff",
      bubbleOut: "linear-gradient(135deg, #2358d8 0%, #437ef0 100%)",
    },
  },
  {
    id: "lebedev",
    label: "Лебедев",
    pattern: "/patterns/lebedev.svg",
    dark: {
      gradient: "linear-gradient(225deg, #100f0e 0%, #161514 52%, #0c0b0b 100%)",
      radial: "radial-gradient(60% 58% at 90% 15%, rgba(110, 122, 148, 0.08) 0%, transparent 70%)",
      patternBg: "rgba(210, 215, 225, 0.05)",
      bubbleIn: "#2a2c35",
      bubbleOut: "linear-gradient(135deg, #4b5568 0%, #68748a 100%)",
    },
    light: {
      gradient: "linear-gradient(225deg, #c2c8d4 0%, #cfd5e0 52%, #bac1ce 100%)",
      radial: "radial-gradient(60% 58% at 90% 15%, rgba(92, 106, 132, 0.12) 0%, transparent 70%)",
      patternBg: "rgba(40, 46, 58, 0.11)",
      bubbleIn: "#ffffff",
      bubbleOut: "linear-gradient(135deg, #3e4756 0%, #586478 100%)",
    },
  },
  {
    id: "ny_green",
    label: "Новый год (зелёный)",
    pattern: "/patterns/ny.svg",
    dark: {
      gradient: "linear-gradient(225deg, #0b1611 0%, #102019 52%, #08110d 100%)",
      radial: "radial-gradient(60% 58% at 92% 16%, rgba(192, 128, 52, 0.09) 0%, transparent 70%), radial-gradient(70% 80% at 8% 82%, rgba(36, 132, 86, 0.08) 0%, transparent 72%)",
      patternBg: "rgba(182, 228, 200, 0.055)",
      bubbleIn: "#203e31",
      bubbleOut: "linear-gradient(135deg, #218c5b 0%, #2fa86f 100%)",
    },
    light: {
      gradient: "linear-gradient(225deg, #98cfb0 0%, #b3dbc2 52%, #cbe0c8 100%)",
      radial: "radial-gradient(60% 58% at 92% 16%, rgba(212, 142, 56, 0.14) 0%, transparent 70%)",
      patternBg: "rgba(24, 84, 56, 0.11)",
      bubbleIn: "#ffffff",
      bubbleOut: "linear-gradient(135deg, #1e8254 0%, #2c9c68 100%)",
    },
  },
  {
    id: "ny_orange",
    label: "Новый год (янтарный)",
    pattern: "/patterns/ny.svg",
    dark: {
      gradient: "linear-gradient(225deg, #18100c 0%, #211610 52%, #130c09 100%)",
      radial: "radial-gradient(60% 58% at 92% 16%, rgba(204, 120, 44, 0.10) 0%, transparent 70%)",
      patternBg: "rgba(238, 208, 178, 0.055)",
      bubbleIn: "#3e2b20",
      bubbleOut: "linear-gradient(135deg, #d96b27 0%, #ee8c3a 100%)",
    },
    light: {
      gradient: "linear-gradient(225deg, #e0a396 0%, #eab9a4 52%, #f0cfb4 100%)",
      radial: "radial-gradient(60% 58% at 92% 16%, rgba(216, 118, 42, 0.15) 0%, transparent 70%)",
      patternBg: "rgba(128, 62, 24, 0.12)",
      bubbleIn: "#ffffff",
      bubbleOut: "linear-gradient(135deg, #cc5f1e 0%, #e27e2e 100%)",
    },
  },
  {
    id: "feb23",
    label: "23 Февраля",
    pattern: "/patterns/feb23.svg",
    dark: {
      gradient: "linear-gradient(225deg, #0b0e18 0%, #101522 52%, #080b12 100%)",
      radial: "radial-gradient(60% 58% at 90% 15%, rgba(68, 112, 178, 0.09) 0%, transparent 70%)",
      patternBg: "rgba(182, 204, 238, 0.055)",
      bubbleIn: "#263246",
      bubbleOut: "linear-gradient(135deg, #3a6bc4 0%, #5284dc 100%)",
    },
    light: {
      gradient: "linear-gradient(225deg, #74c6b5 0%, #7eb8e8 52%, #8aaef2 100%)",
      radial: "radial-gradient(60% 58% at 90% 15%, rgba(64, 114, 188, 0.14) 0%, transparent 70%)",
      patternBg: "rgba(32, 62, 108, 0.12)",
      bubbleIn: "#ffffff",
      bubbleOut: "linear-gradient(135deg, #3262ba 0%, #4878cf 100%)",
    },
  },
  {
    id: "mar8",
    label: "8 Марта",
    pattern: "/patterns/mar8.svg",
    dark: {
      gradient: "linear-gradient(225deg, #160c14 0%, #1f111c 52%, #11090f 100%)",
      radial: "radial-gradient(60% 58% at 92% 16%, rgba(192, 92, 138, 0.10) 0%, transparent 70%)",
      patternBg: "rgba(240, 198, 222, 0.055)",
      bubbleIn: "#44283d",
      bubbleOut: "linear-gradient(135deg, #c94b86 0%, #e26ba2 100%)",
    },
    light: {
      gradient: "linear-gradient(225deg, #ee949d 0%, #e8a4da 52%, #dfb0ec 100%)",
      radial: "radial-gradient(60% 58% at 92% 16%, rgba(218, 98, 158, 0.14) 0%, transparent 70%)",
      patternBg: "rgba(118, 36, 78, 0.12)",
      bubbleIn: "#ffffff",
      bubbleOut: "linear-gradient(135deg, #be417b 0%, #d85d96 100%)",
    },
  },
  {
    id: "simple",
    label: "Простая",
    pattern: null,
    dark: {
      gradient: "linear-gradient(180deg, #0e0e11 0%, #0e0e11 100%)",
      radial: "none",
      patternBg: "transparent",
      bubbleIn: "#292b36",
      bubbleOut: "linear-gradient(135deg, #2580f6 0%, #4a96ff 100%)",
    },
    light: {
      gradient: "linear-gradient(180deg, #d8dde6 0%, #d8dde6 100%)",
      radial: "none",
      patternBg: "transparent",
      bubbleIn: "#ffffff",
      bubbleOut: "linear-gradient(135deg, #0077ff 0%, #2d90ff 100%)",
    },
  },
];

export function getChatBgTheme(id) {
  return CHAT_BG_THEMES.find((t) => t.id === id) || CHAT_BG_THEMES[0];
}

const DEFAULT_STATE = {
  global: { kind: "theme", themeId: "space", updatedAt: 0 },
  chats: {},
  handledMsgs: {},
  autoApplyFromPeers: true,
};

export const chatBackgroundsStore = writable({ ...DEFAULT_STATE });

let initialized = false;

async function persistState(next) {
  if (!browser) return;
  try {
    await invoke("common_store_save", { store: STORE_NAME, data: next });
  } catch (e) {
    console.error("Failed to save chat backgrounds:", e);
  }
}

export async function initChatBackgrounds() {
  if (!browser || initialized) return;
  initialized = true;
  try {
    const saved = await invoke("common_store_load", { store: STORE_NAME });
    if (saved && typeof saved === "object") {
      chatBackgroundsStore.set({
        global: saved.global || DEFAULT_STATE.global,
        chats: saved.chats && typeof saved.chats === "object" ? saved.chats : {},
        handledMsgs: saved.handledMsgs && typeof saved.handledMsgs === "object" ? saved.handledMsgs : {},
        autoApplyFromPeers: saved.autoApplyFromPeers !== false,
      });
    }
  } catch (e) {
    console.error("Failed to load chat backgrounds:", e);
  }
}

async function deleteOldFiles(prevEntry, nextEntry) {
  if (!browser || !prevEntry || prevEntry.kind !== "image") return;
  const toDelete = [];
  if (prevEntry.origPath && prevEntry.origPath !== nextEntry?.origPath) {
    toDelete.push(prevEntry.origPath);
  }
  if (prevEntry.blurPath && prevEntry.blurPath !== nextEntry?.blurPath) {
    toDelete.push(prevEntry.blurPath);
  }
  for (const p of toDelete) {
    invoke("chat_wallpaper_delete_file", { path: p }).catch(() => {});
  }
}

export async function setGlobalThemeBg(themeId) {
  const state = get(chatBackgroundsStore);
  const nextEntry = { kind: "theme", themeId, updatedAt: Date.now() };
  await deleteOldFiles(state.global, nextEntry);
  const next = { ...state, global: nextEntry };
  chatBackgroundsStore.set(next);
  await persistState(next);
}

export async function setChatThemeBg(chatId, themeId) {
  const key = String(chatId);
  const state = get(chatBackgroundsStore);
  const prevEntry = state.chats[key];
  const nextEntry = { kind: "theme", themeId, updatedAt: Date.now() };
  await deleteOldFiles(prevEntry, nextEntry);
  const next = { ...state, chats: { ...state.chats, [key]: nextEntry } };
  chatBackgroundsStore.set(next);
  await persistState(next);
}

export async function setImageBackground({
  account = 0,
  chatId = null,
  origBase64,
  blurBase64 = null,
  existingOrigPath = null,
  blur = 0,
  dim = 0.2,
  parallax = false,
  offsetX = 0,
  offsetY = 0,
  sourceMsgId = null,
  adaptiveColors = false,
  adaptiveBubbles = null,
}) {
  const isGlobal = chatId === null || chatId === undefined || chatId === "global";
  const chatKey = isGlobal ? "global" : String(chatId);

  let origPath = existingOrigPath;
  if (!origPath && origBase64) {
    origPath = await invoke("chat_wallpaper_save_image", {
      account: Number(account) || 0,
      chatKey,
      kind: "orig",
      base64Data: origBase64,
    });
  }

  let blurPath = null;
  if (blur > 0 && blurBase64) {
    blurPath = await invoke("chat_wallpaper_save_image", {
      account: Number(account) || 0,
      chatKey,
      kind: "blur",
      base64Data: blurBase64,
    });
  }

  const state = get(chatBackgroundsStore);
  const prevEntry = isGlobal ? state.global : state.chats[chatKey];
  const nextEntry = {
    kind: "image",
    origPath,
    blurPath,
    blur: Number(blur) || 0,
    dim: Number(dim) || 0,
    parallax: Boolean(parallax),
    offsetX: Number(offsetX) || 0,
    offsetY: Number(offsetY) || 0,
    sourceMsgId: sourceMsgId ? String(sourceMsgId) : null,
    adaptiveColors: Boolean(adaptiveColors),
    adaptiveBubbles: adaptiveColors && adaptiveBubbles ? adaptiveBubbles : null,
    updatedAt: Date.now(),
  };

  await deleteOldFiles(prevEntry, nextEntry);

  const next = isGlobal
    ? { ...state, global: nextEntry }
    : { ...state, chats: { ...state.chats, [chatKey]: nextEntry } };

  chatBackgroundsStore.set(next);
  await persistState(next);
  return nextEntry;
}

export async function clearChatBg(chatId) {
  const key = String(chatId);
  const state = get(chatBackgroundsStore);
  const prevEntry = state.chats[key];
  await deleteOldFiles(prevEntry, null);
  const chats = { ...state.chats };
  delete chats[key];
  const next = { ...state, chats };
  chatBackgroundsStore.set(next);
  await persistState(next);
}

export async function setAutoApplyFromPeers(enabled) {
  const state = get(chatBackgroundsStore);
  const next = { ...state, autoApplyFromPeers: Boolean(enabled) };
  chatBackgroundsStore.set(next);
  await persistState(next);
}

export async function markBgMsgHandled(chatId, msgId, rejected = false) {
  const key = String(chatId);
  const state = get(chatBackgroundsStore);
  const prev = state.handledMsgs[key] || {};
  const nextHandled = {
    ...prev,
    lastMsgId: String(msgId),
    ...(rejected ? { rejectedMsgId: String(msgId) } : {}),
  };
  const next = {
    ...state,
    handledMsgs: { ...state.handledMsgs, [key]: nextHandled },
  };
  chatBackgroundsStore.set(next);
  await persistState(next);
}

export function resolveChatBackground(state, chatId) {
  if (chatId !== null && chatId !== undefined) {
    const perChat = state?.chats?.[String(chatId)];
    if (perChat) return perChat;
  }
  return state?.global || DEFAULT_STATE.global;
}
