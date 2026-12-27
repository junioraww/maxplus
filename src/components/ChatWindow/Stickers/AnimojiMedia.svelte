<script context="module">
  const lottieDataCache = new Map();
  const lottieInflight = new Map();
  const MAX_LOTTIE_CACHE = 80;

  const bakedFrameCache = new Map();
  const bakedInflight = new Map();
  const MAX_BAKED_CACHE = 32;
  const BAKE_FPS = 60;
  const BAKE_MAX_FRAMES = 60;
  const BAKE_FRAMES_PER_RAF = 4;

  const activeBlitters = new Set();
  let blitRafId = 0;
  let isPageHidden = typeof document !== "undefined" ? Boolean(document.hidden) : false;
  const visibilityListeners = new Set();

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      isPageHidden = Boolean(document.hidden);
      if (!isPageHidden) {
        if (activeBlitters.size > 0 && !blitRafId) {
          blitRafId = requestAnimationFrame(runBlitLoop);
        }
      } else if (blitRafId) {
        cancelAnimationFrame(blitRafId);
        blitRafId = 0;
      }
      for (const cb of visibilityListeners) {
        cb(isPageHidden);
      }
    });
  }

  function runBlitLoop(now) {
    blitRafId = 0;
    if (isPageHidden || activeBlitters.size === 0) return;
    for (const b of activeBlitters) {
      const entry = b.entry;
      const len = entry.frames.length;
      if (!len) continue;
      const idx = entry.durationMs > 0
        ? Math.floor(((now % entry.durationMs) / entry.durationMs) * len) % len
        : 0;
      if (idx !== b.lastIdx) {
        b.lastIdx = idx;
        b.ctx.clearRect(0, 0, b.px, b.px);
        b.ctx.drawImage(entry.frames[idx], 0, 0, b.px, b.px);
      }
    }
    if (activeBlitters.size > 0 && !isPageHidden) {
      blitRafId = requestAnimationFrame(runBlitLoop);
    }
  }

  function registerBlitter(blitter) {
    activeBlitters.add(blitter);
    if (!isPageHidden && !blitRafId && typeof requestAnimationFrame !== "undefined") {
      blitRafId = requestAnimationFrame(runBlitLoop);
    }
  }

  function unregisterBlitter(blitter) {
    activeBlitters.delete(blitter);
    if (activeBlitters.size === 0 && blitRafId) {
      cancelAnimationFrame(blitRafId);
      blitRafId = 0;
    }
  }

  async function bakeLottieFrames(targetUrl, bakePx, jsonData, lottieLib) {
    const key = `${targetUrl}@${bakePx}`;
    if (bakedFrameCache.has(key)) {
      const existing = bakedFrameCache.get(key);
      bakedFrameCache.delete(key);
      bakedFrameCache.set(key, existing);
      return existing;
    }
    if (bakedInflight.has(key)) {
      return bakedInflight.get(key);
    }

    const promise = (async () => {
      if (typeof document === "undefined") return null;
      const scratch = document.createElement("div");
      scratch.style.cssText = `position:fixed;left:-9999px;top:-9999px;width:${bakePx}px;height:${bakePx}px;pointer-events:none;visibility:hidden;`;
      document.body.appendChild(scratch);
      let scratchAnim = null;
      try {
        const animationData =
          typeof structuredClone === "function"
            ? structuredClone(jsonData)
            : JSON.parse(JSON.stringify(jsonData));
        scratchAnim = lottieLib.loadAnimation({
          container: scratch,
          renderer: "canvas",
          loop: false,
          autoplay: false,
          animationData,
          rendererSettings: {
            preserveAspectRatio: "xMidYMid meet",
            clearCanvas: true,
            dpr: 1,
          },
        });
        const srcCanvas = scratch.querySelector("canvas");
        const totalFrames = scratchAnim.totalFrames || 0;
        const nativeFps = scratchAnim.frameRate || 30;
        if (!srcCanvas || totalFrames <= 0) {
          return null;
        }
        const targetFps = Math.min(nativeFps, BAKE_FPS);
        let step = Math.max(1, nativeFps / targetFps);
        if (totalFrames / step > BAKE_MAX_FRAMES) {
          step = totalFrames / BAKE_MAX_FRAMES;
        }
        const samplePoints = [];
        for (let f = 0; f < totalFrames; f += step) {
          samplePoints.push(f);
        }
        if (samplePoints.length === 0) samplePoints.push(0);

        const frames = [];
        for (let i = 0; i < samplePoints.length; i += BAKE_FRAMES_PER_RAF) {
          const end = Math.min(samplePoints.length, i + BAKE_FRAMES_PER_RAF);
          for (let j = i; j < end; j++) {
            scratchAnim.goToAndStop(samplePoints[j], true);
            const fc = document.createElement("canvas");
            fc.width = bakePx;
            fc.height = bakePx;
            const fctx = fc.getContext("2d");
            if (!fctx) return null;
            fctx.drawImage(srcCanvas, 0, 0, bakePx, bakePx);
            frames.push(fc);
          }
          if (end < samplePoints.length && typeof requestAnimationFrame !== "undefined") {
            await new Promise((r) => requestAnimationFrame(r));
          }
        }

        const durationMs = Math.max(200, (totalFrames / nativeFps) * 1000);
        const entry = { frames, fps: targetFps, durationMs };
        if (bakedFrameCache.size >= MAX_BAKED_CACHE) {
          const oldest = bakedFrameCache.keys().next().value;
          bakedFrameCache.delete(oldest);
        }
        bakedFrameCache.set(key, entry);
        return entry;
      } catch (err) {
        console.warn("[AnimojiMedia] bake error:", targetUrl, err);
        return null;
      } finally {
        if (scratchAnim) {
          try {
            scratchAnim.destroy();
          } catch {}
        }
        if (scratch.parentNode) {
          scratch.parentNode.removeChild(scratch);
        }
      }
    })();

    bakedInflight.set(key, promise);
    promise.finally(() => {
      if (bakedInflight.get(key) === promise) {
        bakedInflight.delete(key);
      }
    });
    return promise;
  }

  let sharedObserver = null;
  const observerCallbacks = new Map();

  const MAX_BUDGETED_LOTTIE = 16;
  let activeBudgetedCount = 0;
  const budgetWaiters = [];

  function tryAcquireBudget(onGrant) {
    if (activeBudgetedCount < MAX_BUDGETED_LOTTIE) {
      activeBudgetedCount += 1;
      return true;
    }
    if (!budgetWaiters.includes(onGrant)) {
      budgetWaiters.push(onGrant);
    }
    return false;
  }

  function releaseBudget(onGrant) {
    const idx = budgetWaiters.indexOf(onGrant);
    if (idx !== -1) {
      budgetWaiters.splice(idx, 1);
    }
  }

  function decrementBudget() {
    if (activeBudgetedCount > 0) {
      activeBudgetedCount -= 1;
    }
    while (activeBudgetedCount < MAX_BUDGETED_LOTTIE && budgetWaiters.length > 0) {
      const next = budgetWaiters.shift();
      if (next) next();
    }
  }

  const initQueue = [];
  let initRafId = 0;
  const MAX_INITS_PER_FRAME = 3;

  function flushInitQueue() {
    initRafId = 0;
    let count = 0;
    while (count < MAX_INITS_PER_FRAME && initQueue.length > 0) {
      const run = initQueue.shift();
      if (run) {
        count += 1;
        run();
      }
    }
    if (initQueue.length > 0 && typeof requestAnimationFrame !== "undefined") {
      initRafId = requestAnimationFrame(flushInitQueue);
    }
  }

  function waitInitSlot() {
    if (typeof requestAnimationFrame === "undefined") {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      initQueue.push(resolve);
      if (!initRafId) {
        initRafId = requestAnimationFrame(flushInitQueue);
      }
    });
  }

  function getObserver() {
    if (!sharedObserver && typeof IntersectionObserver !== "undefined") {
      sharedObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const cb = observerCallbacks.get(entry.target);
            if (cb) cb(entry);
          }
        },
        {
          rootMargin: "12px 0px",
          threshold: 0.05,
        }
      );
    }
    return sharedObserver;
  }

  function observeElement(el, cb) {
    const obs = getObserver();
    if (!obs) {
      cb({ isIntersecting: true });
      return () => {};
    }
    observerCallbacks.set(el, cb);
    obs.observe(el);
    return () => {
      observerCallbacks.delete(el);
      obs.unobserve(el);
    };
  }

  async function resolveFetchUrl(targetUrl, getAssetUrl, getProxiedMediaUrl) {
    if (!targetUrl) return null;
    if (targetUrl.startsWith("http://") || targetUrl.startsWith("https://")) {
      const cached = await getAssetUrl(targetUrl).catch(() => null);
      return cached || getProxiedMediaUrl(targetUrl);
    }
    return targetUrl;
  }

  async function parseLottieResponse(res) {
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      if (typeof DecompressionStream !== "undefined") {
        const ds = new DecompressionStream("gzip");
        const decompressed = new Response(new Blob([bytes]).stream().pipeThrough(ds));
        const text = await decompressed.text();
        return JSON.parse(text);
      }
      throw new Error("Gzipped Lottie (.tgs) is not supported in this WebView");
    }
    const text = new TextDecoder("utf-8").decode(bytes);
    return JSON.parse(text);
  }

  async function fetchLottieJson(targetUrl, getAssetUrl, getProxiedMediaUrl) {
    if (!targetUrl) return null;
    if (lottieDataCache.has(targetUrl)) {
      return lottieDataCache.get(targetUrl);
    }
    if (lottieInflight.has(targetUrl)) {
      return lottieInflight.get(targetUrl);
    }
    const promise = (async () => {
      try {
        const resolved = await resolveFetchUrl(targetUrl, getAssetUrl, getProxiedMediaUrl);
        if (!resolved) return null;
        const res = await fetch(resolved);
        if (!res.ok) {
          console.warn("[AnimojiMedia] Lottie HTTP", res.status, targetUrl);
          return null;
        }
        const parsed = await parseLottieResponse(res);
        if (lottieDataCache.size >= MAX_LOTTIE_CACHE) {
          const oldest = lottieDataCache.keys().next().value;
          lottieDataCache.delete(oldest);
        }
        lottieDataCache.set(targetUrl, parsed);
        return parsed;
      } catch (err) {
        console.warn("[AnimojiMedia] Lottie fetch/parse error:", targetUrl, err);
        return null;
      } finally {
        lottieInflight.delete(targetUrl);
      }
    })();
    lottieInflight.set(targetUrl, promise);
    return promise;
  }
