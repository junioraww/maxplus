<script>
  import { onMount, onDestroy } from "svelte";
  import { browser } from "$app/environment";
  import { activeThemeId } from "$lib/stores/theme";

  export let height = 10;
  export let overlay = false;

  let hostEl;
  let canvasEl;
  let ctx = null;
  let width = 0;
  let dpr = 1;
  let rafId = null;
  let lastDrawTs = 0;
  let resizeObserver = null;

  let colors = {
    wire: "rgba(255, 255, 255, 0.22)",
    warm: "#ffe8a3",
    cool: "#9bd6ff",
  };

  function readColors() {
    if (!browser) return;
    const styles = getComputedStyle(document.documentElement);
    const pick = (k, fb) => styles.getPropertyValue(k)?.trim() || fb;
    colors = {
      wire: pick("--snow-garland-wire", "rgba(255, 255, 255, 0.22)"),
      warm: pick("--snow-garland-warm", "#ffe8a3"),
      cool: pick("--snow-garland-cool", "#9bd6ff"),
    };
  }

  $: if (browser && $activeThemeId) {
    readColors();
  }

  function updateSize() {
    if (!hostEl || !canvasEl) return;
    const rect = hostEl.getBoundingClientRect();
    const nextW = Math.max(1, Math.floor(rect.width));
    if (nextW === width && ctx) return;
    width = nextW;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvasEl.width = Math.floor(width * dpr);
    canvasEl.height = Math.floor(height * dpr);
    ctx = canvasEl.getContext("2d");
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    draw(performance.now());
  }

  function draw(now) {
    if (!ctx || width <= 0) return;
    ctx.clearRect(0, 0, width, height);

    const scallopSpan = 64;
    const scallops = Math.max(3, Math.round(width / scallopSpan));
    const stepX = width / scallops;
    const sagY = height - 3;

    ctx.strokeStyle = colors.wire;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 1.5);
    for (let i = 0; i < scallops; i++) {
      const x0 = i * stepX;
      const x1 = (i + 1) * stepX;
      const mx = (x0 + x1) * 0.5;
      ctx.quadraticCurveTo(mx, sagY, x1, 1.5);
    }
    ctx.stroke();

    const bulbCount = scallops * 2;
    const bulbStep = width / bulbCount;
    const t = now * 0.0022;

    for (let i = 0; i < bulbCount; i++) {
      const bx = (i + 0.5) * bulbStep;
      const localU = (bx % stepX) / stepX;
      const wireY = 1.5 * (1 - localU) * (1 - localU) + 2 * sagY * (1 - localU) * localU * 0.5 + 1.5 * localU * localU;
      const curveY = (1 - localU) * (1 - localU) * 1.5 + 2 * (1 - localU) * localU * sagY + localU * localU * 1.5;
      const by = Math.min(height - 2.5, (wireY + curveY) * 0.5 + 1.5);

      const pulse = 0.62 + 0.38 * Math.sin(t + i * 1.35);
      const col = i % 2 === 0 ? colors.warm : colors.cool;

      ctx.globalAlpha = pulse * 0.28;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(bx, by, 3.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = pulse;
      ctx.beginPath();
      ctx.arc(bx, by, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function step(now) {
    rafId = requestAnimationFrame(step);
    if (typeof document !== "undefined" && document.hidden) return;
    if (now - lastDrawTs < 66) return;
    lastDrawTs = now;
    draw(now);
  }

  onMount(() => {
    if (!browser) return;
    readColors();
    updateSize();
    if (typeof ResizeObserver !== "undefined" && hostEl) {
      resizeObserver = new ResizeObserver(() => updateSize());
      resizeObserver.observe(hostEl);
    }
    rafId = requestAnimationFrame(step);
  });

  onDestroy(() => {
    if (!browser) return;
    if (rafId !== null) cancelAnimationFrame(rafId);
    if (resizeObserver) resizeObserver.disconnect();
  });
</script>

{#if overlay}
  <div class="seasonal-garland-overlay" aria-hidden="true">
    <div bind:this={hostEl} class="seasonal-garland-strip" style="height: {height}px;">
      <canvas bind:this={canvasEl} class="seasonal-garland-canvas"></canvas>
    </div>
  </div>
{:else}
  <div bind:this={hostEl} class="seasonal-garland-strip" style="height: {height}px;" aria-hidden="true">
    <canvas bind:this={canvasEl} class="seasonal-garland-canvas"></canvas>
  </div>
{/if}

<style>
  .seasonal-garland-overlay {
    position: relative;
    width: 100%;
    height: 0;
    flex-shrink: 0;
    overflow: visible;
    pointer-events: none;
    z-index: var(--z-header, 4);
  }

  .seasonal-garland-overlay > .seasonal-garland-strip {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
  }

  .seasonal-garland-strip {
    width: 100%;
    flex-shrink: 0;
    background: transparent;
    pointer-events: none;
    overflow: hidden;
  }

  .seasonal-garland-canvas {
    display: block;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
</style>
