import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { getCachedFile, setCachedFile } from "../stores/cache";
import { getCurrentAccount } from "../stores/accounts";
import { getVideoProxyBase, initProxyConfig, getProxyConfig } from './proxyConfig';

const MAX_CONCURRENT_DOWNLOADS = 16;
let activeDownloads = 0;
const downloadQueue = [];
const inflightRequests = new Map();
let cachedAccountId = 0;

if (typeof window !== "undefined") {
    getCurrentAccount().then((acc) => {
        if (acc?.id) cachedAccountId = Number(acc.id);
    }).catch(() => {});
}

function processQueue() {
    if (activeDownloads >= MAX_CONCURRENT_DOWNLOADS || downloadQueue.length === 0) {
        return;
    }
    const next = downloadQueue.shift();
    if (!next) return;
    activeDownloads++;
    next.task()
        .then(next.resolve, next.reject)
        .finally(() => {
            activeDownloads--;
            processQueue();
        });
}

function enqueueDownload(task) {
    return new Promise((resolve, reject) => {
        downloadQueue.push({ task, resolve, reject });
        processQueue();
    });
}

const localFilePathCache = new Map();
const proxiedUrlCache = new Map();
const previewBlobUrlCache = new Map();
const MAX_RESOLVED_CACHE = 1000;
const MAX_PREVIEW_BLOB_CACHE = 300;

export function previewDataToBlobUrl(previewData) {
    if (!previewData || typeof previewData !== "string") return null;
    if (previewData.startsWith("data:") || previewData.startsWith("blob:")) {
        return previewData;
    }
    if (previewBlobUrlCache.has(previewData)) {
        return previewBlobUrlCache.get(previewData);
    }
    if (typeof URL === "undefined" || typeof Blob === "undefined") return null;
    try {
        const bytes = Uint8Array.from(previewData, (c) => c.charCodeAt(0));
        if (bytes.length < 8) return null;
        const blob = new Blob([bytes], { type: "image/webp" });
        const url = URL.createObjectURL(blob);
        if (previewBlobUrlCache.size >= MAX_PREVIEW_BLOB_CACHE) {
            const firstKey = previewBlobUrlCache.keys().next().value;
            const firstUrl = previewBlobUrlCache.get(firstKey);
            previewBlobUrlCache.delete(firstKey);
            if (firstUrl) {
                try { URL.revokeObjectURL(firstUrl); } catch {}
            }
        }
        previewBlobUrlCache.set(previewData, url);
        return url;
    } catch {
        return null;
    }
}

function setCachedPath(src, path) {
    if (!src || !path) return;
    if (localFilePathCache.size >= MAX_RESOLVED_CACHE) {
        const first = localFilePathCache.keys().next().value;
        localFilePathCache.delete(first);
    }
    localFilePathCache.set(src, path);
}

function setCachedProxied(src, url) {
    if (!src || !url) return;
    if (proxiedUrlCache.size >= MAX_RESOLVED_CACHE) {
        const first = proxiedUrlCache.keys().next().value;
        proxiedUrlCache.delete(first);
    }
    proxiedUrlCache.set(src, url);
}

export function resetImageCaches(newAccountId = 0) {
    localFilePathCache.clear();
    proxiedUrlCache.clear();
    cachedAccountId = newAccountId ? Number(newAccountId) : 0;
}

export function clearSafeAvatarImageCache(targetUrl = null) {
    for (const key of localFilePathCache.keys()) {
        if (key.includes("/api/avatars/") || (targetUrl && key.includes(targetUrl))) {
            localFilePathCache.delete(key);
        }
    }
    for (const key of proxiedUrlCache.keys()) {
        if (key.includes("/api/avatars/") || (targetUrl && key.includes(targetUrl))) {
            proxiedUrlCache.delete(key);
        }
    }
}

