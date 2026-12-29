import { getAssetUrl } from "$lib/utils/images";

const MAX_CONCURRENT_VIDEOS = 4;
const MAX_BUFFERED_FRAMES = 125;
const MAX_BUFFERED_DURATION_MS = 5500;
const MAX_TOTAL_BUFFERED_FRAMES = 900;
const EVICTION_DELAY_MS = 30000;
const VIDEO_LOAD_TIMEOUT_MS = 10000;
const STALL_RECOVERY_MS = 4500;

function getNow() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

let mediaPoolHost = null;

function getMediaPoolHost() {
  if (typeof document === "undefined") return null;
  if (!mediaPoolHost || !document.body.contains(mediaPoolHost)) {
    mediaPoolHost = document.getElementById("maxplus-media-pool-host");
    if (!mediaPoolHost) {
      mediaPoolHost = document.createElement("div");
      mediaPoolHost.id = "maxplus-media-pool-host";
      mediaPoolHost.setAttribute("aria-hidden", "true");
      mediaPoolHost.style.cssText =
        "position:fixed;bottom:0px;right:0px;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:1;overflow:hidden;";
      document.body.appendChild(mediaPoolHost);
    }
  }
  return mediaPoolHost;
}

function disposeBitmap(bmp) {
  if (!bmp) return;
  if (typeof bmp.close === "function") {
    try {
      bmp.close();
    } catch {}
  } else if (typeof bmp.width === "number") {
    bmp.width = 0;
    bmp.height = 0;
  }
}

function disposeFrameList(list) {
  if (!list || list.length === 0) return;
  for (const item of list) {
    disposeBitmap(item?.bitmap || item);
  }
  list.length = 0;
}

function cloneCanvasSync(srcCanvas) {
  if (typeof document === "undefined" || !srcCanvas) return null;
  const fc = document.createElement("canvas");
  fc.width = srcCanvas.width;
  fc.height = srcCanvas.height;
  const ctx = fc.getContext("2d");
  if (ctx) {
    ctx.drawImage(srcCanvas, 0, 0);
  }
  return fc;
}

class MediaEntry {
  constructor(key, requestedType, src) {
    this.key = key;
    this.requestedType = requestedType;
    this.type = requestedType;
    this.src = src;
    this.resolvedUrl = null;
    this.status = "idle";
    this.error = null;
    this.source = null;
    this.masterCanvas = null;
    this.masterCtx = null;
    this.masterSize = 0;
    this.masterCanvasStale = false;

    // Buffered timestamped frames for decoder-free synchronized playback
    this.frames = [];
    this.durationMs = 0;
    this.bufferedSize = 0;
    this.isBuffered = false;
    this.frameIndex = 0;
    this.playbackStartTime = 0;
    this.lastUsedAt = 0;
    this.pendingResumeFrame = false;

    // Live video & capture pass state
    this.isCapturing = false;
    this.bufferingDisabled = false;
    this.capturedFrames = [];
    this.pendingBitmapPromises = new Set();
    this.lastCapturedTimeMs = -1;
    this.captureFirstTimeMs = null;
    this.captureEndTriggered = false;
    this.captureId = 0;
    this.queuedForVideo = false;
    this.hasVideoSlot = false;
    this.videoCleanupFn = null;
    this.lastObservedVideoTime = -1;
    this.lastProgressCheckTime = 0;
    this.lastLiveDrawTime = 0;
    this.lastPlayAttempt = 0;
    this.loadStartTime = 0;
    this.stallRetries = 0;
    this.isDisposed = false;

    this.refCount = 0;
    this.consumers = new Set();
    this.visibleConsumers = new Set();
    this.evictionTimer = null;
    this.hideTimer = null;
  }
}

