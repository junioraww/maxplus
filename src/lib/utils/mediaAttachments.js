import { get } from "svelte/store";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { getProxiedMediaUrl } from "$lib/utils/images";
import { getCurrentAccount } from "$lib/stores/accounts";
import { encryptMediaAttachment, resolveChatCryptoConfig } from "$lib/crypto/messages";
import { openScreen } from "$lib/services/layerManager";
import ChatMediaEditorScreen from "$components/ChatWindow/input/ChatMediaEditorScreen.svelte";

const VIDEO_EXT_RE = /\.(mp4|avi|mov|mkv|webm|3gp|ts|m4v)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif|svg)$/i;
const AUDIO_EXT_RE = /\.(mp3|ogg|wav|m4a|aac|flac|opus|wma)$/i;

export function getLocalMediaUrl(path) {
  if (!path) return "";
  try {
    const proxied = getProxiedMediaUrl(path);
    if (proxied) return proxied;
  } catch {}
  if (typeof convertFileSrc === "function") {
    return convertFileSrc(path);
  }
  if (
    typeof window !== "undefined" &&
    typeof window.__TAURI_INTERNALS__?.convertFileSrc === "function"
  ) {
    return window.__TAURI_INTERNALS__.convertFileSrc(path);
  }
  return path;
}

