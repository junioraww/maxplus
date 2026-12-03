<script>
  import { onMount, onDestroy } from "svelte";
  import { convertFileSrc, invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { activeThemeId } from "$lib/stores/theme";
  import { clientSettings } from "$lib/stores/clientSettings";
  import {
    chatBackgroundsStore,
    getChatBgTheme,
    initChatBackgrounds,
    resolveChatBackground,
  } from "$lib/stores/chatBackgrounds";

  export let chatId = null;
  export let overrideBg = null;

  let containerEl;
  let offsetX = 0;
  let offsetY = 0;
  let targetX = 0;
  let targetY = 0;
  let rafId = null;
  let baseBeta = null;
  let baseGamma = null;
  let baseNativeX = null;
  let baseNativeY = null;
  let hasGyro = false;
  let hasNativeTilt = false;
  let unlistenNativeTilt = null;

  onMount(() => {
    initChatBackgrounds();
  });

  $: resolvedBg = overrideBg || resolveChatBackground($chatBackgroundsStore, chatId);
  $: isLight = $activeThemeId === "light";
  $: themeObj = resolvedBg?.kind === "theme" ? getChatBgTheme(resolvedBg.themeId) : null;
  $: palette = themeObj ? (isLight ? themeObj.light : themeObj.dark) : null;

  $: imageUrl = (() => {
    if (resolvedBg?.kind !== "image") return null;
    if (resolvedBg.previewSrc) return resolvedBg.previewSrc;
    const p = resolvedBg.blur > 0 && resolvedBg.blurPath ? resolvedBg.blurPath : resolvedBg.origPath;
    if (!p) return null;
    try {
      return typeof convertFileSrc === "function" ? convertFileSrc(p) : p;
    } catch {
      return p;
    }
  })();

  $: parallaxActive =
    resolvedBg?.kind === "image" &&
    Boolean(resolvedBg.parallax) &&
    !$clientSettings.reducedMotion &&
    $clientSettings.animationsEnabled !== false;

  const MAX_SHIFT = 16;
  const PARALLAX_SCALE = 1.12;

  function stepRaf() {
    if (!parallaxActive) {
      offsetX = 0;
      offsetY = 0;
      rafId = null;
      return;
    }
    offsetX += (targetX - offsetX) * 0.22;
    offsetY += (targetY - offsetY) * 0.22;
    if (Math.abs(targetX - offsetX) > 0.05 || Math.abs(targetY - offsetY) > 0.05) {
      rafId = requestAnimationFrame(stepRaf);
    } else {
      offsetX = targetX;
      offsetY = targetY;
      rafId = null;
    }
  }

  function scheduleRaf() {
    if (!rafId && parallaxActive && typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(stepRaf);
    }
  }

  function handlePointerMove(e) {
    if (!parallaxActive || hasGyro) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    const nx = ((e.clientX / w) - 0.5) * 2;
    const ny = ((e.clientY / h) - 0.5) * 2;
    targetX = Math.max(-1, Math.min(1, -nx)) * MAX_SHIFT;
    targetY = Math.max(-1, Math.min(1, -ny)) * MAX_SHIFT;
    scheduleRaf();
  }

  function handlePointerLeave() {
    if (!parallaxActive || hasGyro) return;
    targetX = 0;
    targetY = 0;
    scheduleRaf();
  }

  function handleNativeTilt(payload) {
    if (!parallaxActive) return;
    const rawX = Number(payload?.x);
    const rawY = Number(payload?.y);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return;
    hasNativeTilt = true;
    hasGyro = true;

    if (baseNativeX === null || baseNativeY === null) {
      baseNativeX = rawX;
      baseNativeY = rawY;
    } else {
      baseNativeX += (rawX - baseNativeX) * 0.0025;
      baseNativeY += (rawY - baseNativeY) * 0.0025;
    }
    const dx = Math.max(-1, Math.min(1, (rawX - baseNativeX) * 2.2));
    const dy = Math.max(-1, Math.min(1, (rawY - baseNativeY) * 2.2));
    targetX = dx * MAX_SHIFT;
    targetY = dy * MAX_SHIFT;
    scheduleRaf();
  }

  function handleDeviceOrientation(e) {
    if (!parallaxActive || hasNativeTilt) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (e.beta == null || e.gamma == null) return;
    hasGyro = true;

    if (baseBeta === null || baseGamma === null) {
      baseBeta = e.beta;
      baseGamma = e.gamma;
    } else {
      baseBeta += (e.beta - baseBeta) * 0.0025;
      baseGamma += (e.gamma - baseGamma) * 0.0025;
    }

    const dGamma = Math.max(-25, Math.min(25, e.gamma - baseGamma)) / 25;
    const dBeta = Math.max(-25, Math.min(25, e.beta - baseBeta)) / 25;
    targetX = -dGamma * MAX_SHIFT;
    targetY = -dBeta * MAX_SHIFT;
    scheduleRaf();
  }

  function handleVisibilityChange() {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      baseBeta = null;
      baseGamma = null;
    }
  }

  let listenersAttached = false;
  async function attachListeners() {
    if (listenersAttached || typeof window === "undefined") return;
    listenersAttached = true;
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerleave", handlePointerLeave, { passive: true });
    window.addEventListener("deviceorientation", handleDeviceOrientation, { passive: true });
    document.addEventListener("visibilitychange", handleVisibilityChange);

    try {
      const started = await invoke("chat_wallpaper_motion_start");
      if (started && listenersAttached) {
        unlistenNativeTilt = await listen("wallpaper-tilt", (ev) => {
          handleNativeTilt(ev.payload);
        });
      }
    } catch {}
  }

  function detachListeners() {
    if (!listenersAttached || typeof window === "undefined") return;
    listenersAttached = false;
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerleave", handlePointerLeave);
    window.removeEventListener("deviceorientation", handleDeviceOrientation);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    if (unlistenNativeTilt) {
      try { unlistenNativeTilt(); } catch {}
      unlistenNativeTilt = null;
    }
    invoke("chat_wallpaper_motion_stop").catch(() => {});
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    offsetX = 0;
    offsetY = 0;
    targetX = 0;
    targetY = 0;
    baseBeta = null;
    baseGamma = null;
    baseNativeX = null;
    baseNativeY = null;
    hasNativeTilt = false;
  }

  $: if (parallaxActive) {
    attachListeners();
  } else {
    detachListeners();
  }

  onDestroy(() => {
    detachListeners();
  });

  $: imgPosX = `${50 + (Number(resolvedBg?.offsetX) || 0) * 50}%`;
  $: imgPosY = `${50 + (Number(resolvedBg?.offsetY) || 0) * 50}%`;
  $: dimOpacity = Math.max(0, Math.min(0.85, Number(resolvedBg?.dim) || 0));
  $: imgTransform = parallaxActive
    ? `translate3d(${offsetX.toFixed(1)}px, ${offsetY.toFixed(1)}px, 0) scale(${PARALLAX_SCALE})`
    : "translate3d(0, 0, 0) scale(1)";
