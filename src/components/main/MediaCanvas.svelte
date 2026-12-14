<script>
  import { onMount, getContext, createEventDispatcher } from "svelte";
  import { MediaPool } from "$lib/services/MediaPool";
  import { getAssetUrl } from "$lib/utils/images";
  import { hasOpaqueOverlay } from "$lib/services/layerManager";

  export let src = "";
  export let type = "auto";
  export let size = 48;
  export let poster = null;
  export let targetEntityId = null;
  export let alt = "";
  export let style = "";
  export let alwaysVisible = false;
  export let highRes = false;
  let className = "";
  export { className as class };

  const dispatch = createEventDispatcher();
  const inPortalHost = Boolean(getContext("appPortalHost"));
  const inOverlayHost = Boolean(getContext("mediaOverlayActive"));

  let canvasEl;
  let ctx = null;
  let observer = null;
  let currentKey = null;
  let isReady = false;
  let hasFrameDrawn = false;
  let isIntersecting = true;
  let resolvedPosterSrc = null;
  let lastPosterUrl = null;

  $: effectiveVisible = Boolean(isIntersecting && (inPortalHost || inOverlayHost || !$hasOpaqueOverlay));

  function getEntryFrame(entry) {
    return MediaPool._getCurrentFrame ? MediaPool._getCurrentFrame(entry) : (entry?.masterCanvas || entry?.source || null);
  }

  function drawCover(source) {
    if (!ctx || !canvasEl || !source) return false;
    if (typeof source.readyState === "number" && source.readyState < 3 && source.currentTime <= 0) {
      return false;
    }
    const sw = source.videoWidth || source.naturalWidth || source.width;
    const sh = source.videoHeight || source.naturalHeight || source.height;
    if (!sw || !sh) return false;

    const side = Math.min(canvasEl.width, canvasEl.height);
    if (side <= 0) return false;

    if (sw === sh) {
      ctx.drawImage(source, 0, 0, side, side);
      hasFrameDrawn = true;
      return true;
    }

    let sx = 0;
    let sy = 0;
    let sWidth = sw;
    let sHeight = sh;

    if (sw > sh) {
      sWidth = sh;
      sx = (sw - sWidth) / 2;
    } else if (sh > sw) {
      sHeight = sw;
      sy = (sh - sHeight) / 2;
    }

    ctx.drawImage(source, sx, sy, sWidth, sHeight, 0, 0, side, side);
    hasFrameDrawn = true;
    return true;
  }

  function resolvePoster(url) {
    if (!url) {
      lastPosterUrl = null;
      resolvedPosterSrc = null;
      return;
    }
    if (url === lastPosterUrl) return;
    lastPosterUrl = url;
    resolvedPosterSrc = url;
    getAssetUrl(url)
      .then((assetUrl) => {
        if (lastPosterUrl === url && assetUrl) {
          resolvedPosterSrc = assetUrl;
        }
      })
      .catch(() => {});
  }

  const consumer = {
    size,
    highRes: Boolean(highRes || size > 128),
    onReady(entry) {
      isReady = true;
      dispatch("ready", entry);
      const readySource = getEntryFrame(entry);
      if (readySource) {
        drawCover(readySource);
      }
    },
    onError(err) {
      isReady = false;
      hasFrameDrawn = false;
      dispatch("error", err);
    },
    onFrame(frameSource) {
      if (!isReady) isReady = true;
      if (effectiveVisible) {
        drawCover(frameSource);
      }
    },
    drawStatic(imageSource) {
      if (!isReady) isReady = true;
      drawCover(imageSource);
    }
  };

  $: consumer.size = size;
  $: consumer.highRes = Boolean(highRes || size > 128);

  function handleContextLost(e) {
    e.preventDefault();
    ctx = null;
    hasFrameDrawn = false;
  }

  function handleContextRestored() {
    if (!canvasEl) return;
    ctx = canvasEl.getContext("2d", { alpha: false });
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "medium";
    }
    if (currentKey) {
      const item = MediaPool.getEntry(currentKey);
      const frameSource = getEntryFrame(item);
      if (frameSource) {
        drawCover(frameSource);
      }
    }
  }

  function updateCanvasSize() {
    if (!canvasEl) return;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const pixelSize = Math.max(1, Math.round(size * dpr));
    if (!ctx) {
      ctx = canvasEl.getContext("2d", { alpha: false });
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "medium";
      }
    }
    if (canvasEl.width !== pixelSize || canvasEl.height !== pixelSize) {
      canvasEl.width = pixelSize;
      canvasEl.height = pixelSize;
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "medium";
      }
      let redrawn = false;
      if (currentKey) {
        const item = MediaPool.getEntry(currentKey);
        const frameSource = getEntryFrame(item);
        if (frameSource) {
          redrawn = drawCover(frameSource);
        }
      }
      if (!redrawn) {
        hasFrameDrawn = false;
      }
    }
  }

  function detachMedia() {
    if (currentKey) {
      MediaPool.release(currentKey, consumer);
      currentKey = null;
      isReady = false;
      hasFrameDrawn = false;
    }
  }

  function attachMedia() {
    if (!src || !canvasEl) {
      detachMedia();
      return;
    }

    updateCanvasSize();
    const newKey = MediaPool.getKey(src);
    if (newKey === currentKey) return;

    detachMedia();
    currentKey = newKey;

    const entry = MediaPool.acquire(
      newKey,
      { src, type, targetEntityId, highRes: Boolean(highRes || size > 128) },
      consumer
    );
    MediaPool.setVisible(newKey, consumer, effectiveVisible);

    const readySource = getEntryFrame(entry);
    if (entry.status === "ready" && readySource) {
      isReady = true;
      drawCover(readySource);
      dispatch("ready", entry);
    }
  }

  $: size, updateCanvasSize();
  $: resolvePoster(poster);
  $: src, type, targetEntityId, canvasEl && attachMedia();
  $: if (currentKey) {
    MediaPool.setVisible(currentKey, consumer, effectiveVisible);
  }

  onMount(() => {
    updateCanvasSize();

    if (canvasEl) {
      canvasEl.addEventListener("contextlost", handleContextLost);
      canvasEl.addEventListener("contextrestored", handleContextRestored);
    }

    if (!alwaysVisible && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            isIntersecting = entry.isIntersecting;
          }
        },
        { rootMargin: "120px 120px" }
      );

      if (canvasEl) {
        observer.observe(canvasEl);
      }
    } else {
      isIntersecting = true;
    }

    attachMedia();

    return () => {
      if (canvasEl) {
        canvasEl.removeEventListener("contextlost", handleContextLost);
        canvasEl.removeEventListener("contextrestored", handleContextRestored);
      }
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      detachMedia();
    };
  });