export function formatMediaBytes(bytes) {
  if (!bytes || bytes <= 0) return "";
  const k = 1024;
  const sizes = ["Б", "КБ", "МБ", "ГБ"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i] || ""}`;
}

export function resolveAttachType(item, sendAsFiles = false) {
  if (sendAsFiles) return "FILE";
  const mime = item?.mime_type || item?.mime || "";
  const nameOrPath = item?.name || item?.path || "";
  if (item?.is_video || mime.startsWith("video/") || mime === "image/gif" || VIDEO_EXT_RE.test(nameOrPath)) {
    return "VIDEO";
  }
  if (item?.is_image || mime.startsWith("image/") || IMAGE_EXT_RE.test(nameOrPath)) {
    return "PHOTO";
  }
  if (mime.startsWith("audio/") || AUDIO_EXT_RE.test(nameOrPath)) {
    return "AUDIO";
  }
  if (item?.type === "PHOTO" || item?.type === "VIDEO" || item?.type === "AUDIO" || item?.type === "FILE") {
    return item.type;
  }
  return "FILE";
}

export function mapMediaItemsToAttaches(items, sendAsFiles = false) {
  return (items || [])
    .filter((it) => it?.path)
    .map((it) => {
      const mime = it.mime_type || it.mime || (it.is_video ? "video/mp4" : "application/octet-stream");
      const attachType = resolveAttachType(it, sendAsFiles);
      return {
        type: attachType,
        path: it.path,
        name: it.name,
        size: Number(it.size || 0),
        mime,
        is_video: attachType === "VIDEO" || Boolean(it.is_video),
        ...(it.thumb_path ? { thumb_path: it.thumb_path } : {}),
        ...(it.editMeta ? { editMeta: it.editMeta } : {}),
      };
    });
}

/**
 * @param {{
 *   items: any[];
 *   initialIndex?: number;
 *   selectedItems?: any[];
 *   sendAsFiles?: boolean;
 *   onToggleSendAsFiles?: ((nextVal: boolean) => void) | null;
 *   onSelectionChange?: ((nextSel: any[]) => void) | null;
 *   onItemEdited?: ((origPath: string, editedItem: any) => void) | null;
 *   onConfirm?: ((payload: any) => void) | null;
 * }} opts
 */
export function openMediaEditor({
  items,
  initialIndex = 0,
  selectedItems = [],
  sendAsFiles = false,
  onToggleSendAsFiles = null,
  onSelectionChange = null,
  onItemEdited = null,
  onConfirm = null,
}) {
  return openScreen(ChatMediaEditorScreen, {
    items,
    initialIndex,
    selectedItems,
    sendAsFiles,
    getMediaUrl: getLocalMediaUrl,
    ...(onToggleSendAsFiles ? { onToggleSendAsFiles } : {}),
    ...(onSelectionChange ? { onSelectionChange } : {}),
    ...(onItemEdited ? { onItemEdited } : {}),
    onSend: ({
      items: toSend,
      caption,
      sendAsFiles: asFiles,
      sendImmediately,
      setAsBackground,
      bgMeta,
    }) => {
      const source = toSend?.length ? toSend : items;
      const mapped = mapMediaItemsToAttaches(source, Boolean(asFiles));
      const payload = {
        items: mapped,
        ...(caption ? { caption } : {}),
        sendImmediately: Boolean(sendImmediately),
        sendAsFiles: Boolean(asFiles),
        ...(setAsBackground ? { setAsBackground: true, bgMeta } : {}),
      };
      onConfirm?.(payload);
    },
  }, { canSwipe: false });
}

async function probeLocalImageDimensions(path) {
  if (!path || typeof Image === "undefined") return null;
  const url = getLocalMediaUrl(path);
  if (!url) return null;
  return await new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve(null), 1500);
    img.onload = () => {
      clearTimeout(timer);
      const w = Number(img.naturalWidth) || 0;
      const h = Number(img.naturalHeight) || 0;
      resolve(w > 0 && h > 0 ? { width: w, height: h } : null);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

export async function bakeVideoAttachmentEdits(attach, onProgress = null) {
  const meta = attach?.editMeta;
  if (!meta || !attach?.path || typeof document === "undefined") return attach;

  let overlayPngBase64 = null;
  let doodleImage = null;
  if (meta.doodleDataUrl) {
    doodleImage = await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = meta.doodleDataUrl;
    });
  }

  const vw = meta.videoWidth || 720;
  const vh = meta.videoHeight || 1280;
  const cr = meta.cropRect || { x: 0, y: 0, w: 1, h: 1 };
  const cx = Math.round(cr.x * vw);
  const cy = Math.round(cr.y * vh);
  const cw = Math.max(2, Math.round(cr.w * vw));
  const ch = Math.max(2, Math.round(cr.h * vh));

  let targetWidth = Math.min(1280, cw);
  let targetHeight = Math.round(targetWidth * (ch / cw));
  if (targetHeight > 1280) {
    targetHeight = 1280;
    targetWidth = Math.round(targetHeight * (cw / ch));
  }
  targetWidth = Math.max(2, Math.round(targetWidth / 2) * 2);
  targetHeight = Math.max(2, Math.round(targetHeight / 2) * 2);

  const hasDoodleOverlay =
    (Array.isArray(meta.doodleStrokes) && meta.doodleStrokes.length > 0) ||
    Boolean(doodleImage);
  const hasLayers = Array.isArray(meta.layers) && meta.layers.length > 0;

  if (hasDoodleOverlay || hasLayers) {
    try {
      const { renderStoryLayersToCanvas } = await import("$lib/utils/storyCompositor");
      const oc = document.createElement("canvas");
      oc.width = targetWidth;
      oc.height = targetHeight;
      const octx = oc.getContext("2d");
      if (octx) {
        await renderStoryLayersToCanvas(
          octx,
          meta.layers || [],
          targetWidth,
          targetHeight,
          meta.previewWidth || 360,
          null,
          null,
          doodleImage,
          meta.doodleStrokes || null,
        );
        overlayPngBase64 = oc.toDataURL("image/png");
      }
    } catch {}
  }

  let unlistenProgress = null;
  const jobId = `bake_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    const { listen } = await import("@tauri-apps/api/event");
    unlistenProgress = await listen("video-bake-progress", (ev) => {
      if (ev?.payload?.jobId === jobId && typeof onProgress === "function") {
        onProgress({
          phase: "processing",
          progress: Math.min(99, Math.round((Number(ev.payload.ratio) || 0) * 100)),
        });
      }
    });
  } catch {}

  try {
    let audioPath = null;
    if (meta.audioBlob instanceof Blob) {
      try {
        const ab = await meta.audioBlob.arrayBuffer();
        const ext = meta.audioName?.split(".").pop() || "mp3";
        audioPath = await invoke("save_temp_media", {
          bytes: Array.from(new Uint8Array(ab)),
          extension: ext,
          isVideo: false,
        });
      } catch {}
    } else if (typeof meta.audioPath === "string" && meta.audioPath) {
      audioPath = meta.audioPath;
    }

    const hasCrop = cr.w < 0.999 || cr.h < 0.999 || cr.x > 0.001 || cr.y > 0.001;
    const hasKnownDims = Boolean(meta.videoWidth > 0 && meta.videoHeight > 0);
    const bakedPath = await invoke("bake_video_edits", {
      params: {
        sourcePath: attach.path,
        overlayPngBase64,
        audioPath,
        isStillImage: false,
        cropX: hasCrop ? cx : null,
        cropY: hasCrop ? cy : null,
        cropWidth: hasCrop ? cw : null,
        cropHeight: hasCrop ? ch : null,
        targetWidth: hasCrop || hasKnownDims ? targetWidth : null,
        targetHeight: hasCrop || hasKnownDims ? targetHeight : null,
        startSec: meta.trimStart || 0,
        endSec: meta.trimEnd > 0 ? meta.trimEnd : (meta.videoDuration > 0 ? meta.videoDuration : null),
        filterId: meta.filterId || "none",
        muted: Boolean(meta.muted),
        jobId,
      },
    });
    if (bakedPath && typeof bakedPath === "string") {
      attach.path = bakedPath;
      attach.localPath = bakedPath;
      attach.mime = "video/mp4";
      attach.type = "VIDEO";
      attach._type = "VIDEO";
      delete attach.editMeta;
      return attach;
    }
  } catch (ffmpegErr) {
    console.warn("[bakeVideoAttachmentEdits] Native ffmpeg bake unavailable/failed, using WebView encoder:", ffmpegErr);
  } finally {
    if (typeof unlistenProgress === "function") unlistenProgress();
  }

  const videoUrl = getLocalMediaUrl(attach.path);
  if (!videoUrl) return attach;

  const vid = document.createElement("video");
  vid.crossOrigin = "anonymous";
  vid.muted = true;
  vid.playsInline = true;
  vid.preload = "auto";
  vid.style.cssText =
    "position:fixed;left:0;top:0;width:32px;height:32px;opacity:0.005;pointer-events:none;z-index:-1;";
  document.body.appendChild(vid);

  try {
    vid.src = videoUrl;
    await new Promise((resolve) => {
      if (vid.readyState >= 2) {
        resolve();
        return;
      }
      vid.onloadeddata = () => resolve();
      vid.oncanplay = () => resolve();
      vid.onerror = () => resolve();
      setTimeout(resolve, 4000);
    });

    const realVw = vid.videoWidth || vw;
    const realVh = vid.videoHeight || vh;
    const realCx = Math.round(cr.x * realVw);
    const realCy = Math.round(cr.y * realVh);
    const realCw = Math.max(2, Math.round(cr.w * realVw));
    const realCh = Math.max(2, Math.round(cr.h * realVh));

    let outW = Math.min(1280, realCw);
    let outH = Math.round(outW * (realCh / realCw));
    if (outH > 1280) {
      outH = 1280;
      outW = Math.round(outH * (realCw / realCh));
    }
    outW = Math.max(2, Math.round(outW / 2) * 2);
    outH = Math.max(2, Math.round(outH / 2) * 2);

    const { cropVideoToMp4 } = await import("$lib/utils/videoEncoder");
    const cutBytes = await cropVideoToMp4(vid, {
      startSec: meta.trimStart || 0,
      endSec: meta.trimEnd > 0 ? meta.trimEnd : (vid.duration || meta.videoDuration || 5),
      cropX: realCx,
      cropY: realCy,
      cropWidth: realCw,
      cropHeight: realCh,
      targetWidth: outW,
      targetHeight: outH,
      layers: meta.layers || [],
      doodleImage,
      doodleStrokes: meta.doodleStrokes || null,
      cropRect: null,
      previewWidth: meta.previewWidth || 360,
      filterCss: meta.filterCss || "none",
      muted: Boolean(meta.muted),
      audioFile: meta.audioBlob instanceof Blob ? meta.audioBlob : null,
      onProgress: (ratio) => {
        if (typeof onProgress === "function") {
          onProgress({ phase: "processing", progress: Math.round((ratio || 0) * 100) });
        }
      },
    });

    const wasFile = attach.type === "FILE" || attach._type === "FILE";
    const outExt = cutBytes.outputExt || "mp4";
    const outMime = cutBytes.outputMime || "video/mp4";
    const tempPath = await invoke("save_temp_media", {
      bytes: Array.from(cutBytes),
      extension: outExt,
      isVideo: true,
    });

    attach.path = tempPath;
    attach.localPath = tempPath;
    attach.mime = outMime;
    if (wasFile) {
      attach.type = "FILE";
      attach._type = "FILE";
      if (attach.name) {
        attach.name = attach.name.replace(/\.[^.]+$/, `.${outExt}`);
      }
    } else {
      attach.type = "VIDEO";
      attach._type = "VIDEO";
    }
    delete attach.editMeta;
    return attach;
  } finally {
    try {
      vid.pause();
      vid.removeAttribute("src");
      vid.load();
      vid.remove();
    } catch {}
  }
}