export function deriveStableKeyFromUrl(src) {
    if (!src || typeof src !== "string") return null;
    if (src.includes("okcdn.ru")) {
        const lower = src.toLowerCase();
        const encodedIdx = lower.indexOf("videopreview%3fid%3d");
        const plainIdx = lower.indexOf("videopreview?id=");
        const pos = encodedIdx >= 0 ? encodedIdx : plainIdx;
        if (pos >= 0) {
            const offset = encodedIdx >= 0 ? "videopreview%3fid%3d".length : "videopreview?id=".length;
            const m = src.slice(pos + offset).match(/^(\d{5,})/);
            if (m) return `okcdn_prev_${m[1]}`;
        }
    }
    return null;
}

export function buildStableMediaKey(item, kind = "photo", entityId = null) {
    if (!item || typeof item !== "object") return null;
    if (kind === "avatar") {
        const pid = item.photoId || item.avatarPhotoId || null;
        return entityId && pid ? `avatar_${entityId}_${pid}` : null;
    }
    if (kind === "vthumb") {
        const vid = item.videoId || item.video_id || null;
        return vid ? `vthumb_${vid}` : null;
    }
    const pid = item.photoId || item.photo_id || null;
    if (pid) return `photo_${pid}`;
    const vid = item.videoId || item.video_id || null;
    if (vid) return `vthumb_${vid}`;
    return null;
}

export function invalidateCachedAsset(src, stableKey = null) {
    for (const map of [localFilePathCache, proxiedUrlCache]) {
        for (const k of Array.from(map.keys())) {
            if ((src && (k === src || k.endsWith(`:${src}`))) || (stableKey && (k === stableKey || k.endsWith(`:${stableKey}`)))) {
                map.delete(k);
            }
        }
    }
}

export async function getLocalFilePath(src, accountId = null, stableKey = null) {
    if (!src) return null;
    if (src.startsWith("data:") || src.startsWith("blob:") || src.startsWith("asset:") || src.startsWith("http://asset.localhost/")) {
        return null;
    }
    if (!src.startsWith("http://") && !src.startsWith("https://")) {
        return src;
    }

    const effectiveKey = stableKey || deriveStableKeyFromUrl(src);
    const cacheKey = accountId
        ? `${accountId}:${effectiveKey || src}`
        : (effectiveKey || src);
    const rawCacheKey = accountId ? `${accountId}:${src}` : src;

    if (localFilePathCache.has(cacheKey)) {
        return localFilePathCache.get(cacheKey);
    }
    if (effectiveKey && localFilePathCache.has(rawCacheKey)) {
        const p = localFilePathCache.get(rawCacheKey);
        setCachedPath(cacheKey, p);
        return p;
    }

    if (inflightRequests.has(cacheKey)) {
        return inflightRequests.get(cacheKey);
    }

    let accId = accountId ? Number(accountId) : cachedAccountId;
    if (!accId) {
        const account = await getCurrentAccount().catch(() => null);
        if (account?.id) {
            accId = Number(account.id);
            if (!accountId) cachedAccountId = accId;
        }
    }

    try {
        let directCached = null;
        if (effectiveKey) {
            directCached = await invoke("get_cached_file", { account: accId, src: effectiveKey }).catch(() => null);
        }
        if (!directCached) {
            directCached = await invoke("get_cached_file", { account: accId, src }).catch(() => null);
        }
        if (directCached) {
            setCachedPath(cacheKey, directCached);
            if (effectiveKey) setCachedPath(rawCacheKey, directCached);
            return directCached;
        }
    } catch {}

    const promise = enqueueDownload(async () => {
        try {
            let currentId = accountId ? Number(accountId) : cachedAccountId;
            if (!currentId) {
                const account = await getCurrentAccount().catch(() => null);
                if (account?.id) {
                    currentId = Number(account.id);
                    if (!accountId) cachedAccountId = currentId;
                }
            }
            const res = await invoke("cache_url", {
                account: currentId,
                src,
                ...(effectiveKey ? { key: effectiveKey } : {}),
            });
            if (res) {
                setCachedPath(cacheKey, res);
                if (effectiveKey) setCachedPath(rawCacheKey, res);
            }
            return res;
        } catch {
            return null;
        }
    }).finally(() => {
        inflightRequests.delete(cacheKey);
    });

    inflightRequests.set(cacheKey, promise);
    return promise;
}