</script>

<script>
  import { onMount, onDestroy, tick, createEventDispatcher } from "svelte";
  import lottie from "lottie-web/build/player/lottie_light_canvas";
  import { getAssetUrl, getProxiedMediaUrl } from "$lib/utils/images";
  import { animojisById, queueMissingAnimojiId } from "$lib/stores/animoji";
  import { clientSettings } from "$lib/stores/clientSettings";

  const dispatch = createEventDispatcher();

  export let animojiId = null;
  export let emoji = "";
  export let lottieUrl = null;
  export let iconUrl = null;
  export let size = null;
  export let inline = false;
  export let autoplay = true;
  export let loop = true;
  export let playTrigger = 0;
  export let startedAt = 0;
  export let paused = false;
  export let budgeted = false;

  let rootEl;
  let canvasContainer;
  let anim = null;
  let isVisible = false;
  let lottieFailed = false;
  let lottieReady = false;
  let staticSrc = null;
  let staticFailed = false;
  let unobserve = null;
  let lastTrigger = 0;
  let retryTrigger = 0;
  let loadedRenderKey = null;
  let prevLottieUrl = null;
  let oneShotActive = false;
  let initSeq = 0;
  let hasBudgetSlot = false;
  let activeBlitter = null;
  let pageHidden = isPageHidden;

  function onBudgetGranted() {
    if (!isVisible || !wantsPlayback || !effectiveLottieUrl || anim || hasBudgetSlot) {
      return;
    }
    if (tryAcquireBudget(onBudgetGranted)) {
      hasBudgetSlot = true;
      initLottie(effectiveLottieUrl);
    }
  }

  $: animojiEnabled = Boolean($clientSettings.animojiEnabled);
  $: storeEntry = animojiId != null ? $animojisById.get(Number(animojiId)) || null : null;
  $: if (animojiEnabled && animojiId != null && !storeEntry) {
    queueMissingAnimojiId(animojiId);
  }

  $: effectiveLottieUrl = lottieUrl || storeEntry?.lottieUrl || null;
  $: effectiveIconUrl = iconUrl || storeEntry?.iconUrl || null;
  $: effectiveEmoji = emoji || storeEntry?.emoji || "";

  $: if (effectiveLottieUrl !== prevLottieUrl) {
    prevLottieUrl = effectiveLottieUrl;
    lottieFailed = false;
  }

  $: animationsAllowed =
    animojiEnabled &&
    Boolean($clientSettings.animationsEnabled) &&
    !$clientSettings.reducedMotion;

  $: if (playTrigger > retryTrigger) {
    retryTrigger = playTrigger;
    if (lottieFailed) {
      lottieFailed = false;
    }
  }

  $: if (!autoplay && playTrigger > lastTrigger) {
    if (!loop) {
      oneShotActive = true;
    }
  }

  $: shouldAnimate = animationsAllowed && Boolean(effectiveLottieUrl) && !lottieFailed;
  $: wantsPlayback = shouldAnimate && (autoplay || (loop ? playTrigger > 0 : oneShotActive));
  $: showCanvas = wantsPlayback && lottieReady;

  $: if (isVisible && animojiEnabled && effectiveIconUrl) {
    resolveStatic(effectiveIconUrl);
  } else if (!animojiEnabled || !effectiveIconUrl) {
    staticSrc = null;
  }

  async function resolveStatic(url) {
    staticFailed = false;
    staticSrc = null;
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      if (animojiEnabled && url === effectiveIconUrl) {
        staticSrc = url;
      }
      return;
    }
    const cached = await getAssetUrl(url).catch(() => null);
    if (!animojiEnabled || url !== effectiveIconUrl) return;
    staticSrc = cached || getProxiedMediaUrl(url);
  }

  function destroyAnim() {
    initSeq += 1;
    releaseBudget(onBudgetGranted);
    if (hasBudgetSlot) {
      hasBudgetSlot = false;
      decrementBudget();
    }
    if (activeBlitter) {
      unregisterBlitter(activeBlitter);
      activeBlitter = null;
      if (canvasContainer) {
        canvasContainer.innerHTML = "";
      }
    }
    if (anim) {
      try {
        anim.destroy();
      } catch {}
      anim = null;
    }
    lottieReady = false;
    loadedRenderKey = null;
  }

  async function initLottie(targetUrl, renderKey) {
    if (!targetUrl || !shouldAnimate || !isVisible) return;
    if ((anim || activeBlitter) && loadedRenderKey === renderKey) {
      if (anim && autoplay && !paused && !pageHidden) anim.play();
      return;
    }
    if (anim || activeBlitter) {
      destroyAnim();
    }
    const useBakedLoop = Boolean(loop && autoplay && (inline || (typeof size === "number" && size <= 96)));
    if (!useBakedLoop && budgeted && !hasBudgetSlot) {
      if (!tryAcquireBudget(onBudgetGranted)) {
        return;
      }
      hasBudgetSlot = true;
    }

    const seq = ++initSeq;
    const jsonData = await fetchLottieJson(targetUrl, getAssetUrl, getProxiedMediaUrl);
    if (seq !== initSeq) return;
    if (!jsonData) {
      lottieFailed = true;
      oneShotActive = false;
      destroyAnim();
      dispatch("complete");
      return;
    }
    if (!isVisible || !shouldAnimate || !wantsPlayback || targetUrl !== effectiveLottieUrl) return;

    if (useBakedLoop) {
      const bakePx = typeof size === "number" ? Math.max(24, Math.min(96, Math.round(size))) : 28;
      const key = `${targetUrl}@${bakePx}`;
      if (!bakedFrameCache.has(key)) {
        await waitInitSlot();
        if (seq !== initSeq || !isVisible || !shouldAnimate || !wantsPlayback || targetUrl !== effectiveLottieUrl) return;
      }
      const entry = await bakeLottieFrames(targetUrl, bakePx, jsonData, lottie);
      if (seq !== initSeq || !isVisible || !shouldAnimate || !wantsPlayback || targetUrl !== effectiveLottieUrl) return;
      if (entry && entry.frames.length > 0) {
        await tick();
        if (seq !== initSeq || !canvasContainer || !isVisible || !shouldAnimate || !wantsPlayback || targetUrl !== effectiveLottieUrl) {
          return;
        }
        canvasContainer.innerHTML = "";
        const blitCanvas = document.createElement("canvas");
        blitCanvas.width = bakePx;
        blitCanvas.height = bakePx;
        const ctx = blitCanvas.getContext("2d");
        if (ctx) {
          canvasContainer.appendChild(blitCanvas);
          ctx.drawImage(entry.frames[0], 0, 0, bakePx, bakePx);
          activeBlitter = { canvas: blitCanvas, ctx, entry, px: bakePx, lastIdx: 0 };
          if (!paused && !pageHidden) {
            registerBlitter(activeBlitter);
          }
          loadedRenderKey = renderKey;
          lottieReady = true;
          return;
        }
      }
    }

    if (budgeted && !hasBudgetSlot) {
      if (!tryAcquireBudget(onBudgetGranted)) {
        return;
      }
      hasBudgetSlot = true;
    }
    await waitInitSlot();
    if (seq !== initSeq || !isVisible || !shouldAnimate || !wantsPlayback || targetUrl !== effectiveLottieUrl) return;

    await tick();
    if (seq !== initSeq || !canvasContainer || !isVisible || !shouldAnimate || !wantsPlayback || targetUrl !== effectiveLottieUrl) {
      return;
    }
    if (anim) {
      try {
        anim.destroy();
      } catch {}
      anim = null;
    }

    try {
      const animationData =
        typeof structuredClone === "function"
          ? structuredClone(jsonData)
          : JSON.parse(JSON.stringify(jsonData));
      const syncOneShot = startedAt > 0 && !loop;
      const rawDpr = typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1;
      const targetDpr = (inline || (typeof size === "number" && size <= 32))
        ? 1
        : (typeof size === "number" && size <= 40)
          ? Math.min(rawDpr, 1.5)
          : rawDpr;
      anim = lottie.loadAnimation({
        container: canvasContainer,
        renderer: "canvas",
        loop,
        autoplay: Boolean(autoplay && !syncOneShot && !paused && !pageHidden),
        animationData,
        rendererSettings: {
          preserveAspectRatio: "xMidYMid meet",
          clearCanvas: true,
          dpr: targetDpr,
        },
      });
      if (typeof anim.setSubframe === "function") {
        anim.setSubframe(false);
      }
      loadedRenderKey = renderKey;
      lottieReady = true;
      anim.addEventListener("data_failed", () => {
        console.warn("[AnimojiMedia] lottie data_failed:", targetUrl);
        lottieFailed = true;
        oneShotActive = false;
        destroyAnim();
        dispatch("complete");
      });
      anim.addEventListener("complete", () => {
        if (!autoplay && !loop) {
          oneShotActive = false;
        }
        dispatch("complete");
      });
      if (syncOneShot) {
        const totalFrames = anim.totalFrames || 0;
        const frameRate = anim.frameRate || 30;
        const durationMs = totalFrames > 0 ? (totalFrames / frameRate) * 1000 : 0;
        const elapsedMs = Math.max(0, performance.now() - startedAt);
        if (durationMs > 0 && elapsedMs >= durationMs) {
          oneShotActive = false;
          lastTrigger = playTrigger;
          destroyAnim();
          dispatch("complete");
          return;
        }
        const targetFrame = totalFrames > 0
          ? Math.min(totalFrames - 0.01, (elapsedMs / 1000) * frameRate)
          : 0;
        lastTrigger = playTrigger;
        anim.goToAndPlay(targetFrame, true);
      } else if (!autoplay && (playTrigger > lastTrigger || (!loop && oneShotActive))) {
        lastTrigger = playTrigger;
        anim.goToAndPlay(0, true);
      } else if (autoplay && isVisible && !paused) {
        anim.play();
      }
    } catch (err) {
      console.warn("[AnimojiMedia] lottie.loadAnimation error:", targetUrl, err);
      lottieFailed = true;
      oneShotActive = false;
      destroyAnim();
      dispatch("complete");
    }
  }

  $: renderKey = effectiveLottieUrl ? `${effectiveLottieUrl}|${size ?? ""}|${inline ? 1 : 0}` : null;
  $: if (isVisible && wantsPlayback && effectiveLottieUrl) {
    initLottie(effectiveLottieUrl, renderKey);
  } else if ((!wantsPlayback || !isVisible) && (anim || activeBlitter || hasBudgetSlot)) {
    destroyAnim();
  }

  $: if (activeBlitter && autoplay && loop) {
    if (paused || pageHidden || !isVisible) {
      unregisterBlitter(activeBlitter);
    } else {
      registerBlitter(activeBlitter);
    }
  }

  $: if (anim && autoplay && loop) {
    try {
      if (paused || pageHidden) {
        anim.pause();
      } else if (isVisible) {
        anim.play();
      }
    } catch {}
  }

  $: if (anim && playTrigger > lastTrigger) {
    lastTrigger = playTrigger;
    try {
      anim.goToAndPlay(0, true);
    } catch {}
  }

  $: sizeStyle =
    typeof size === "number"
      ? `width: ${size}px; height: ${size}px; font-size: ${Math.round(size * 0.78)}px;`
      : inline
        ? "width: 1.35em; height: 1.35em;"
        : "width: 24px; height: 24px;";

  function onVisChange(hidden) {
    pageHidden = hidden;
  }

  onMount(() => {
    visibilityListeners.add(onVisChange);
    if (rootEl) {
      unobserve = observeElement(rootEl, (entry) => {
        isVisible = entry.isIntersecting;
      });
    }
  });

  onDestroy(() => {
    visibilityListeners.delete(onVisChange);
    if (unobserve) unobserve();
    destroyAnim();
  });
