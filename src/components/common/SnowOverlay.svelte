<script>
  import { onMount, onDestroy } from "svelte";
  import { browser } from "$app/environment";
  import { activeThemeId } from "$lib/stores/theme";
  import { effectiveSnowConfig } from "$lib/stores/clientSettings";
  import { layerStack } from "$lib/services/layerManager";
  import {
    readSnowThemeTokens,
    createFlakeSprite,
    collectDriftTargets,
    collectBlockTopEdges,
    emitDriftHit,
  } from "$lib/utils/snowEngine";

  export let scope = "everywhere";
  export let paused = false;

  let canvasEl;
  let hostEl;
  let ctx = null;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let rafId = null;
  let frameTimer = null;
  let lastTs = 0;
  let docHidden = false;
  let driftDirty = true;
  let blockDirty = true;

  let sprites = [];
  let flakes = [];
  let settledSpecs = [];
  let driftTargets = [];
  let blockEdges = [];
  let lastDriftSampleTs = 0;
  let lastBlockSampleTs = 0;
  let resizeObserver = null;

  const DRIFT_STICK_CHANCE = 1.0;
  const BLOCK_SETTLE_CHANCE = 0.05;
  const MAX_SETTLED_SPECS = 44;

  $: speedMultiplier = $effectiveSnowConfig.speedMultiplier;
  $: blockSettleEnabled = $effectiveSnowConfig.blockSettleEnabled;
  $: densityFactor = $effectiveSnowConfig.densityFactor;
  $: hasOpaquePortalScreen = $layerStack.some(
    (l) => l.type === "screen" && !l.isClosing && !l.options?.transparent
  );
  $: if (browser && ($layerStack || blockSettleEnabled !== undefined)) {
    driftDirty = true;
    blockDirty = true;
  }

  $: if (browser && width > 0 && height > 0 && densityFactor) {
    syncFlakePool();
  }

  function rebuildSprites() {
    if (!browser) return;
    const tokens = readSnowThemeTokens();
    const radii = [1.4, 2.2, 3.0];
    sprites = radii.map((r) => createFlakeSprite(r, tokens.flakeColor, tokens.flakeGlow));
  }

  $: if (browser && $activeThemeId) {
    rebuildSprites();
  }

  function targetFlakeCount(w, h) {
    const area = Math.max(1, w * h);
    const base = Math.round((area / 24000) * densityFactor);
    return Math.max(12, Math.min(90, base));
  }

  function spawnFlake(randomY = false) {
    const tier = Math.random() < 0.55 ? 0 : Math.random() < 0.8 ? 1 : 2;
    const speedBase = tier === 0 ? 24 : tier === 1 ? 36 : 50;
    const maxStartY = driftTargets.length > 0
      ? Math.max(40, driftTargets[0].top - 10)
      : Math.max(1, height);
    return {
      x: Math.random() * Math.max(1, width),
      y: randomY ? Math.random() * maxStartY : -10 - Math.random() * 20,
      vy: speedBase + Math.random() * 14,
      vx: (Math.random() - 0.5) * 8,
      swayAmp: 7 + Math.random() * 11,
      swayFreq: 0.7 + Math.random() * 0.9,
      phase: Math.random() * Math.PI * 2,
      alpha: tier === 0 ? 0.52 + Math.random() * 0.22 : tier === 1 ? 0.68 + Math.random() * 0.22 : 0.82 + Math.random() * 0.18,
      tier,
      canSettleOnBlock: Math.random() < BLOCK_SETTLE_CHANCE,
    };
  }

  function syncFlakePool() {
    const desired = targetFlakeCount(width, height);
    while (flakes.length < desired) {
      flakes.push(spawnFlake(true));
    }
    if (flakes.length > desired) {
      flakes.length = desired;
    }
  }

  function updateCanvasSize() {
    if (!canvasEl || !hostEl) return;
    const rect = hostEl.getBoundingClientRect();
    width = Math.max(1, Math.floor(rect.width));
    height = Math.max(1, Math.floor(rect.height));
    dpr = 1;

    canvasEl.width = width;
    canvasEl.height = height;
    ctx = canvasEl.getContext("2d");
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    driftDirty = true;
    blockDirty = true;
    lastDriftSampleTs = 0;
    lastBlockSampleTs = 0;
    sampleSurfacesIfNeeded(performance.now());
    syncFlakePool();
  }

  function sampleSurfacesIfNeeded(now) {
    const needDrift = driftDirty || now - lastDriftSampleTs >= 350;
    const needBlocks = blockSettleEnabled && (blockDirty || now - lastBlockSampleTs >= 1500);
    if (!needDrift && !needBlocks) return;

    const containerRect = hostEl?.getBoundingClientRect();
    if (!containerRect) return;
    const root = scope === "chats" ? hostEl?.parentElement : document;

    if (needDrift && now - lastDriftSampleTs >= (driftDirty ? 100 : 350)) {
      lastDriftSampleTs = now;
      driftDirty = false;
      driftTargets = (scope === "everywhere" && hasOpaquePortalScreen)
        ? []
        : collectDriftTargets(root, containerRect);
    }

    if (!blockSettleEnabled) {
      blockDirty = false;
      if (blockEdges.length > 0) blockEdges = [];
      if (settledSpecs.length > 0) settledSpecs = [];
      return;
    }

    if (needBlocks && now - lastBlockSampleTs >= (blockDirty ? 120 : 1500)) {
      lastBlockSampleTs = now;
      blockDirty = false;
      blockEdges = collectBlockTopEdges(root, containerRect);
    }
  }

  function handleScrollFade() {
    driftDirty = true;
    blockDirty = true;
    for (let i = 0; i < settledSpecs.length; i++) {
      settledSpecs[i].life = Math.max(settledSpecs[i].life, settledSpecs[i].maxLife * 0.72);
    }
  }

  function scheduleNextFrame() {
    if (frameTimer !== null || rafId !== null) return;
    frameTimer = setTimeout(() => {
      frameTimer = null;
      rafId = requestAnimationFrame(step);
    }, 36);
  }

  function step(now) {
    rafId = null;
    if (paused || docHidden || !ctx || width <= 0 || height <= 0) {
      lastTs = now;
      scheduleNextFrame();
      return;
    }

    const rawDt = lastTs ? (now - lastTs) / 1000 : 0.016;
    lastTs = now;
    const clampedDt = Math.min(Math.max(rawDt, 0.001), 0.05);

    const visualSpeed = Math.min(speedMultiplier, 8);
    const dt = clampedDt * visualSpeed;
    const depositBoost = speedMultiplier > 8 ? speedMultiplier / 8 : 1;

    sampleSurfacesIfNeeded(now);
    ctx.clearRect(0, 0, width, height);

    const timeSec = now * 0.001 * Math.min(visualSpeed, 4);

    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i];
      const prevY = f.y;
      f.y += f.vy * dt;
      f.x += (f.vx + Math.sin(timeSec * f.swayFreq + f.phase) * f.swayAmp) * dt;

      if (f.x < -12) f.x = width + 10;
      else if (f.x > width + 12) f.x = -10;

      const sprite = sprites[f.tier];
      const hitBottomOffset = sprite ? sprite.height * 0.35 : 2;

      if (driftTargets.length > 0) {
        let hitBoundary = false;
        for (let d = 0; d < driftTargets.length; d++) {
          const target = driftTargets[d];
          if (f.x >= target.left && f.x <= target.right && f.y + hitBottomOffset >= target.top) {
            if (Math.random() < DRIFT_STICK_CHANCE) {
              const amount = (f.tier === 0 ? 0.55 : f.tier === 1 ? 0.85 : 1.15) * depositBoost;
              emitDriftHit(target.id, f.x - target.left, amount);
            }
            flakes[i] = spawnFlake(false);
            hitBoundary = true;
            break;
          }
        }
        if (hitBoundary) continue;
      }

      if (
        blockSettleEnabled &&
        f.canSettleOnBlock &&
        blockEdges.length > 0 &&
        prevY < f.y &&
        settledSpecs.length < MAX_SETTLED_SPECS
      ) {
        let landed = false;
        for (let b = 0; b < blockEdges.length; b++) {
          const edge = blockEdges[b];
          if (prevY <= edge.top + 1 && f.y >= edge.top - 1 && f.x >= edge.left && f.x <= edge.right) {
            settledSpecs.push({
              x: f.x,
              y: edge.top,
              r: f.tier === 0 ? 1.8 : f.tier === 1 ? 2.4 : 3.0,
              life: 0,
              maxLife: 4.5 + Math.random() * 3.5,
            });
            flakes[i] = spawnFlake(false);
            landed = true;
            break;
          }
        }
        if (landed) continue;
      }

      if (f.y > height + 12) {
        flakes[i] = spawnFlake(false);
        continue;
      }

      if (sprite) {
        ctx.globalAlpha = f.alpha;
        ctx.drawImage(sprite, f.x - sprite.width * 0.5, f.y - sprite.height * 0.5);
      }
    }

    if (settledSpecs.length > 0) {
      const specSprite = sprites[1] || sprites[0];
      for (let i = settledSpecs.length - 1; i >= 0; i--) {
        const s = settledSpecs[i];
        s.life += clampedDt * Math.min(visualSpeed, 6);
        if (s.life >= s.maxLife) {
          settledSpecs.splice(i, 1);
          continue;
        }
        const fade = s.life > s.maxLife * 0.6
          ? 1 - (s.life - s.maxLife * 0.6) / (s.maxLife * 0.4)
          : 1;
        if (specSprite) {
          ctx.globalAlpha = 0.85 * Math.max(0, fade);
          ctx.drawImage(specSprite, s.x - s.r * 1.4, s.y - s.r * 0.9, s.r * 2.8, s.r * 1.8);
        }
      }
    }

    ctx.globalAlpha = 1;
    scheduleNextFrame();
  }

  function handleVisibilityChange() {
    docHidden = typeof document !== "undefined" ? document.hidden : false;
    if (!docHidden) lastTs = performance.now();
  }

  onMount(() => {
    if (!browser) return;
    rebuildSprites();
    updateCanvasSize();

    if (typeof ResizeObserver !== "undefined" && hostEl) {
      resizeObserver = new ResizeObserver(() => updateCanvasSize());
      resizeObserver.observe(hostEl);
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("scroll", handleScrollFade, true);
    lastTs = performance.now();
    rafId = requestAnimationFrame(step);
  });

  onDestroy(() => {
    if (!browser) return;
    if (frameTimer !== null) clearTimeout(frameTimer);
    if (rafId !== null) cancelAnimationFrame(rafId);
    if (resizeObserver) resizeObserver.disconnect();
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    window.removeEventListener("scroll", handleScrollFade, true);
  });
</script>

<div
  bind:this={hostEl}
  class="snow-overlay"
  class:scope-global={scope === "everywhere"}
  class:scope-chat={scope === "chats"}
  aria-hidden="true"
>
  <canvas bind:this={canvasEl} class="snow-canvas"></canvas>
</div>

<style>
  .snow-overlay {
    position: fixed;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
  }

  .snow-overlay.scope-global {
    z-index: var(--z-snow-global, 95);
  }

  .snow-overlay.scope-chat {
    position: absolute;
    inset: 0;
    z-index: var(--z-snow-chat, 4);
  }

  .snow-canvas {
    display: block;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
</style>
