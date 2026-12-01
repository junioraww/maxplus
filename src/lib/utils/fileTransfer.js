import { invoke, Channel } from "@tauri-apps/api/core";
import { appCacheDir } from "@tauri-apps/api/path";
import { save } from "@tauri-apps/plugin-dialog";

/**
 * Save a string (JSON, CSV, logs, etc.) via native save dialog with browser Blob fallback.
 * @param {object} opts
 * @param {string} opts.defaultPath
 * @param {Array<{name: string, extensions: string[]}>} [opts.filters]
 * @param {string} opts.content
 * @param {string} [opts.mimeType]
 */
export async function saveTextFile({
  defaultPath,
  filters,
  content,
  mimeType = "text/plain;charset=utf-8",
}) {
  try {
    const path = await save({
      defaultPath,
      ...(filters ? { filters } : {}),
    });
    if (!path) return { saved: false, cancelled: true };

    await invoke("write_file_string", { path, content });
    return { saved: true, path };
  } catch (err) {
    // Fallback for browser/non-Tauri environments
    if (typeof document !== "undefined" && typeof Blob !== "undefined") {
      try {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = defaultPath || "export.txt";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        return { saved: true, path: defaultPath, fallback: true };
      } catch {
        // Re-throw original error if fallback also fails
      }
    }
    throw err;
  }
}

/**
 * Download a remote URL (or local media path) to a user-selected location with optional progress.
 * @param {object} opts
 * @param {string} opts.url
 * @param {string} opts.defaultName
 * @param {Array<{name: string, extensions: string[]}>} [opts.filters]
 * @param {(progress: { progress: number, total: number }) => void} [opts.onProgress]
 * @param {boolean} [opts.fallbackDirectDownload]
 */
export async function downloadRemoteFile({
  url,
  defaultName,
  filters,
  onProgress,
  fallbackDirectDownload = false,
}) {
  let path = null;
  try {
    path = await save({
      defaultPath: defaultName || "downloaded_file",
      ...(filters ? { filters } : {}),
    });
  } catch (err) {
    if (!fallbackDirectDownload) throw err;
  }

  if (!path) {
    if (!fallbackDirectDownload) {
      return { saved: false, cancelled: true };
    }
    // Only fall back to direct download if save() threw or is unavailable;
    // if user explicitly cancelled save(), respect cancellation when possible.
    return { saved: false, cancelled: true };
  }

  try {
    const payload = { url, path };
    if (typeof onProgress === "function") {
      const ch = new Channel();
      ch.onmessage = onProgress;
      payload.onProgress = ch;
    }
    await invoke("download_to_path", payload);
    return { saved: true, path };
  } catch (err) {
    if (fallbackDirectDownload) {
      await invoke("download", { url, name: defaultName || "downloaded_file" });
      return { saved: true, path: null, fallback: true };
    }
    throw err;
  }
}

/**
 * Download an E2E-encrypted file to appCacheDir first (safe for Android content:// URIs)
 * and decrypt it into the user-selected destination path.
 */
export async function downloadAndDecryptFile({
  url,
  defaultName,
  accountId,
  chatId,
  fileId,
  password = null,
  onProgress,
}) {
  const path = await save({
    defaultPath: defaultName || "downloaded_file",
  });
  if (!path) return { saved: false, cancelled: true };

  const cacheRoot = await appCacheDir();
  const sep = cacheRoot.endsWith("/") || cacheRoot.endsWith("\\") ? "" : "/";
  const tempEncPath = `${cacheRoot}${sep}enc_${fileId || Date.now()}_${Math.random().toString(36).slice(2, 8)}.enc`;

  const payload = { url, path: tempEncPath };
  if (typeof onProgress === "function") {
    const ch = new Channel();
    ch.onmessage = onProgress;
    payload.onProgress = ch;
  }

  await invoke("download_to_path", payload);

  await invoke("decrypt_media_file", {
    account: Number(accountId || 0),
    chatId: Number(chatId || 0),
    filePath: tempEncPath,
    outPath: path,
    targetPath: path,
    password: password || null,
  });

  return { saved: true, path };
}