export async function getAssetUrl(src, accountId = null, stableKey = null) {
    if (!src) return null;
    const effectiveKey = stableKey || deriveStableKeyFromUrl(src);
    const cacheKey = accountId
        ? `${accountId}:${effectiveKey || src}`
        : (effectiveKey || src);
    const rawCacheKey = accountId ? `${accountId}:${src}` : src;
    if (proxiedUrlCache.has(cacheKey)) {
        return proxiedUrlCache.get(cacheKey);
    }
    if (effectiveKey && proxiedUrlCache.has(rawCacheKey)) {
        const u = proxiedUrlCache.get(rawCacheKey);
        setCachedProxied(cacheKey, u);
        return u;
    }
    if (src.startsWith("data:") || src.startsWith("blob:") || isProxiedMediaUrl(src)) {
        return src;
    }
    await initProxyConfig();
    if (!src.startsWith("http://") && !src.startsWith("https://")) {
        const res = getProxiedMediaUrl(src);
        if (res) {
            const cfg = getProxyConfig();
            if (cfg.videoToken || !isProxiedMediaUrl(res)) {
                setCachedProxied(cacheKey, res);
                if (effectiveKey) setCachedProxied(rawCacheKey, res);
            }
        }
        return res;
    }
    const path = await getLocalFilePath(src, accountId, effectiveKey);
    if (path) {
        const res = getProxiedMediaUrl(path);
        if (res) {
            const cfg = getProxyConfig();
            if (cfg.videoToken || !isProxiedMediaUrl(res)) {
                setCachedProxied(cacheKey, res);
                if (effectiveKey) setCachedProxied(rawCacheKey, res);
            }
        }
        return res;
    }
    const fallback = getProxiedMediaUrl(src);
    if (fallback) {
        return fallback;
    }
    return null;
}

export function isProxiedMediaUrl(src) {
    if (!src || typeof src !== "string") return false;
    return (
        src.startsWith("http://127.0.0.1:") ||
        src.startsWith("http://localhost:")
    );
}

export function unwrapProxiedMediaUrl(src) {
    if (!src || typeof src !== "string") return src;
    if (!isProxiedMediaUrl(src)) return src;
    try {
        const u = new URL(src);
        const parts = u.pathname.split("/").filter(Boolean);
        if (parts.length > 0) {
            const last = parts[parts.length - 1];
            return decodeURIComponent(last);
        }
    } catch {}
    return src;
}

export function getProxiedVideoThumbUrl(src) {
    if (!src || typeof src !== "string") return null;
    if (src.startsWith("data:") || src.startsWith("blob:")) return src;
    const base = getVideoProxyBase();
    if (!base) return null;
    const clean = src.startsWith("file://") ? src.slice("file://".length) : src;
    return `${base}/thumb/${encodeURIComponent(clean)}`;
}

const videoFrameThumbCache = new Map();

