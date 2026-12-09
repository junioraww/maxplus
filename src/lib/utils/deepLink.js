import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { get } from "svelte/store";
import { goto } from "$app/navigation";
import { processMaxLink } from "$lib/utils/maxLink";
import { openChat } from "$lib/stores/session";
import API, { currentUser } from "$lib/stores/api";
import { openMiniApp } from "$lib/stores/webapp";
import { createLaunchQueue } from "$lib/utils/launchQueue";

function normalizeUrl(raw) {
  if (!raw) return null;
  if (typeof raw === "string") return raw;
  if (typeof raw === "object" && raw.href) return raw.href;
  return String(raw);
}

const linkQueue = createLaunchQueue({
  getDedupeKey: (url) => url,
  onDispatch: async (url) => {
    return await processMaxLink(url, {
      currentUserId: get(currentUser),
      api: get(API),
      onOpenChat: async (chatId) => {
        await openChat(chatId);
        if (typeof window !== "undefined" && window.location.pathname !== "/") {
          goto("/");
        }
      },
      onLaunchApp: (appData) => {
        openMiniApp(appData);
        if (typeof window !== "undefined" && window.location.pathname !== "/") {
          goto("/");
        }
      },
    });
  },
});

export async function handleDeepLinkUrl(rawUrl) {
  const url = normalizeUrl(rawUrl);
  if (!url) return false;
  return await linkQueue.enqueue(url);
}

export async function initDeepLink() {
  let unlisten = null;

  try {
    unlisten = await listen("deep-link://new-url", (event) => {
      const payload = event.payload;
      if (Array.isArray(payload)) {
        for (const item of payload) {
          if (item) handleDeepLinkUrl(item);
        }
      } else if (payload) {
        handleDeepLinkUrl(payload);
      }
    });
  } catch (e) {
    console.error(e);
  }

  try {
    const initial = await invoke("plugin:deep-link|get_current");
    if (Array.isArray(initial)) {
      for (const item of initial) {
        if (item) handleDeepLinkUrl(item);
      }
    } else if (initial) {
      handleDeepLinkUrl(initial);
    }
  } catch (e) {
    console.error(e);
  }

  return () => {
    if (unlisten) unlisten();
    linkQueue.destroy();
  };
}
