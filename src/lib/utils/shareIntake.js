import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { goto } from "$app/navigation";
import { createLaunchQueue } from "$lib/utils/launchQueue";
import { openScreen } from "$lib/services/layerManager";
import ShareTargetScreen from "$components/main/ShareTargetScreen.svelte";

function hasShareContent(payload) {
  return Boolean(
    (Array.isArray(payload?.items) && payload.items.length > 0) ||
    (payload?.text && payload.text.trim())
  );
}

let lastFingerprint = "";
let lastFingerprintAt = 0;

function payloadFingerprint(payload) {
  const paths = (payload?.items || []).map((i) => i?.path || "").join("|");
  return `${payload?.source || ""}:${paths}:${payload?.text || ""}`;
}

const shareQueue = createLaunchQueue({
  getDedupeKey: payloadFingerprint,
  onDispatch: async (payload) => {
    if (!hasShareContent(payload)) return;
    if (typeof window !== "undefined" && window.location.pathname !== "/") {
      await goto("/");
    }
    openScreen(ShareTargetScreen, { payload });
  },
});

async function acceptSharePayload(payload) {
  if (!hasShareContent(payload)) return;
  const fp = payloadFingerprint(payload);
  const now = Date.now();
  if (fp === lastFingerprint && now - lastFingerprintAt < 1500) {
    return;
  }
  lastFingerprint = fp;
  lastFingerprintAt = now;
  await shareQueue.enqueue(payload);
}

async function consumePending() {
  try {
    const pending = await invoke("consume_pending_share");
    if (pending) {
      await acceptSharePayload(pending);
    }
  } catch {}
}

export async function initShareIntake() {
  let unlistenShare = null;
  let unlistenResumed = null;

  try {
    unlistenShare = await listen("native-share-received", async () => {
      await consumePending();
    });
  } catch (e) {
    console.error("[shareIntake] Failed to listen native-share-received:", e);
  }

  try {
    unlistenResumed = await listen("app-resumed", () => {
      consumePending();
    });
  } catch {}

  const onVisibilityChange = () => {
    if (typeof document !== "undefined" && !document.hidden) {
      consumePending();
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  await consumePending();

  return () => {
    if (unlistenShare) unlistenShare();
    if (unlistenResumed) unlistenResumed();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    shareQueue.destroy();
  };
}