export async function extractVideoFrameThumb(videoSrc) {
    if (!videoSrc || typeof document === "undefined") return null;
    if (videoFrameThumbCache.has(videoSrc)) {
        return videoFrameThumbCache.get(videoSrc);
    }

    const proxied =
        videoSrc.startsWith("data:") ||
        videoSrc.startsWith("blob:") ||
        isProxiedMediaUrl(videoSrc)
            ? videoSrc
            : getProxiedMediaUrl(videoSrc);
    if (!proxied) return null;

    return await new Promise((resolve) => {
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.preload = "auto";
        video.crossOrigin = "anonymous";
        video.style.cssText =
            "position:fixed;left:0;top:0;width:32px;height:32px;opacity:0.005;pointer-events:none;z-index:-1;";

        let done = false;
        let retried = false;
        const finish = (result) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try {
                video.pause();
                video.removeAttribute("src");
                video.load();
                video.remove();
            } catch {}
            if (result) {
                if (videoFrameThumbCache.size >= 150) {
                    const first = videoFrameThumbCache.keys().next().value;
                    videoFrameThumbCache.delete(first);
                }
                videoFrameThumbCache.set(videoSrc, result);
            }
            resolve(result);
        };

        const timer = setTimeout(() => finish(null), 4500);

        const isFrameMostlyBlack = (ctx, cw, ch) => {
            try {
                const sw = Math.min(cw, 24);
                const sh = Math.min(ch, 24);
                const data = ctx.getImageData(0, 0, sw, sh).data;
                for (let i = 0; i < data.length; i += 4) {
                    if (data[i] > 14 || data[i + 1] > 14 || data[i + 2] > 14) {
                        return false;
                    }
                }
                return true;
            } catch {
                return false;
            }
        };

        const capture = () => {
            try {
                const vw = video.videoWidth;
                const vh = video.videoHeight;
                if (!vw || !vh) {
                    finish(null);
                    return;
                }
                const maxSide = 320;
                const scale = Math.min(1, maxSide / Math.max(vw, vh));
                const cw = Math.max(1, Math.round(vw * scale));
                const ch = Math.max(1, Math.round(vh * scale));
                const canvas = document.createElement("canvas");
                canvas.width = cw;
                canvas.height = ch;
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                    finish(null);
                    return;
                }
                ctx.drawImage(video, 0, 0, cw, ch);
                const dur = Number.isFinite(video.duration) ? video.duration : 0;
                if (!retried && dur > 0.4 && isFrameMostlyBlack(ctx, cw, ch)) {
                    retried = true;
                    video.addEventListener("seeked", capture, { once: true });
                    try {
                        video.currentTime = Math.min(dur * 0.25, 1.5);
                        return;
                    } catch {}
                }
                finish(canvas.toDataURL("image/jpeg", 0.8));
            } catch {
                finish(null);
            }
        };

        video.addEventListener("seeked", capture, { once: true });
        video.addEventListener(
            "loadeddata",
            () => {
                try {
                    const dur = Number.isFinite(video.duration) ? video.duration : 0;
                    video.currentTime = dur > 0.1 ? 0.05 : 0;
                    if (video.currentTime === 0) {
                        requestAnimationFrame(capture);
                    }
                } catch {
                    capture();
                }
            },
            { once: true },
        );
        video.addEventListener("error", () => finish(null), { once: true });

        document.body.appendChild(video);
        video.src = proxied;
    });
}

export function getProxiedMediaUrl(src) {
    if (!src) return null;
    if (
        src.startsWith("data:") ||
        src.startsWith("blob:") ||
        isProxiedMediaUrl(src)
    ) {
        return src;
    }
    const base = getVideoProxyBase();
    if (src.startsWith("asset://")) {
        let rawPath = src.slice("asset://".length);
        if (rawPath.startsWith("localhost/")) {
            rawPath = rawPath.slice("localhost/".length);
        }
        let decoded = decodeURIComponent(rawPath);
        if (!decoded.startsWith("/") && !decoded.includes("://") && !/^[a-zA-Z]:/.test(decoded)) {
            decoded = "/" + decoded;
        }
        return `${base}/${encodeURIComponent(decoded)}`;
    }
    if (src.startsWith("http://asset.localhost/")) {
        const rawPath = src.slice("http://asset.localhost/".length);
        let decoded = decodeURIComponent(rawPath);
        if (!decoded.startsWith("/") && !decoded.includes("://") && !/^[a-zA-Z]:/.test(decoded)) {
            decoded = "/" + decoded;
        }
        return `${base}/${encodeURIComponent(decoded)}`;
    }
    if (
        src.startsWith("http://") ||
        src.startsWith("https://") ||
        src.startsWith("/") ||
        src.startsWith("file://") ||
        src.startsWith("content://")
    ) {
        let clean = src;
        if (clean.startsWith("file://")) {
            clean = clean.slice("file://".length);
        }
        return `${base}/${encodeURIComponent(clean)}`;
    }
    return src;
}