class MediaPoolEngine {
  constructor() {
    this.pool = new Map();
    this.videoQueue = [];
    this.activeVideoCount = 0;
    this.isRendering = false;
    this.isExternallyPaused = false;
    this.isDocumentHidden =
      typeof document !== "undefined" ? document.visibilityState === "hidden" : false;
    this.pauseStartedAt = 0;
    this.pauseListeners = new Set();
    this.rafId = null;
    this.renderTimer = null;
    this.render = this.render.bind(this);

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        const hidden = document.visibilityState === "hidden";
        if (hidden !== this.isDocumentHidden) {
          const wasPaused = this.isPaused;
          this.isDocumentHidden = hidden;
          this._syncPauseState(wasPaused);
        }
      });
    }
  }

  get isPaused() {
    return this.isExternallyPaused || this.isDocumentHidden;
  }

  subscribePause(listener) {
    if (typeof listener !== "function") return () => {};
    this.pauseListeners.add(listener);
    try {
      listener(this.isPaused);
    } catch {}
    return () => {
      this.pauseListeners.delete(listener);
    };
  }

  getKey(src) {
    if (!src || typeof src !== "string") return "";
    return src;
  }

  getEntry(key) {
    return this.pool.get(key) || null;
  }

  _hasHighResConsumer(entry) {
    if (!entry || !entry.visibleConsumers) return false;
    for (const c of entry.visibleConsumers) {
      if (c && c.highRes) return true;
    }
    return false;
  }

  _getCurrentFrame(entry) {
    if (!entry) return null;
    if (entry.type === "image") {
      return entry.source || null;
    }
    if (
      entry.source &&
      entry.source.readyState >= 2 &&
      entry.source.videoWidth > 0 &&
      (this._hasHighResConsumer(entry) || !entry.isBuffered)
    ) {
      if (entry.masterCanvasStale || !entry.masterCanvas) {
        return entry.source;
      }
      return entry.masterCanvas;
    }
    if (entry.isBuffered && entry.frames.length > 0) {
      const idx = Math.min(entry.frameIndex, entry.frames.length - 1);
      return entry.frames[idx]?.bitmap || entry.frames[0]?.bitmap || null;
    }
    return entry.masterCanvas || null;
  }

  _notifyConsumerFrame(consumer, frame) {
    if (!consumer || !frame) return;
    consumer.onFrame?.(frame);
  }

  acquire(key, options = {}, consumer) {
    let entry = this.pool.get(key);
    let initialType = options?.type;
    if (!initialType || initialType === "auto") {
      const s = options?.src || key || "";
      if ((s.includes("/api/avatars/") && s.includes("/media")) || /\.(mp4|webm|mov|ogg)($|\?)/i.test(s)) {
        initialType = "video";
      } else {
        initialType = "image";
      }
    }

    if (!entry) {
      entry = new MediaEntry(key, initialType, options.src);
      this.pool.set(key, entry);
      this._load(entry, options);
    } else {
      if (entry.evictionTimer) {
        clearTimeout(entry.evictionTimer);
        entry.evictionTimer = null;
      }
      entry.isDisposed = false;
      if (
        entry.status === "error" ||
        (entry.status === "loading" && !entry.resolvedUrl && getNow() - entry.loadStartTime > 12000)
      ) {
        this._teardownVideo(entry);
        entry.type = entry.requestedType;
        entry.status = "idle";
        entry.error = null;
        entry.bufferingDisabled = false;
        this._load(entry, options);
      }
    }

    entry.refCount++;
    entry.lastUsedAt = getNow();

    if (consumer) {
      entry.consumers.add(consumer);
      if (entry.status === "ready") {
        consumer.onReady(entry);
        const frame = this._getCurrentFrame(entry);
        if (entry.type === "image" && frame) {
          consumer.drawStatic?.(frame);
        } else if (entry.type === "video" && frame) {
          this._notifyConsumerFrame(consumer, frame);
          this._ensureRenderLoop();
        }
      } else if (entry.status === "error") {
        consumer.onError(entry.error);
      }
    }

    return entry;
  }

  release(key, consumer) {
    const entry = this.pool.get(key);
    if (!entry) return;

    if (consumer) {
      entry.consumers.delete(consumer);
      entry.visibleConsumers.delete(consumer);
    }

    entry.refCount = Math.max(0, entry.refCount - 1);
    this._onVisibilityChanged(entry);

    if (entry.refCount === 0) {
      if (entry.evictionTimer) {
        clearTimeout(entry.evictionTimer);
      }
      entry.evictionTimer = setTimeout(() => {
        this._evict(key);
      }, EVICTION_DELAY_MS);
    }
  }

  setVisible(key, consumer, isVisible) {
    const entry = this.pool.get(key);
    if (!entry || !consumer) return;

    if (isVisible) {
      if (entry.hideTimer) {
        clearTimeout(entry.hideTimer);
        entry.hideTimer = null;
      }
      const wasHidden = entry.visibleConsumers.size === 0;
      entry.visibleConsumers.add(consumer);
      entry.lastUsedAt = getNow();
      if (wasHidden && entry.type === "video" && entry.source) {
        entry.lastProgressCheckTime = entry.lastUsedAt;
      }

      if (entry.status === "ready") {
        const frame = this._getCurrentFrame(entry);
        if (entry.type === "image" && frame) {
          consumer.drawStatic?.(frame);
        } else if (entry.type === "video" && frame) {
          this._notifyConsumerFrame(consumer, frame);
        }
      }

      if (entry.type === "video") {
        if (!entry.isBuffered && entry.resolvedUrl && !entry.source && !entry.queuedForVideo) {
          this._requestVideoSlot(entry);
        } else if (entry.source && entry.source.paused && !this.isPaused) {
          entry.lastPlayAttempt = getNow();
          entry.source.play().then(() => this._ensureRenderLoop()).catch(() => {});
        }
        this._ensureRenderLoop();
      }
    } else {
      entry.visibleConsumers.delete(consumer);
      this._onVisibilityChanged(entry);
    }
  }

  _onVisibilityChanged(entry) {
    if (!entry || entry.type !== "video") return;

    if (entry.hideTimer) {
      clearTimeout(entry.hideTimer);
      entry.hideTimer = null;
    }

    // Defer pause/teardown briefly so rapid mount/unmount swaps (e.g. gallery slide transitions) keep video alive
    const needsTeardownOrPause =
      entry.visibleConsumers.size === 0 ||
      (entry.isBuffered && entry.source && !this._hasHighResConsumer(entry));

    if (!needsTeardownOrPause) return;

    entry.hideTimer = setTimeout(() => {
      entry.hideTimer = null;
      if (entry.isDisposed) return;

      if (entry.visibleConsumers.size === 0) {
        this._removeFromVideoQueue(entry);
        if (entry.source && !entry.source.paused) {
          try {
            entry.source.pause();
          } catch {}
        }
        if (entry.source && this.videoQueue.length > 0) {
          this._teardownVideo(entry);
          this._processVideoQueue();
        }
        this._enforceMemoryBudget();
      }
    }, 100);
  }

  _updateMasterCanvas(entry, video) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (vw <= 0 || vh <= 0 || video.readyState < 2) return null;

    const targetSize = this._hasHighResConsumer(entry)
      ? Math.min(vw, vh, 512)
      : Math.min(vw, vh, 160);

    if (!entry.masterCanvas || entry.masterSize !== targetSize) {
      if (typeof document !== "undefined") {
        entry.masterCanvas = document.createElement("canvas");
        entry.masterCanvas.width = targetSize;
        entry.masterCanvas.height = targetSize;
      } else if (typeof OffscreenCanvas !== "undefined") {
        entry.masterCanvas = new OffscreenCanvas(targetSize, targetSize);
      }
      entry.masterSize = targetSize;
      if (entry.masterCanvas) {
        entry.masterCtx = entry.masterCanvas.getContext("2d", { willReadFrequently: false });
        if (entry.masterCtx) {
          entry.masterCtx.imageSmoothingEnabled = true;
          entry.masterCtx.imageSmoothingQuality = targetSize <= 160 ? "low" : "medium";
        }
      }
    }

    if (!entry.masterCtx) return null;

    let sx = 0;
    let sy = 0;
    const sSide = Math.min(vw, vh);
    if (vw > vh) {
      sx = (vw - vh) / 2;
    } else if (vh > vw) {
      sy = (vh - vw) / 2;
    }

    entry.masterCtx.drawImage(video, sx, sy, sSide, sSide, 0, 0, targetSize, targetSize);
    entry.masterCanvasStale = false;
    return entry.masterCanvas;
  }

  async _load(entry, options) {
    entry.status = "loading";
    entry.loadStartTime = getNow();
    const src = options.src;

    let localUrl = null;
    try {
      localUrl = await getAssetUrl(src);
    } catch (e) {
      this._handleError(entry, e);
      return;
    }

    if (!localUrl) {
      for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise((r) => setTimeout(r, 700));
        if (entry.status !== "loading" || entry.isDisposed) return;
        try {
          localUrl = await getAssetUrl(src);
          if (localUrl) break;
        } catch {}
      }
      if (!localUrl) {
        this._handleError(entry, new Error("Failed to resolve asset URL"));
        return;
      }
    }

    if (entry.isDisposed || entry.status !== "loading") return;
    entry.resolvedUrl = localUrl;

    if (entry.type === "video") {
      if (entry.visibleConsumers.size > 0) {
        this._requestVideoSlot(entry);
      }
    } else {
      this._loadImage(entry, localUrl);
    }
  }

  _removeFromVideoQueue(entry) {
    if (!entry.queuedForVideo) return;
    entry.queuedForVideo = false;
    const idx = this.videoQueue.indexOf(entry);
    if (idx !== -1) {
      this.videoQueue.splice(idx, 1);
    }
  }

  _yieldHiddenVideoSlot(excludeEntry = null) {
    if (this.activeVideoCount < MAX_CONCURRENT_VIDEOS) return false;
    for (const other of this.pool.values()) {
      if (other !== excludeEntry && other.hasVideoSlot && other.visibleConsumers.size === 0) {
        this._teardownVideo(other);
        return true;
      }
    }
    return false;
  }

  _requestVideoSlot(entry) {
    if (!entry || entry.isDisposed || entry.source || entry.hasVideoSlot || entry.queuedForVideo) {
      return;
    }
    if (entry.visibleConsumers.size === 0) return;

    entry.queuedForVideo = true;
    this.videoQueue.push(entry);
    if (!this.isPaused) {
      this._processVideoQueue();
    }
  }

  _processVideoQueue() {
    if (this.isPaused) return;
    while (this.videoQueue.length > 0) {
      // Prioritize highRes and visible entries
      let bestIdx = -1;
      for (let i = 0; i < this.videoQueue.length; i++) {
        const candidate = this.videoQueue[i];
        if (candidate.isDisposed || candidate.visibleConsumers.size === 0 || candidate.source) {
          continue;
        }
        if (bestIdx === -1 || this._hasHighResConsumer(candidate)) {
          bestIdx = i;
          if (this._hasHighResConsumer(candidate)) break;
        }
      }
      if (bestIdx === -1) {
        // Clear stale invisible entries from queue
        for (const e of this.videoQueue) {
          e.queuedForVideo = false;
        }
        this.videoQueue.length = 0;
        break;
      }
      if (this.activeVideoCount >= MAX_CONCURRENT_VIDEOS) {
        this._yieldHiddenVideoSlot(this.videoQueue[bestIdx]);
      }
      if (this.activeVideoCount >= MAX_CONCURRENT_VIDEOS) {
        break;
      }
      const [next] = this.videoQueue.splice(bestIdx, 1);
      next.queuedForVideo = false;
      this._startVideoElement(next);
    }
  }

  _handleVideoStall(entry, now) {
    entry.lastProgressCheckTime = now;
    entry.stallRetries = (entry.stallRetries || 0) + 1;
    this._teardownVideo(entry);
    if (entry.stallRetries <= 2) {
      if (!entry.isBuffered) {
        entry.status = "loading";
      }
      this._requestVideoSlot(entry);
      return;
    }
    this._processVideoQueue();
    if (entry.isBuffered) return;
    if (entry.type === "video" && entry.resolvedUrl) {
      entry.status = "loading";
      entry.type = "image";
      this._loadImage(entry, entry.resolvedUrl);
    } else {
      this._handleError(entry, new Error("Video playback stalled"));
    }
  }

  _teardownVideo(entry) {
    if (!entry) return;
    entry.captureId++;
    this._removeFromVideoQueue(entry);
    if (entry.videoCleanupFn) {
      const fn = entry.videoCleanupFn;
      entry.videoCleanupFn = null;
      fn();
    }
    if (entry.hasVideoSlot) {
      entry.hasVideoSlot = false;
      this.activeVideoCount = Math.max(0, this.activeVideoCount - 1);
    }
    entry.isCapturing = false;
    entry.pendingBitmapPromises.clear();
    disposeFrameList(entry.capturedFrames);
    entry.source = null;
  }

  _captureFrame(entry, video, timeMs) {
    if (
      !entry.isCapturing ||
      entry.captureEndTriggered ||
      entry.bufferingDisabled ||
      entry.isBuffered ||
      !entry.masterCanvas
    ) {
      return;
    }

    const clampedMs = Math.max(0, Math.round(timeMs));
    if (entry.captureFirstTimeMs === null) {
      entry.captureFirstTimeMs = clampedMs;
    }
    const relTimeMs = clampedMs - entry.captureFirstTimeMs;

    if (entry.lastCapturedTimeMs >= 0 && clampedMs < entry.lastCapturedTimeMs + 40) {
      return;
    }

    if (
      entry.capturedFrames.length + entry.pendingBitmapPromises.size >= MAX_BUFFERED_FRAMES ||
      relTimeMs > MAX_BUFFERED_DURATION_MS
    ) {
      this._abortCaptureToLive(entry, video);
      return;
    }

    entry.lastCapturedTimeMs = clampedMs;
    const captureSize = entry.masterSize;
    const localCaptureId = entry.captureId;

    if (typeof createImageBitmap === "function") {
      const p = createImageBitmap(entry.masterCanvas)
        .then((bmp) => {
          if (
            entry.isDisposed ||
            entry.bufferingDisabled ||
            !entry.isCapturing ||
            entry.captureId !== localCaptureId ||
            entry.source !== video
          ) {
            disposeBitmap(bmp);
            return;
          }
          entry.capturedFrames.push({ bitmap: bmp, timeMs: clampedMs });
          if (!entry.bufferedSize) entry.bufferedSize = captureSize;
        })
        .catch(() => {
          // Drop failed frame rather than cloning a newer masterCanvas under an old timestamp
        })
        .finally(() => {
          if (entry.captureId === localCaptureId) {
            entry.pendingBitmapPromises.delete(p);
          }
        });
      entry.pendingBitmapPromises.add(p);
    } else {
      const fc = cloneCanvasSync(entry.masterCanvas);
      if (fc) {
        entry.capturedFrames.push({ bitmap: fc, timeMs: clampedMs });
        if (!entry.bufferedSize) entry.bufferedSize = captureSize;
      }
    }
  }

  _abortCaptureToLive(entry, video) {
    entry.isCapturing = false;
    entry.bufferingDisabled = true;
    entry.pendingBitmapPromises.clear();
    disposeFrameList(entry.capturedFrames);
    if (video) {
      video.loop = true;
    }
  }

  async _finalizeCapture(entry, video) {
    if (
      !entry ||
      entry.captureEndTriggered ||
      entry.isDisposed ||
      entry.bufferingDisabled ||
      entry.isBuffered ||
      entry.source !== video
    ) {
      return;
    }
    entry.captureEndTriggered = true;
    const localCaptureId = entry.captureId;

    if (entry.pendingBitmapPromises.size > 0) {
      const pending = Array.from(entry.pendingBitmapPromises);
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((r) => setTimeout(r, 500))
      ]);
    }

    if (
      entry.isDisposed ||
      entry.bufferingDisabled ||
      entry.refCount === 0 ||
      entry.captureId !== localCaptureId ||
      entry.source !== video
    ) {
      if (entry.captureId === localCaptureId) {
        disposeFrameList(entry.capturedFrames);
        if (entry.refCount === 0 && entry.source === video) {
          this._teardownVideo(entry);
          this._processVideoQueue();
        }
      }
      return;
    }

    const raw = entry.capturedFrames.filter((f) => f && f.bitmap);
    raw.sort((a, b) => a.timeMs - b.timeMs);

    const deduped = [];
    let lastT = -1;
    const baseT = raw.length > 0 ? raw[0].timeMs : 0;
    for (const f of raw) {
      const t = Math.max(0, f.timeMs - baseT);
      if (t !== lastT) {
        deduped.push({ bitmap: f.bitmap, timeMs: t });
        lastT = t;
      } else {
        disposeBitmap(f.bitmap);
      }
    }
    entry.capturedFrames = [];

    if (deduped.length < 2) {
      disposeFrameList(deduped);
      entry.isCapturing = false;
      entry.bufferingDisabled = true;
      if (video && entry.source === video) {
        video.loop = true;
        try {
          video.currentTime = 0;
          if (!this.isPaused && entry.visibleConsumers.size > 0) {
            video.play().catch(() => {});
          }
        } catch {}
      }
      return;
    }

    const metaDurationMs =
      video && Number.isFinite(video.duration) && video.duration > 0
        ? Math.round(video.duration * 1000)
        : 0;
    const lastFrameT = deduped[deduped.length - 1].timeMs;
    const avgStep =
      deduped.length >= 2 ? Math.max(16, Math.round(lastFrameT / (deduped.length - 1))) : 1000;
    const totalDurationMs =
      metaDurationMs > 0
        ? metaDurationMs
        : deduped.length >= 2
          ? lastFrameT + avgStep
          : 1000;

    disposeFrameList(entry.frames);
    entry.frames = deduped;
    entry.durationMs = totalDurationMs;
    entry.bufferedSize = entry.masterSize || entry.bufferedSize || 128;
    entry.isBuffered = true;
    entry.isCapturing = false;
    entry.frameIndex = 0;
    entry.playbackStartTime = getNow();
    entry.lastUsedAt = entry.playbackStartTime;

    const firstFrame = deduped[0]?.bitmap;
    if (firstFrame) {
      if (this.isPaused) {
        entry.pendingResumeFrame = true;
      } else {
        entry.pendingResumeFrame = false;
        for (const consumer of entry.visibleConsumers) {
          this._notifyConsumerFrame(consumer, firstFrame);
        }
      }
    }

    this._enforceMemoryBudget();
    this._teardownVideo(entry);
    this._processVideoQueue();
    this._ensureRenderLoop();
  }

  _getTotalBufferedFrames() {
    let total = 0;
    for (const entry of this.pool.values()) {
      if (entry.isBuffered && entry.frames.length > 0) {
        total += entry.frames.length;
      }
    }
    return total;
  }

  _enforceMemoryBudget() {
    let total = this._getTotalBufferedFrames();
    if (total <= MAX_TOTAL_BUFFERED_FRAMES) return;

    const candidates = [];
    for (const entry of this.pool.values()) {
      if (entry.isBuffered && entry.frames.length > 0 && entry.visibleConsumers.size === 0) {
        candidates.push(entry);
      }
    }
    candidates.sort((a, b) => a.lastUsedAt - b.lastUsedAt);

    for (const entry of candidates) {
      if (total <= MAX_TOTAL_BUFFERED_FRAMES) break;
      total -= entry.frames.length;
      disposeFrameList(entry.frames);
      entry.isBuffered = false;
      entry.bufferedSize = 0;
      entry.durationMs = 0;
      entry.frameIndex = 0;
    }
  }

  _startVideoElement(entry) {
    if (!entry || !entry.resolvedUrl || entry.isDisposed) return;

    const url = entry.resolvedUrl;
    const shouldCapture = !entry.isBuffered && !entry.bufferingDisabled;

    const video = document.createElement("video");
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 0;
    video.loop = !shouldCapture;
    video.playsInline = true;
    video.autoplay = true;
    video.crossOrigin = "anonymous";
    video.preload = "auto";
    video.setAttribute("muted", "");
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.setAttribute("autoplay", "");
    video.removeAttribute("poster");
    video.style.cssText = "width:128px;height:128px;opacity:1;display:block;";

    entry.source = video;
    entry.hasVideoSlot = true;
    this.activeVideoCount++;

    entry.isCapturing = shouldCapture;
    entry.captureEndTriggered = false;
    entry.captureId++;
    entry.lastCapturedTimeMs = -1;
    entry.captureFirstTimeMs = null;
    entry.lastObservedVideoTime = -1;
    entry.lastProgressCheckTime = getNow();
    entry.lastLiveDrawTime = 0;
    disposeFrameList(entry.capturedFrames);
    entry.pendingBitmapPromises.clear();

    const host = getMediaPoolHost();
    if (host) {
      host.appendChild(video);
    }

    let disposedLocal = false;
    let elementReady = false;

    let timeoutTimer = setTimeout(() => {
      if (!disposedLocal && !elementReady) {
        handleError();
      }
    }, VIDEO_LOAD_TIMEOUT_MS);

    const cleanup = () => {
      if (disposedLocal) return;
      disposedLocal = true;
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      video.removeEventListener("loadedmetadata", markReady);
      video.removeEventListener("loadeddata", markReady);
      video.removeEventListener("canplay", markReady);
      video.removeEventListener("canplaythrough", markReady);
      video.removeEventListener("resize", markReady);
      video.removeEventListener("playing", handleWakeup);
      video.removeEventListener("play", handleWakeup);
      video.removeEventListener("timeupdate", handleWakeup);
      video.removeEventListener("seeked", handleWakeup);
      video.removeEventListener("ended", handleEnded);
      video.removeEventListener("error", handleError);
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch {}
      if (video.parentNode) {
        video.parentNode.removeChild(video);
      }
    };

    entry.videoCleanupFn = cleanup;

    const markReady = () => {
      if (disposedLocal || entry.source !== video) return;
      if (video.videoWidth <= 0 || video.videoHeight <= 0 || video.readyState < 2) {
        return;
      }

      elementReady = true;
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }

      // Skip frame-buffering for long videos
      if (
        entry.isCapturing &&
        Number.isFinite(video.duration) &&
        video.duration * 1000 > MAX_BUFFERED_DURATION_MS
      ) {
        this._abortCaptureToLive(entry, video);
      }

      const canPaintFrame = video.readyState >= 3 || video.currentTime > 0;
      const directSingleConsumer = !entry.isCapturing && entry.visibleConsumers.size === 1;
      const masterFrame = canPaintFrame
        ? (directSingleConsumer ? video : (this._updateMasterCanvas(entry, video) || video))
        : null;

      if (entry.status !== "ready") {
        entry.status = "ready";
        for (const consumer of entry.consumers) {
          consumer.onReady(entry);
          if (masterFrame && entry.visibleConsumers.has(consumer)) {
            this._notifyConsumerFrame(consumer, masterFrame);
          }
        }
      }

      if (!this.isPaused && entry.visibleConsumers.size > 0) {
        if (video.paused) {
          video.play().then(() => {
            this._ensureRenderLoop();
          }).catch(() => {});
        }
        this._ensureRenderLoop();
      }
    };

    const handleWakeup = () => {
      markReady();
      if (!this.isPaused && entry.visibleConsumers.size > 0) {
        this._ensureRenderLoop();
      }
    };

    const handleEnded = () => {
      if (disposedLocal || entry.source !== video) return;
      if (entry.isCapturing) {
        this._finalizeCapture(entry, video);
      }
    };

    const handleError = () => {
      if (disposedLocal || entry.source !== video) return;
      this._teardownVideo(entry);
      this._processVideoQueue();

      if (entry.isBuffered) return;

      // Safe avatar /media URLs may actually be static WebP images; try image fallback once
      if (entry.type === "video") {
        entry.status = "loading";
        entry.type = "image";
        this._loadImage(entry, url);
      } else {
        this._handleError(entry, new Error("Failed to load video element"));
      }
    };

    video.addEventListener("loadedmetadata", markReady);
    video.addEventListener("loadeddata", markReady);
    video.addEventListener("canplay", markReady);
    video.addEventListener("canplaythrough", markReady);
    video.addEventListener("resize", markReady);
    video.addEventListener("playing", handleWakeup);
    video.addEventListener("play", handleWakeup);
    video.addEventListener("timeupdate", handleWakeup);
    video.addEventListener("seeked", handleWakeup);
    video.addEventListener("ended", handleEnded);
    video.addEventListener("error", handleError, { once: true });

    video.src = url;
    video.load();

    if (!this.isPaused && entry.visibleConsumers.size > 0) {
      video.play().then(() => {
        this._ensureRenderLoop();
      }).catch(() => {});
    }

    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      markReady();
    }
  }

  async _loadImage(entry, url) {
    try {
      const img = new Image();
      img.crossOrigin = "anonymous";
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = url;
      });

      if (entry.isDisposed) return;
      entry.source = img;
      entry.status = "ready";

      for (const consumer of entry.consumers) {
        consumer.onReady(entry);
        consumer.drawStatic?.(img);
      }
    } catch (e) {
      // Restore original requested type so future retries aren't stuck on "image"
      entry.type = entry.requestedType;
      entry.resolvedUrl = null;
      this._handleError(entry, e);
    }
  }

  _handleError(entry, err) {
    entry.status = "error";
    entry.error = err;
    entry.resolvedUrl = null;
    console.warn("[Max+ MediaPool]", "error", { key: entry.key, error: err?.message || err });
    for (const consumer of entry.consumers) {
      consumer.onError(err);
    }
  }

  _syncPauseState(wasPaused) {
    const nowPaused = this.isPaused;
    if (nowPaused === wasPaused) return;

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();

    if (nowPaused) {
      this.pauseStartedAt = now;
      if (this.renderTimer) {
        clearTimeout(this.renderTimer);
        this.renderTimer = null;
      }
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.isRendering = false;
      for (const entry of this.pool.values()) {
        if (entry.type === "video" && entry.source && !entry.source.paused) {
          try {
            entry.source.pause();
          } catch {}
        }
      }
    } else {
      const pauseStart = this.pauseStartedAt;
      this.pauseStartedAt = 0;

      for (const entry of this.pool.values()) {
        if (pauseStart && entry.isBuffered && entry.playbackStartTime) {
          const effectivePauseStart = Math.max(pauseStart, entry.playbackStartTime);
          entry.playbackStartTime += Math.max(0, now - effectivePauseStart);
        }
        if (entry.isBuffered && entry.frames.length > 0 && (entry.pendingResumeFrame || entry.frames.length === 1)) {
          entry.pendingResumeFrame = false;
          const frame = this._getCurrentFrame(entry);
          if (frame) {
            for (const consumer of entry.visibleConsumers) {
              this._notifyConsumerFrame(consumer, frame);
            }
          }
        }
        if (entry.source) {
          entry.lastProgressCheckTime = now;
        }
        if (
          entry.type === "video" &&
          entry.visibleConsumers.size > 0 &&
          entry.source &&
          entry.source.paused
        ) {
          entry.source.play().catch(() => {});
        }
      }
      this._processVideoQueue();
      this._ensureRenderLoop();
    }

    for (const listener of this.pauseListeners) {
      try {
        listener(nowPaused);
      } catch {}
    }
  }

  pause() {
    const wasPaused = this.isPaused;
    this.isExternallyPaused = true;
    this._syncPauseState(wasPaused);
  }

  resume() {
    const wasPaused = this.isPaused;
    this.isExternallyPaused = false;
    this._syncPauseState(wasPaused);
  }

  _entryNeedsRenderLoop(entry) {
    if (!entry || entry.type !== "video" || entry.visibleConsumers.size === 0) return false;
    if (entry.isBuffered && entry.frames.length > 1) return true;
    if (entry.source) return true;
    return false;
  }

  _ensureRenderLoop() {
    if (this.isRendering || this.isPaused) return;

    for (const entry of this.pool.values()) {
      if (this._entryNeedsRenderLoop(entry)) {
        this.isRendering = true;
        this.rafId = requestAnimationFrame(this.render);
        break;
      }
    }
  }

  render() {
    if (!this.isRendering || this.isPaused) {
      this.rafId = null;
      this.isRendering = false;
      return;
    }

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    let keepLoopRunning = false;

    for (const entry of this.pool.values()) {
      if (entry.type !== "video" || entry.visibleConsumers.size === 0) {
        continue;
      }

      const liveReady =
        Boolean(entry.source) &&
        !entry.source.paused &&
        entry.source.videoWidth > 0 &&
        entry.source.readyState >= 3;
      const canFallbackToBuffered = entry.isBuffered && entry.frames.length > 0;
      const useLiveVideo =
        Boolean(entry.source) &&
        (liveReady || !canFallbackToBuffered) &&
        (this._hasHighResConsumer(entry) || !entry.isBuffered);

      if (useLiveVideo) {
        keepLoopRunning = true;
        const video = entry.source;

        if (video.paused) {
          if (
            entry.isCapturing &&
            !entry.captureEndTriggered &&
            video.duration > 0 &&
            video.currentTime >= video.duration - 0.05
          ) {
            this._finalizeCapture(entry, video);
            continue;
          }
          if (now - entry.lastPlayAttempt > 1000) {
            entry.lastPlayAttempt = now;
            video.play().catch(() => {});
          }
          continue;
        }

        if (video.videoWidth <= 0 || video.videoHeight <= 0 || video.readyState < 2) {
          if (entry.status === "ready" && now - entry.lastProgressCheckTime > STALL_RECOVERY_MS) {
            this._handleVideoStall(entry, now);
          }
          continue;
        }

        // Stall watchdog for Android WebView / WebKitGTK
        if (entry.lastObservedVideoTime < 0) {
          entry.lastObservedVideoTime = video.currentTime;
          entry.lastProgressCheckTime = now;
        } else if (video.currentTime !== entry.lastObservedVideoTime) {
          entry.lastObservedVideoTime = video.currentTime;
          entry.lastProgressCheckTime = now;
          entry.stallRetries = 0;
        } else if (now - entry.lastProgressCheckTime > STALL_RECOVERY_MS) {
          this._handleVideoStall(entry, now);
          continue;
        }

        if (entry.status !== "ready") {
          entry.status = "ready";
          for (const c of entry.consumers) {
            c.onReady(entry);
          }
        }

        // Wait until decoder has a painted frame and throttle live blits
        const liveMinInterval = this._hasHighResConsumer(entry) ? 30 : 42;
        if ((video.readyState >= 3 || video.currentTime > 0) && now - entry.lastLiveDrawTime >= liveMinInterval) {
          entry.lastLiveDrawTime = now;
          let frame;
          if (!entry.isCapturing && entry.visibleConsumers.size === 1) {
            entry.masterCanvasStale = true;
            frame = video;
          } else {
            frame = this._updateMasterCanvas(entry, video) || video;
          }
          if (entry.isCapturing && video.currentTime > 0.01) {
            this._captureFrame(entry, video, Math.round(video.currentTime * 1000));
          }
          for (const c of entry.visibleConsumers) {
            this._notifyConsumerFrame(c, frame);
          }
        }

        if (
          entry.isCapturing &&
          !entry.captureEndTriggered &&
          (video.ended || (video.duration > 0 && !video.loop && video.currentTime >= video.duration - 0.02))
        ) {
          this._finalizeCapture(entry, video);
        }
        continue;
      }

      // If a high-res live video is still starting up, keep driving it without blocking buffered playback
      if (entry.source && entry.source.paused && !this.isPaused && now - entry.lastPlayAttempt > 1000) {
        entry.lastPlayAttempt = now;
        entry.source.play().catch(() => {});
      }

      if (entry.isBuffered && entry.frames.length > 0) {
        entry.lastUsedAt = now;
        if (entry.frames.length === 1) {
          continue;
        }

        keepLoopRunning = true;
        if (!entry.playbackStartTime) {
          entry.playbackStartTime = now;
        }

        const frames = entry.frames;
        const duration = Math.max(1, entry.durationMs || 1000);
        const elapsed = (now - entry.playbackStartTime) % duration;

        let idx = entry.frameIndex;
        if (idx >= frames.length || elapsed < frames[idx].timeMs) {
          idx = 0;
        }
        while (idx + 1 < frames.length && frames[idx + 1].timeMs <= elapsed) {
          idx++;
        }

        if (idx !== entry.frameIndex) {
          entry.frameIndex = idx;
          const frameBmp = frames[idx]?.bitmap || frames[0]?.bitmap;
          if (frameBmp) {
            for (const consumer of entry.visibleConsumers) {
              this._notifyConsumerFrame(consumer, frameBmp);
            }
          }
        }
      }
    }

    if (keepLoopRunning) {
      let anyHighRes = false;
      for (const entry of this.pool.values()) {
        if (entry.type === "video" && entry.visibleConsumers.size > 0 && this._hasHighResConsumer(entry)) {
          anyHighRes = true;
          break;
        }
      }
      if (anyHighRes) {
        this.rafId = requestAnimationFrame(this.render);
      } else {
        this.rafId = null;
        this.renderTimer = setTimeout(() => {
          this.renderTimer = null;
          if (this.isRendering && !this.isPaused) {
            this.rafId = requestAnimationFrame(this.render);
          }
        }, 36);
      }
    } else {
      this.rafId = null;
      this.isRendering = false;
    }
  }

  purgeSafeAvatars() {
    for (const [key, entry] of this.pool) {
      if (key.includes("/api/avatars/")) {
        entry.refCount = 0;
        this._evict(key);
      }
    }
  }

  _evict(key) {
    const entry = this.pool.get(key);
    if (!entry || entry.refCount > 0) return;

    if (entry.hideTimer) {
      clearTimeout(entry.hideTimer);
      entry.hideTimer = null;
    }
    entry.isDisposed = true;
    this._teardownVideo(entry);
    disposeFrameList(entry.frames);

    if (entry.masterCanvas) {
      if (typeof entry.masterCanvas.width === "number") {
        entry.masterCanvas.width = 0;
        entry.masterCanvas.height = 0;
      }
      entry.masterCanvas = null;
      entry.masterCtx = null;
      entry.masterSize = 0;
    }

    if (entry.type === "image" && entry.source) {
      if (typeof entry.source.close === "function") {
        try {
          entry.source.close();
        } catch {}
      }
      entry.source = null;
    }

    this.pool.delete(key);
    this._processVideoQueue();
  }
}

export const MediaPool = new MediaPoolEngine();
