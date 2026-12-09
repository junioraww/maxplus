import { invoke } from "@tauri-apps/api/core";

const VIDEO_EXT_RE = /\.(mp4|avi|mov|mkv|webm|3gp|ts|m4v)$/i;

/** @param {any} uri */
export function safeDecodeLocalUri(uri) {
  if (!uri || typeof uri !== "string") return "";
  if (uri.startsWith("content://")) return uri;
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

/** @param {any} item @param {string} [fallbackType] */
export function normalizePickedItem(item, fallbackType = "FILE") {
  if (!item?.uri) return null;
  const path = safeDecodeLocalUri(item.uri);
  const name = item.name || path.split("/").pop() || "file";
  const mime = item.mime_type || "application/octet-stream";
  const isVideo =
    fallbackType === "VIDEO" ||
    mime.startsWith("video/") ||
    mime === "image/gif" ||
    VIDEO_EXT_RE.test(name || path);

  return {
    uri: item.uri,
    path,
    name,
    mime_type: mime,
    mime,
    is_video: isVideo,
    size: Number(item.size || 0),
  };
}

/** @param {Record<string, any>} [options] */
export async function pickFile(options = {}) {
  try {
    const res = await invoke("pick", options);
    if (!res) return null;
    if (res === "CANCEL") return null;

    const rawItems = Array.isArray(res.items) && res.items.length > 0
      ? res.items
      : res.uri
        ? [res]
        : [];
    if (rawItems.length === 0) return null;

    const items = rawItems
      .map((/** @type {any} */ item) => normalizePickedItem(item, options?.type))
      .filter(Boolean);
    if (items.length === 0) return null;

    const first = items[0];
    return {
      ...first,
      items,
    };
  } catch (/** @type {any} */ e) {
    if (e === "CANCEL" || e?.message === "CANCEL") return null;
    throw e;
  }
}

/** @param {Record<string, any>} [options] */
export async function pickMedia(options = {}) {
  const picked = await pickFile({
    type: options.type || "MEDIA",
    multiple: options.multiple ?? true,
    ...options,
  });
  return picked?.items || [];
}

export async function pickFileBytes(options = {}) {
  const picked = await pickFile(options);
  if (!picked) return null;

  const raw = await invoke("read_file", { path: picked.uri });
  const bytes = new Uint8Array(raw);
  return {
    ...picked,
    bytes,
    arrayBuffer: bytes.buffer,
  };
}

export async function pickFileText(options = {}) {
  const picked = await pickFile(options);
  if (!picked) return null;

  const raw = await invoke("read_file", { path: picked.uri });
  const text = new TextDecoder().decode(new Uint8Array(raw));
  return {
    ...picked,
    text,
  };
}