export function getAvatarPlaceholder(id, type = "USER") {
    const colors = [
        "#e17076", "#7bc862", "#65aadd",
        "#a695e7", "#ee7aae", "#6ec9cb"
    ];
    const str = String(id ?? "");
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash * 31 + str.charCodeAt(i)) | 0;
    }
    const idx = Math.abs(hash) % colors.length;
    if (type === "CHAT" || type === "CHANNEL") {
        const nextColor = colors[(idx + 2) % colors.length];
        return `linear-gradient(135deg, ${colors[idx]}, ${nextColor})`;
    }
    return colors[idx];
}

export function getInitials(name) {
    if (!name || typeof name !== "string") return "";
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "";
    if (parts.length === 1) return Array.from(parts[0])[0].toUpperCase();
    return (Array.from(parts[0])[0] + Array.from(parts[1])[0]).toUpperCase();
}

async function generateInitialsImageBuffer(id, name, type = "USER") {
    const size = 128;
    const initials = getInitials(name);
    const background = getAvatarPlaceholder(id, type);

    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = background.startsWith('linear-gradient') ? '#65aadd' : background;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.font = `bold ${size / 2.5}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(initials, size / 2, size / 2 + (size * 0.05));

    const blob = await canvas.convertToBlob({ type: "image/png" });
    return await blob.arrayBuffer();
}

export async function getFallbackAvatarLocalPath(id, name, type = "USER", accountId = null) {
    try {
        const accId = accountId || (await getCurrentAccount())?.id;
        if (!accId) return null;
        const cacheKey = `generated_avatar_${type}_${id}_${name}`;

        let path = await getCachedFile(accId, cacheKey);

        if (!path) {
            const buffer = await generateInitialsImageBuffer(id, name, type);
            path = await setCachedFile(accId, cacheKey, new Uint8Array(buffer));
        }

        return path;
    } catch (e) {
        console.error("Failed to generate fallback avatar:", e);
        return null;
    }
}

/**
 * Svelte action that resolves and caches remote media URLs via disk cache + local proxy,
 * falling back cleanly and hiding broken images instead of showing a native [?] icon.
 * @param {HTMLImageElement} node
 * @param {string | null | undefined} src
 */
export function cachedImg(node, param) {
    let seq = 0;
    let currentKey = "";
    let currentSrc = null;
    let currentStableKey = null;
    let retriedError = false;

    const resolveParam = (p) => {
        if (p && typeof p === "object") {
            return { src: p.src || "", stableKey: p.stableKey || null };
        }
        return { src: p || "", stableKey: null };
    };

    const handleError = () => {
        if (!retriedError && currentSrc && (currentSrc.startsWith("http://") || currentSrc.startsWith("https://"))) {
            retriedError = true;
            invalidateCachedAsset(currentSrc, currentStableKey);
            const mySeq = ++seq;
            getAssetUrl(currentSrc, null, currentStableKey)
                .then((resolved) => {
                    if (mySeq !== seq || !resolved) {
                        node.style.display = "none";
                        return;
                    }
                    node.style.display = "";
                    node.src = resolved;
                })
                .catch(() => {
                    node.style.display = "none";
                });
            return;
        }
        node.style.display = "none";
    };
    const handleLoad = () => {
        node.style.display = "";
    };
    node.addEventListener("error", handleError);
    node.addEventListener("load", handleLoad);

    function apply(nextParam) {
        const { src: nextSrc, stableKey } = resolveParam(nextParam);
        const effKey = stableKey || deriveStableKeyFromUrl(nextSrc) || nextSrc;
        if (effKey === currentKey && nextSrc === currentSrc) return;
        if (effKey && effKey === currentKey && node.getAttribute("src")) {
            currentSrc = nextSrc;
            currentStableKey = stableKey;
            return;
        }
        currentKey = effKey;
        currentSrc = nextSrc;
        currentStableKey = stableKey;
        retriedError = false;
        const mySeq = ++seq;

        if (!nextSrc || typeof nextSrc !== "string") {
            node.removeAttribute("src");
            node.style.display = "none";
            return;
        }

        if (nextSrc.startsWith("RIFF") || /[\x00-\x1f]/.test(nextSrc)) {
            node.removeAttribute("src");
            node.style.display = "none";
            return;
        }

        if (
            nextSrc.startsWith("data:") ||
            nextSrc.startsWith("blob:") ||
            isProxiedMediaUrl(nextSrc)
        ) {
            node.style.display = "";
            node.src = nextSrc;
            return;
        }

        if (!nextSrc.startsWith("http://") && !nextSrc.startsWith("https://")) {
            const resolvedLocal =
                nextSrc.startsWith("file://") ||
                nextSrc.startsWith("content://") ||
                nextSrc.startsWith("asset://") ||
                /^[a-zA-Z]:[\\/]/.test(nextSrc) ||
                /^\/(data|storage|sdcard|var|tmp|private|home|Users|mnt|media)\//.test(nextSrc)
                    ? getProxiedMediaUrl(nextSrc)
                    : nextSrc;
            node.style.display = "";
            node.src = resolvedLocal || nextSrc;
            return;
        }

        const lookupKey = stableKey || deriveStableKeyFromUrl(nextSrc) || nextSrc;
        const cachedKey = cachedAccountId ? `${cachedAccountId}:${lookupKey}` : lookupKey;
        const hit = proxiedUrlCache.get(cachedKey) || proxiedUrlCache.get(lookupKey) || proxiedUrlCache.get(nextSrc);
        if (hit) {
            node.style.display = "";
            node.src = hit;
            return;
        }

        getAssetUrl(nextSrc, null, stableKey)
            .then((resolved) => {
                if (mySeq !== seq) return;
                const finalUrl = resolved || getProxiedMediaUrl(nextSrc);
                if (!finalUrl) {
                    node.style.display = "none";
                    return;
                }
                node.style.display = "";
                node.src = finalUrl;
            })
            .catch(() => {
                if (mySeq !== seq) return;
                const fallback = getProxiedMediaUrl(nextSrc);
                if (fallback) {
                    node.style.display = "";
                    node.src = fallback;
                } else {
                    node.style.display = "none";
                }
            });
    }

    apply(param);

    return {
        update(nextParam) {
            apply(nextParam);
        },
        destroy() {
            seq++;
            node.removeEventListener("error", handleError);
            node.removeEventListener("load", handleLoad);
        },
    };
}

export async function createBlurredAvatarPreview(rawSrc) {
    if (!rawSrc || typeof window === "undefined") return null;
    try {
        const assetUrl = await getAssetUrl(rawSrc).catch(() => null);
        const src = assetUrl || rawSrc;
        return new Promise((resolve) => {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.onload = () => {
                try {
                    const canvas = document.createElement("canvas");
                    canvas.width = 16;
                    canvas.height = 16;
                    const ctx = canvas.getContext("2d");
                    if (!ctx) return resolve(null);
                    ctx.imageSmoothingEnabled = true;
                    ctx.drawImage(img, 0, 0, 16, 16);
                    resolve(canvas.toDataURL("image/jpeg", 0.5));
                } catch {
                    resolve(null);
                }
            };
            img.onerror = () => resolve(null);
            img.src = src;
        });
    } catch {
        return null;
    }
}