</script>

<div
  class="media-canvas-wrapper {className}"
  style="width: {size ? `${size}px` : '100%'}; height: {size ? `${size}px` : '100%'}; aspect-ratio: 1 / 1; {style}"
>
  {#if (resolvedPosterSrc || poster) && !hasFrameDrawn}
    <img
      src={resolvedPosterSrc || poster}
      class="media-poster-underlay"
      alt=""
      loading="eager"
      decoding="async"
    />
  {/if}
  {#if !hasFrameDrawn && !resolvedPosterSrc && !poster}
    <div class="media-shimmer-placeholder"></div>
  {/if}
  <canvas
    bind:this={canvasEl}
    width={size}
    height={size}
    class="media-canvas"
    class:loaded={hasFrameDrawn}
    style="aspect-ratio: 1 / 1;"
    aria-label={alt}
  ></canvas>
</div>

<style>
  .media-canvas-wrapper {
    position: relative;
    aspect-ratio: 1 / 1;
    width: 100%;
    height: 100%;
    border-radius: inherit;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    max-width: 100%;
    max-height: 100%;
  }

  .media-poster-underlay {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    aspect-ratio: 1 / 1;
    border-radius: inherit;
    object-fit: cover;
    z-index: 0;
  }

  .media-canvas {
    position: relative;
    z-index: 1;
    width: 100%;
    height: 100%;
    aspect-ratio: 1 / 1;
    display: block;
    border-radius: inherit;
    object-fit: cover;
    opacity: 0;
    transition: opacity 0.15s ease-out;
  }

  .media-canvas.loaded {
    opacity: 1;
  }

  .media-shimmer-placeholder {
    width: 100%;
    height: 100%;
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: linear-gradient(
      90deg,
      rgba(255, 255, 255, 0.04) 0%,
      rgba(255, 255, 255, 0.12) 35%,
      rgba(79, 195, 247, 0.16) 50%,
      rgba(255, 255, 255, 0.12) 65%,
      rgba(255, 255, 255, 0.04) 100%
    );
    background-size: 200% 100%;
    animation: mediaShimmer 1.6s infinite linear;
    pointer-events: none;
    z-index: 1;
  }

  @keyframes mediaShimmer {
    0% {
      background-position: 200% 0;
    }
    100% {
      background-position: -200% 0;
    }
  }
</style>
