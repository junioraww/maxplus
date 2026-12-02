import { writable, get } from "svelte/store";
import { browser } from "$app/environment";
import { invoke } from "@tauri-apps/api/core";

const UI_STATE_STORE = "ui_state";

export const keyboardOpen = writable(false);
export const keyboardHeight = writable(290);

let initialized = false;

async function persistKeyboardHeight(height) {
  if (!browser) return;
  try {
    const cur = (await invoke("common_store_load", { store: UI_STATE_STORE }).catch(() => null)) || {};
    await invoke("common_store_save", {
      store: UI_STATE_STORE,
      data: { ...(typeof cur === "object" && cur ? cur : {}), keyboardHeight: height },
    });
  } catch {}
}

export function initKeyboardTracker() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  const initH = get(keyboardHeight);
  document.documentElement.style.setProperty("--keyboard-height", `${initH}px`);

  if (browser) {
    invoke("common_store_load", { store: UI_STATE_STORE })
      .then((res) => {
        const parsed = res?.keyboardHeight ? parseInt(res.keyboardHeight, 10) : 0;
        if (parsed >= 100 && parsed <= 600) {
          keyboardHeight.set(parsed);
          document.documentElement.style.setProperty("--keyboard-height", `${parsed}px`);
        }
      })
      .catch(() => {});
  }

  window.addEventListener("native-keyboard", (e) => {
    const { isOpen, height } = e.detail || {};
    keyboardOpen.set(!!isOpen);
    if (typeof height === "number" && height > 0) {
      keyboardHeight.set(height);
      persistKeyboardHeight(height);
      document.documentElement.style.setProperty("--keyboard-height", `${height}px`);
      if (isOpen) {
        document.documentElement.style.setProperty("--keyboard-inset", `${height}px`);
      } else {
        document.documentElement.style.setProperty("--keyboard-inset", "0px");
      }
    } else if (!isOpen) {
      document.documentElement.style.setProperty("--keyboard-inset", "0px");
    }
  });

  const isIOS = typeof navigator !== "undefined" && (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );

  if (isIOS && window.visualViewport) {
    const onVvResize = () => {
      const diff = Math.max(0, window.innerHeight - window.visualViewport.height);
      const isOpen = diff > 100;
      keyboardOpen.set(isOpen);
      if (isOpen) {
        const h = Math.round(diff);
        keyboardHeight.set(h);
        persistKeyboardHeight(h);
        document.documentElement.style.setProperty("--keyboard-height", `${h}px`);
        document.documentElement.style.setProperty("--keyboard-inset", `${h}px`);
      } else {
        document.documentElement.style.setProperty("--keyboard-inset", "0px");
      }
    };
    window.visualViewport.addEventListener("resize", onVvResize);
  }
}