</script>

<div class="chat-bg-layer" bind:this={containerEl} aria-hidden="true">
  {#if resolvedBg?.kind === "image" && imageUrl}
    <img
      src={imageUrl}
      alt=""
      class="chat-bg-img"
      draggable="false"
      style="object-position: {imgPosX} {imgPosY}; transform: {imgTransform};"
    />
    {#if dimOpacity > 0.005}
      <div class="chat-bg-dim" style="background: rgba(0, 0, 0, {dimOpacity});"></div>
    {/if}
  {:else if palette}
    <div class="chat-bg-gradient" style="background: {palette.gradient};"></div>
    {#if palette.radial && palette.radial !== "none"}
      <div class="chat-bg-radial" style="background: {palette.radial};"></div>
    {/if}
    {#if themeObj?.pattern}
      <div
        class="chat-bg-pattern"
        style="
          background: {palette.patternBg};
          -webkit-mask-image: url('{themeObj.pattern}');
          mask-image: url('{themeObj.pattern}');
        "
      ></div>
    {/if}
  {/if}
</div>

<style>
  .chat-bg-layer {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
    z-index: -1;
  }

  .chat-bg-gradient,
  .chat-bg-radial,
  .chat-bg-dim {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .chat-bg-pattern {
    position: absolute;
    inset: 0;
    pointer-events: none;
    -webkit-mask-repeat: repeat;
    mask-repeat: repeat;
    -webkit-mask-size: 280px 280px;
    mask-size: 280px 280px;
  }

  .chat-bg-img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    will-change: transform;
    user-select: none;
    pointer-events: none;
  }
</style>