export async function bakePhotoAttachmentEdits(attach, onProgress = null) {
  const meta = attach?.editMeta;
  if (!meta || !attach?.path || typeof document === "undefined") return attach;

  const wasFile = attach.type === "FILE" || attach._type === "FILE";

  if (typeof onProgress === "function") {
    onProgress({ phase: "processing", progress: 20 });
  }

  const srcUrl = getLocalMediaUrl(attach.path);
  const baseImg = await new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load photo for baking"));
    img.src = srcUrl;
  });

  const natW = baseImg.naturalWidth || attach.width || 1080;
  const natH = baseImg.naturalHeight || attach.height || 1080;
  const cr = meta.cropRect || { x: 0, y: 0, w: 1, h: 1 };
  const sx = Math.round(cr.x * natW);
  const sy = Math.round(cr.y * natH);
  const sw = Math.max(2, Math.round(cr.w * natW));
  const sh = Math.max(2, Math.round(cr.h * natH));

  let targetWidth = Math.min(2048, sw);
  let targetHeight = Math.round(targetWidth * (sh / sw));
  if (targetHeight > 2048) {
    targetHeight = 2048;
    targetWidth = Math.round(targetHeight * (sw / sh));
  }
  targetWidth = Math.max(2, targetWidth);
  targetHeight = Math.max(2, targetHeight);

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return attach;

  const keepPng =
    wasFile &&
    (attach.mime === "image/png" ||
      attach.mime === "image/webp" ||
      /\.(png|webp)$/i.test(attach.path || attach.name || ""));
  const outMime = keepPng ? "image/png" : "image/jpeg";
  const outExt = keepPng ? "png" : "jpg";

  if (!keepPng) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetWidth, targetHeight);
  }
  if (meta.filterCss && meta.filterCss !== "none") {
    ctx.filter = meta.filterCss;
  }
  ctx.drawImage(baseImg, sx, sy, sw, sh, 0, 0, targetWidth, targetHeight);
  ctx.filter = "none";

  let doodleImage = null;
  if (meta.doodleDataUrl) {
    doodleImage = await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = meta.doodleDataUrl;
    });
  }

  const hasDoodle =
    (Array.isArray(meta.doodleStrokes) && meta.doodleStrokes.length > 0) ||
    Boolean(doodleImage);
  const hasLayers = Array.isArray(meta.layers) && meta.layers.length > 0;

  if (hasDoodle || hasLayers) {
    const { renderStoryLayersToCanvas } = await import("$lib/utils/storyCompositor");
    await renderStoryLayersToCanvas(
      ctx,
      meta.layers || [],
      targetWidth,
      targetHeight,
      meta.previewWidth || 360,
      null,
      null,
      doodleImage,
      meta.doodleStrokes || null,
    );
  }

  if (typeof onProgress === "function") {
    onProgress({ phase: "processing", progress: 75 });
  }

  const blob = await new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b), outMime, keepPng ? undefined : 0.92),
  );
  if (!blob) return attach;

  const buffer = await blob.arrayBuffer();
  const bytes = Array.from(new Uint8Array(buffer));
  const tempPath = await invoke("save_temp_media", {
    bytes,
    extension: outExt,
    isVideo: false,
  });

  attach.path = tempPath;
  attach.localPath = tempPath;
  attach.width = targetWidth;
  attach.height = targetHeight;
  attach.mime = outMime;
  if (wasFile) {
    attach.type = "FILE";
    attach._type = "FILE";
    if (attach.name) {
      attach.name = attach.name.replace(/\.[^.]+$/, `.${outExt}`);
    }
  } else {
    attach.type = "PHOTO";
    attach._type = "PHOTO";
  }
  delete attach.editMeta;
  return attach;
}

