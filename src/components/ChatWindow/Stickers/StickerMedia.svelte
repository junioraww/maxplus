<script context="module">
  import { getAssetUrl, getProxiedMediaUrl } from "$lib/utils/images";

  /** @param {string} targetUrl */
  async function resolveLottieFetchUrl(targetUrl) {
    if (!targetUrl) return null;
    if (targetUrl.startsWith("http://") || targetUrl.startsWith("https://")) {
      const cached = await getAssetUrl(targetUrl).catch(() => null);
      return cached || getProxiedMediaUrl(targetUrl);
    }
    return targetUrl;
  }

  const lottieDataCache = new Map();
  const lottieInflight = new Map();
  const MAX_LOTTIE_CACHE = 50;

  /** @type {IntersectionObserver | null} */
  let sharedMediaObserver = null;
  const mediaCallbacks = new Map();

  function getMediaObserver() {
    if (!sharedMediaObserver && typeof IntersectionObserver !== "undefined") {
      sharedMediaObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const cb = mediaCallbacks.get(entry.target);
            if (cb) cb(entry);
          }
        },
        {
          rootMargin: "80px 0px",
          threshold: 0.01,
        }
      );
    }
    return sharedMediaObserver;
  }

  /** @param {Element} el @param {(entry: {isIntersecting: boolean}) => void} cb */
  function observeMedia(el, cb) {
    const obs = getMediaObserver();
    if (!obs) {
      cb({ isIntersecting: true });
      return () => {};
    }
    mediaCallbacks.set(el, cb);
    obs.observe(el);
    return () => {
      mediaCallbacks.delete(el);
      obs.unobserve(el);
    };
  }

  /** @param {string} targetUrl */
  async function fetchLottieJson(targetUrl) {
    if (!targetUrl) return null;
    if (lottieDataCache.has(targetUrl)) {
      return lottieDataCache.get(targetUrl);
    }
    if (lottieInflight.has(targetUrl)) {
      return lottieInflight.get(targetUrl);
    }
    const promise = (async () => {
      try {
        const resolvedUrl = await resolveLottieFetchUrl(targetUrl);
        if (!resolvedUrl) return null;
        const res = await fetch(resolvedUrl);
        if (!res.ok) return null;
        const parsed = await res.json();
        if (lottieDataCache.size >= MAX_LOTTIE_CACHE) {
          const firstKey = lottieDataCache.keys().next().value;
          lottieDataCache.delete(firstKey);
        }
        lottieDataCache.set(targetUrl, parsed);
        return parsed;
      } catch (e) {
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
  import { onMount, onDestroy, tick } from "svelte";

  export let url = "";
  /** @type {string | null} */
  export let lottieUrl = null;
  export let size = 120;
  export let autoplay = true;
  export let loop = true;
  export let alt = "Sticker";

  /** @type {HTMLDivElement} */
  let rootEl;
  /** @type {HTMLDivElement} */
  let containerEl;
  /** @type {import("lottie-web").AnimationItem | null} */
  let anim = null;
  let isVisible = false;
  let hasStartedLoading = false;
  let loading = true;
  let loadError = false;
  /** @type {string | null} */
  let resolvedStaticUrl = null;
  /** @type {(() => void) | null} */
  let unobserve = null;
  let destroyed = false;
  let generation = 0;

  $: resetMedia(url, lottieUrl, autoplay);

  /** @param {string} _url @param {string | null} _animation @param {boolean} _autoplay */
  function resetMedia(_url, _animation, _autoplay) {
    generation++;
    anim?.destroy();
    anim = null;
    resolvedStaticUrl = null;
    hasStartedLoading = false;
    loading = true;
    loadError = false;
    if (isVisible) loadMedia();
  }

  /** @param {number} request */
  async function loadStaticImage(request) {
    const src = url;
    const asset = await getAssetUrl(src).catch(() => null);
    if (request !== generation || destroyed) return;
    resolvedStaticUrl = asset || getProxiedMediaUrl(src) || null;
    if (!lottieUrl || !autoplay || loadError) loading = false;
  }

  /** @param {string} src @param {number} request */
  async function loadLottieAnimation(src, request) {
    const isCurrent = () => !destroyed && request === generation;
    const fail = () => {
      if (!isCurrent()) return;
      loadError = true;
      loading = false;
      anim?.destroy();
      anim = null;
    };
    try {
      const [data, { default: lottie }] = await Promise.all([
        fetchLottieJson(src),
        import("lottie-web/build/player/lottie_light_canvas"),
      ]);
      if (!data) return fail();
      await tick();
      if (!isCurrent() || !containerEl) return;

      anim = lottie.loadAnimation({
        container: containerEl,
        renderer: "canvas",
        loop,
        autoplay: autoplay && isVisible,
        animationData: typeof structuredClone === "function" ? structuredClone(data) : JSON.parse(JSON.stringify(data)),
        rendererSettings: { preserveAspectRatio: "xMidYMid meet", clearCanvas: true },
      });
      anim.addEventListener("DOMLoaded", () => {
        if (isCurrent()) loading = false;
      });
      anim.addEventListener("data_failed", fail);
    } catch {
      fail();
    }
  }

  function loadMedia() {
    if (destroyed) return;
    hasStartedLoading = true;
    if (url) loadStaticImage(generation);
    if (lottieUrl && (autoplay || !url)) {
      loadLottieAnimation(lottieUrl, generation);
    } else if (!url) {
      loading = false;
    }
  }

  onMount(() => {
    if (rootEl) {
      unobserve = observeMedia(rootEl, (entry) => {
        if (entry.isIntersecting) {
          isVisible = true;
          if (!hasStartedLoading) {
            loadMedia();
          } else if (anim && anim.isPaused && autoplay) {
            anim.play();
          }
        } else {
          isVisible = false;
          if (anim && !anim.isPaused) {
            anim.pause();
          }
        }
      });
    }
  });

  onDestroy(() => {
    destroyed = true;
    if (unobserve) {
      unobserve();
      unobserve = null;
    }
    if (anim) {
      anim.destroy();
      anim = null;
    }
  });
</script>

<div
  bind:this={rootEl}
  class="sticker-media"
  style="width: {typeof size === 'number' ? `${size}px` : size}; height: {typeof size === 'number' ? `${size}px` : size};"
>
  {#if hasStartedLoading && lottieUrl && !loadError && (autoplay || !url)}
    <div
      bind:this={containerEl}
      class="lottie-container"
      class:hidden={loading}
    ></div>
  {/if}

  {#if hasStartedLoading && resolvedStaticUrl && (loading || loadError || !lottieUrl || !autoplay)}
    <img
      src={resolvedStaticUrl}
      {alt}
      class="static-img"
      class:hidden={!loading && Boolean(anim) && !loadError && autoplay}
      on:load={() => { if (!lottieUrl || !autoplay) loading = false; }}
      on:error={() => { if (!lottieUrl || !autoplay) loading = false; }}
    />
  {/if}

  {#if loading && !resolvedStaticUrl}
    <div class="shimmer-placeholder"></div>
  {/if}
</div>

<style>
  .sticker-media {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    user-select: none;
    flex-shrink: 0;
  }

  .lottie-container {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .lottie-container.hidden {
    position: absolute;
    visibility: hidden;
  }

  .static-img.hidden {
    display: none;
  }

  .static-img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    pointer-events: none;
  }

  .shimmer-placeholder {
    width: 80%;
    height: 80%;
    border-radius: 12px;
    background: linear-gradient(
      90deg,
      rgba(255, 255, 255, 0.04) 0%,
      rgba(255, 255, 255, 0.12) 35%,
      rgba(79, 195, 247, 0.16) 50%,
      rgba(255, 255, 255, 0.12) 65%,
      rgba(255, 255, 255, 0.04) 100%
    );
    background-size: 200% 100%;
    animation: shimmer 1.6s infinite linear;
  }

  @keyframes shimmer {
    0% {
      background-position: 200% 0;
    }
    100% {
      background-position: -200% 0;
    }
  }
</style>