</script>

<span
  bind:this={rootEl}
  class="animoji-media"
  class:is-inline={inline}
  style={sizeStyle}
  aria-label={effectiveEmoji || "Animoji"}
>
  <span
    class="animoji-canvas"
    class:is-hidden={!showCanvas}
    bind:this={canvasContainer}
  ></span>
  {#if !showCanvas && !(animojiEnabled && staticSrc && !staticFailed)}
    {#if effectiveEmoji}
      <span class="animoji-fallback">{effectiveEmoji}</span>
    {/if}
  {:else}
    {#if !showCanvas && animojiEnabled && staticSrc && !staticFailed}
      <img
        class="animoji-static"
        src={staticSrc}
        alt={effectiveEmoji}
        draggable="false"
        on:error={() => (staticFailed = true)}
      />
    {/if}
    {#if effectiveEmoji}
      <span class="animoji-copy-text">{effectiveEmoji}</span>
    {/if}
  {/if}
</span>

<style>
  .animoji-media {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    vertical-align: middle;
    line-height: 1;
    user-select: text;
    -webkit-user-select: text;
  }

  .animoji-copy-text {
    position: absolute;
    inset: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: transparent;
    user-select: text;
    -webkit-user-select: text;
    pointer-events: none;
    overflow: hidden;
    font-size: 1px;
    line-height: 1;
  }

  .animoji-media.is-inline {
    vertical-align: -0.25em;
    margin: 0 0.04em;
  }

  .animoji-canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .animoji-canvas.is-hidden {
    opacity: 0;
  }

  .animoji-canvas :global(canvas) {
    width: 100% !important;
    height: 100% !important;
  }

  .animoji-static {
    width: 100%;
    height: 100%;
    object-fit: contain;
    pointer-events: none;
  }

  .animoji-fallback {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    line-height: 1;
  }
</style>
