import { openUrl } from "@tauri-apps/plugin-opener";
import { openSheet, openDropout } from "$lib/services/layerManager";
import { handleDeepLinkUrl } from "$lib/utils/deepLink";
import { extractMaxUrlInfo } from "$lib/utils/maxLink";
import { showSnackbar } from "$lib/utils/alert";
import WarningLinkSheet from "$components/ChatWindow/WarningLinkSheet.svelte";
import LinkDropout from "$components/ChatWindow/LinkDropout.svelte";

function normalizeLinkUrl(raw) {
  if (!raw) return "";
  if (typeof raw === "string") return raw.trim();
  if (typeof raw === "object" && raw.href) return String(raw.href).trim();
  return String(raw).trim();
}

export async function openExternalUrl(rawUrl) {
  const url = normalizeLinkUrl(rawUrl);
  if (!url) return false;
  try {
    await openUrl(url);
    return true;
  } catch {
    if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
      return true;
    }
    return false;
  }
}

export function getElementCheckResult(elements, targetUrl) {
  if (!Array.isArray(elements) || !targetUrl) return 0;
  for (const el of elements) {
    if (!el || typeof el !== "object") continue;
    const type = String(el.type || "").toUpperCase();
    if (type !== "LINK") continue;
    const elUrl = el.attributes?.url || el.url;
    if (elUrl === targetUrl) {
      const raw = el.attributes?.checkResult ?? el.checkResult ?? 0;
      const num = Number(raw);
      return Number.isFinite(num) ? num : 0;
    }
  }
  return 0;
}

export async function openLinkWithPolicy(rawUrl, { checkResult = 0, skipWarning = false } = {}) {
  const url = normalizeLinkUrl(rawUrl);
  if (!url) return false;

  const lower = url.toLowerCase();
  if (lower.startsWith("mailto:") || lower.startsWith("tel:")) {
    return await openExternalUrl(url);
  }

  if (extractMaxUrlInfo(url)) {
    try {
      const handled = await handleDeepLinkUrl(url);
      if (handled) return true;
    } catch (err) {
      console.error(err);
    }
    showSnackbar("Информация недоступна", { icon: "/icons/close-circle.svg" });
    return true;
  }

  const mask = Number(checkResult) || 0;
  if ((mask & 2) !== 0) {
    return await openExternalUrl(url);
  }

  if ((mask & 1) !== 0) {
    await openSheet(WarningLinkSheet, { url, blocked: true });
    return true;
  }

  if (!skipWarning) {
    await openSheet(WarningLinkSheet, {
      url,
      blocked: false,
      onConfirm: (confirmedUrl) => {
        openExternalUrl(confirmedUrl || url);
      },
    });
    return true;
  }

  return await openExternalUrl(url);
}

export async function copyLinkWithFeedback(rawUrl) {
  const url = normalizeLinkUrl(rawUrl);
  if (!url) return false;
  try {
    await navigator.clipboard.writeText(url);
    showSnackbar("Вы скопировали ссылку", { icon: "/icons/copy.svg" });
    return true;
  } catch (err) {
    console.error(err);
    return false;
  }
}

export function openLinkContextMenu(rawUrl, { clientX = 0, clientY = 0, checkResult = 0 } = {}) {
  const url = normalizeLinkUrl(rawUrl);
  if (!url) return null;
  return openDropout(
    LinkDropout,
    { url, checkResult },
    {
      coords: { x: clientX, y: clientY },
      dimOpacity: 0.25,
    }
  );
}