function mergeResolvedFileName(originalName, resolvedName) {
  const orig = typeof originalName === "string" ? originalName.trim() : "";
  const resolved = typeof resolvedName === "string" ? resolvedName.trim() : "";
  if (!orig) return resolved || originalName;
  if (!resolved) return orig;

  const resolvedDot = resolved.lastIndexOf(".");
  if (resolvedDot <= 0 || resolvedDot === resolved.length - 1) {
    return orig;
  }
  const resolvedExt = resolved.slice(resolvedDot);
  const origDot = orig.lastIndexOf(".");
  if (origDot > 0 && origDot < orig.length - 1) {
    const origExt = orig.slice(origDot);
    if (origExt.toLowerCase() === resolvedExt.toLowerCase()) {
      return orig;
    }
    return `${orig.slice(0, origDot)}${resolvedExt}`;
  }
  return `${orig}${resolvedExt}`;
}

const inflightMediaResolves = new Map();

export async function resolveMediaFileDeduped({ id = null, path, preserveOriginal = false }) {
  const key = String(path || "");
  const prev = inflightMediaResolves.get(key);
  const run = async () => {
    if (prev) {
      try {
        await prev;
      } catch {}
    }
    return invoke("resolve_media_file", {
      id: id || null,
      path,
      preserveOriginal: Boolean(preserveOriginal),
    });
  };
  const promise = run();
  inflightMediaResolves.set(key, promise);
  try {
    return await promise;
  } finally {
    if (inflightMediaResolves.get(key) === promise) {
      inflightMediaResolves.delete(key);
    }
  }
}

export async function resolveMediaAttachmentPath(attach) {
  if (!attach?.path || !String(attach.path).startsWith("phasset://")) {
    return attach;
  }
  const preserveOriginal = attach.type === "FILE" || attach._type === "FILE";
  const resolved = await resolveMediaFileDeduped({
    id: attach.id || null,
    path: attach.path,
    preserveOriginal,
  });
  if (!resolved?.path || String(resolved.path).startsWith("phasset://")) {
    throw new Error("Не удалось получить доступ к выбранному файлу из галереи");
  }
  attach.path = resolved.path;
  attach.localPath = resolved.path;
  attach.name = mergeResolvedFileName(attach.name, resolved.name);
  if (resolved.mime_type) attach.mime = resolved.mime_type;
  if (resolved.size) attach.size = resolved.size;
  return attach;
}

export async function prepareAndUploadAttachForChat({
  chatId,
  chatSettings,
  api,
  attach,
  onProgress = null,
}) {
  await resolveMediaAttachmentPath(attach);
  if (attach?.editMeta) {
    if (attach.type === "VIDEO" || attach._type === "VIDEO" || attach.is_video) {
      await bakeVideoAttachmentEdits(attach, onProgress);
    } else {
      await bakePhotoAttachmentEdits(attach, onProgress);
    }
  }
  if (typeof onProgress === "function") {
    onProgress({ phase: "uploading", progress: 60 });
  }
  if (attach?.type === "PHOTO" && (!attach.width || !attach.height) && attach.path) {
    const dims = await probeLocalImageDimensions(attach.path);
    if (dims) {
      attach.width = dims.width;
      attach.height = dims.height;
    }
  }
  const settings = chatSettings ? (get(chatSettings) || {}) : {};
  const cfg = resolveChatCryptoConfig(settings);
  const { password, isE2eActive, cipherId, isActive } = cfg;

  if (isActive && !isE2eActive && cipherId && cipherId !== "v1") {
    throw new Error("Выбранный алгоритм шифрования не поддерживает шифрование вложений");
  }

  if (isE2eActive || (isActive && (!cipherId || cipherId === "v1"))) {
    const account = await getCurrentAccount();
    const { uploadAttach, mediaDescriptor } = await encryptMediaAttachment({
      account: Number(account?.id || 0),
      chatId: Number(chatId),
      attach,
      password,
    });
    const result = await api.uploadAttachment(uploadAttach);
    if (result) {
      result.localPath = attach.path || attach.localPath;
      if (result.fileId) {
        invoke("register_media_cache", {
          account: Number(account?.id || 0),
          chatId: Number(chatId),
          fileId: Number(result.fileId),
          localPath: result.localPath,
        }).catch(() => {});
      }
    }
    return { uploaded: result, mediaDescriptor };
  }

  const result = await api.uploadAttachment(attach);
  return { uploaded: result, mediaDescriptor: null };
}
