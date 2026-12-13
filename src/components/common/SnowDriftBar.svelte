<script>
  import { onMount, onDestroy } from "svelte";
  import { browser } from "$app/environment";
  import { activeThemeId } from "$lib/stores/theme";
  import { readSnowThemeTokens, registerDriftTarget } from "$lib/utils/snowEngine";

  export let surface = "input";
  export let maxHeight = 18;
  export let barHeight = 10;

  const TOP_PAD = 18;
  const SPILL_HEIGHT = 24;
  const BIN_WIDTH = 4;
  const MAX_SLOPE = 1.6;
  const VISIBLE_THRESHOLD = 0.25;

  $: canvasHeight = TOP_PAD + barHeight + SPILL_HEIGHT;

  let containerEl;
  let canvasEl;
  let ctx = null;
  let width = 0;
  let dpr = 1;
  let rafId = null;
  let lastTs = 0;
  let resizeObserver = null;
  let unregisterDrift = null;

  let heights = new Float32Array(0);
  let puffs = [];
  let hasSnow = false;
  let isBrushing = false;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let tokens = readSnowThemeTokens();
  let dirty = false;
  let relaxTicksLeft = 0;

  $: if (browser && $activeThemeId) {
    tokens = readSnowThemeTokens();
    markDirty(2);
  }

  function scheduleLoop() {
    if (!browser || rafId !== null) return;
    lastTs = performance.now();
    rafId = requestAnimationFrame(step);
  }

  function markDirty(ticks = 4) {
    dirty = true;
    relaxTicksLeft = Math.max(relaxTicksLeft, ticks);
    scheduleLoop();
  }

  function handleDriftHit(localX, amount = 0.9) {
    if (heights.length === 0) return;
    const bin = Math.max(0, Math.min(heights.length - 1, Math.round(localX / BIN_WIDTH)));
    heights[bin] = Math.min(maxHeight, heights[bin] + amount);
    if (bin > 0) heights[bin - 1] = Math.min(maxHeight, heights[bin - 1] + amount * 0.4);
    if (bin < heights.length - 1) heights[bin + 1] = Math.min(maxHeight, heights[bin + 1] + amount * 0.4);
    hasSnow = true;
    markDirty(4);
  }

  function resampleHeights(newCols) {
    if (newCols <= 0) return new Float32Array(0);
    const next = new Float32Array(newCols);
    if (heights.length === 0) return next;
    for (let i = 0; i < newCols; i++) {
      const srcIdx = Math.min(
        heights.length - 1,
        Math.floor((i / newCols) * heights.length)
      );
      next[i] = heights[srcIdx];
    }
    return next;
  }

  function updateSize() {
    if (!containerEl || !canvasEl) return;
    const rect = containerEl.getBoundingClientRect();
    const nextW = Math.max(1, Math.floor(rect.width));
    if (nextW === width && ctx) return;
    width = nextW;
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvasEl.width = Math.floor(width * dpr);
    canvasEl.height = Math.floor(canvasHeight * dpr);
    ctx = canvasEl.getContext("2d");
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    const cols = Math.max(4, Math.ceil(width / BIN_WIDTH) + 1);
    heights = resampleHeights(cols);
    markDirty(2);
  }

  function spawnEdgeSpill(x, intensity) {
    if (puffs.length >= 44) return;
    const count = Math.min(3, Math.max(1, Math.round(intensity)));
    const outward = x < width * 0.5 ? -1 : 1;
    for (let k = 0; k < count; k++) {
      puffs.push({
        x: x + (Math.random() - 0.5) * 4,
        y: TOP_PAD + barHeight - 1,
        vx: outward * (12 + Math.random() * 24),
        vy: 14 + Math.random() * 24,
        r: 1.5 + Math.random() * 1.5,
        life: 0,
        maxLife: 0.45 + Math.random() * 0.25,
      });
    }
  }

  function brushAt(clientX, clientY, dx = 0, dy = 0) {
    if (!containerEl || heights.length === 0) return;
    const rect = containerEl.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const radiusPx = 22;
    const centerBin = localX / BIN_WIDTH;
    const radiusBins = radiusPx / BIN_WIDTH;

    let displacedTotal = 0;
    const startBin = Math.max(0, Math.floor(centerBin - radiusBins));
    const endBin = Math.min(heights.length - 1, Math.ceil(centerBin + radiusBins));

    for (let i = startBin; i <= endBin; i++) {
      const dist = Math.abs(i - centerBin) / radiusBins;
      if (dist >= 1) continue;
      const falloff = 0.5 * (1 + Math.cos(Math.PI * dist));
      const before = heights[i];
      const removed = before * falloff * 0.78;
      heights[i] = Math.max(0, before - removed);
      displacedTotal += removed;
    }

    if (displacedTotal > 0.05) {
      const ridgeCap = maxHeight * 1.3;
      const dirBias = Math.max(-0.4, Math.min(0.4, dx * 0.04));
      const rightShare = 0.5 + dirBias;
      const leftShare = 1 - rightShare;
      const pushMass = displacedTotal * 0.75;

      const leftShoulderStart = Math.max(0, startBin - 4);
      const leftShoulderEnd = Math.max(0, startBin - 1);
      const rightShoulderStart = Math.min(heights.length - 1, endBin + 1);
      const rightShoulderEnd = Math.min(heights.length - 1, endBin + 4);

      if (startBin <= 1) {
        spawnEdgeSpill(2, displacedTotal * 0.4);
      } else {
        const span = Math.max(1, leftShoulderEnd - leftShoulderStart + 1);
        const add = (pushMass * leftShare) / span;
        for (let i = leftShoulderStart; i <= leftShoulderEnd; i++) {
          heights[i] = Math.min(ridgeCap, heights[i] + add);
        }
      }

      if (endBin >= heights.length - 2) {
        spawnEdgeSpill(width - 2, displacedTotal * 0.4);
      } else {
        const span = Math.max(1, rightShoulderEnd - rightShoulderStart + 1);
        const add = (pushMass * rightShare) / span;
        for (let i = rightShoulderStart; i <= rightShoulderEnd; i++) {
          heights[i] = Math.min(ridgeCap, heights[i] + add);
        }
      }
    }

    if (displacedTotal > 0.45 && puffs.length < 44) {
      const count = Math.min(5, Math.max(2, Math.round(displacedTotal * 0.35)));
      for (let k = 0; k < count; k++) {
        const side = dx !== 0 ? Math.sign(dx) : Math.random() < 0.5 ? -1 : 1;
        puffs.push({
          x: localX + (Math.random() - 0.5) * 14,
          y: TOP_PAD + Math.min(barHeight - 2, Math.max(4, localY)),
          vx: dx * 1.6 + side * (18 + Math.random() * 32),
          vy: Math.min(-10, dy * 1.1 - 14 - Math.random() * 24),
          r: 1.3 + Math.random() * 1.6,
          life: 0,
          maxLife: 0.38 + Math.random() * 0.22,
        });
      }
    }
    markDirty(8);
  }

  function onPointerDown(e) {
    if (!hasSnow) return;
    isBrushing = true;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    containerEl?.setPointerCapture?.(e.pointerId);
    brushAt(e.clientX, e.clientY, 0, -10);
  }

  function onPointerMove(e) {
    if (!hasSnow) return;
    if (!isBrushing && e.pointerType !== "mouse") return;
    if (e.pointerType === "mouse" && e.buttons === 0 && !isBrushing) {
      const dx = e.clientX - lastPointerX;
      const dy = e.clientY - lastPointerY;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      if (Math.hypot(dx, dy) > 1.5) {
        brushAt(e.clientX, e.clientY, dx, dy);
      }
      return;
    }
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    brushAt(e.clientX, e.clientY, dx, dy);
  }

  function onPointerUp(e) {
    isBrushing = false;
    try {
      containerEl?.releasePointerCapture?.(e.pointerId);
    } catch {}
  }

  function drawSegment(segStart, segEnd) {
    const startX = Math.max(0, (segStart - 1) * BIN_WIDTH);
    const endX = Math.min(width, (segEnd + 1) * BIN_WIDTH);
    const baseY = TOP_PAD + barHeight;

    ctx.beginPath();
    ctx.moveTo(startX, baseY);

    for (let i = segStart; i <= segEnd; i++) {
      const x = i * BIN_WIDTH;
      const y = baseY - heights[i];
      if (i === segStart) {
        ctx.quadraticCurveTo(startX, baseY, (startX + x) * 0.5, (baseY + y) * 0.5);
      }
      if (i < segEnd) {
        const nx = (i + 1) * BIN_WIDTH;
        const ny = baseY - heights[i + 1];
        ctx.quadraticCurveTo(x, y, (x + nx) * 0.5, (y + ny) * 0.5);
      } else {
        ctx.quadraticCurveTo(x, y, (x + endX) * 0.5, (y + baseY) * 0.5);
      }
    }

    ctx.lineTo(endX, baseY);
    ctx.closePath();

    ctx.strokeStyle = tokens.driftShadow;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = tokens.driftFill;
    ctx.fill();
  }

  function render() {
    if (!ctx || width <= 0 || heights.length === 0) return;

    ctx.clearRect(0, 0, width, canvasHeight);

    if (hasSnow) {
      let i = 0;
      while (i < heights.length) {
        if (heights[i] <= VISIBLE_THRESHOLD) {
          i++;
          continue;
        }
        const segStart = i;
        while (i < heights.length && heights[i] > VISIBLE_THRESHOLD) {
          i++;
        }
        const segEnd = i - 1;
        drawSegment(segStart, segEnd);
      }
    }

    if (puffs.length > 0) {
      ctx.fillStyle = tokens.driftHighlight;
      for (let i = 0; i < puffs.length; i++) {
        const p = puffs[i];
        const alpha = 1 - p.life / p.maxLife;
        ctx.globalAlpha = Math.max(0, alpha * 0.92);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  }

  function step(now) {
    rafId = null;
    if (!ctx || width <= 0 || heights.length === 0) return;

    const rawDt = lastTs ? (now - lastTs) / 1000 : 0.016;
    lastTs = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

    if (relaxTicksLeft > 0) {
      relaxTicksLeft--;
      let moved = false;
      for (let i = 0; i < heights.length - 1; i++) {
        const diff = heights[i] - heights[i + 1];
        if (diff > MAX_SLOPE) {
          const shift = (diff - MAX_SLOPE) * 0.35;
          const prevI = heights[i];
          const prevNext = heights[i + 1];
          heights[i] -= shift;
          heights[i + 1] += shift;
          if (heights[i] !== prevI || heights[i + 1] !== prevNext) moved = true;
        } else if (diff < -MAX_SLOPE) {
          const shift = (-diff - MAX_SLOPE) * 0.35;
          const prevI = heights[i];
          const prevNext = heights[i + 1];
          heights[i + 1] -= shift;
          heights[i] += shift;
          if (heights[i] !== prevI || heights[i + 1] !== prevNext) moved = true;
        }
      }
      if (heights.length > 1) {
        if (heights[0] > 3.5) {
          spawnEdgeSpill(2, 1);
          heights[0] *= 0.8;
          moved = true;
        }
        const last = heights.length - 1;
        if (heights[last] > 3.5) {
          spawnEdgeSpill(width - 2, 1);
          heights[last] *= 0.8;
          moved = true;
        }
      }
      let peak = 0;
      for (let i = 0; i < heights.length; i++) {
        if (heights[i] > peak) peak = heights[i];
      }
      hasSnow = peak > VISIBLE_THRESHOLD;
      if (moved) relaxTicksLeft = Math.max(relaxTicksLeft, 1);
      dirty = true;
    }

    if (puffs.length > 0) {
      for (let i = puffs.length - 1; i >= 0; i--) {
        const p = puffs[i];
        p.life += dt;
        if (p.life >= p.maxLife || p.y > canvasHeight + 4) {
          puffs.splice(i, 1);
          continue;
        }
        p.vy += 190 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
      dirty = true;
    }

    if (dirty) {
      render();
      dirty = false;
    }

    if (relaxTicksLeft > 0 || puffs.length > 0 || isBrushing) {
      scheduleLoop();
    }
  }

  onMount(() => {
    if (!browser) return;
    tokens = readSnowThemeTokens();
    updateSize();
    unregisterDrift = registerDriftTarget(surface, handleDriftHit);

    if (typeof ResizeObserver !== "undefined" && containerEl) {
      resizeObserver = new ResizeObserver(() => updateSize());
      resizeObserver.observe(containerEl);
    }
  });

  onDestroy(() => {
    if (!browser) return;
    if (rafId !== null) cancelAnimationFrame(rafId);
    if (resizeObserver) resizeObserver.disconnect();
    if (unregisterDrift) unregisterDrift();
  });
</script>

<div
  bind:this={containerEl}
  data-snow-drift={surface}
  class="snow-drift-bar"
  class:interactive={hasSnow}
  style="height: {barHeight}px;"
  on:pointerdown={onPointerDown}
  on:pointermove={onPointerMove}
  on:pointerup={onPointerUp}
  on:pointercancel={onPointerUp}
  aria-hidden="true"
>
  <canvas
    bind:this={canvasEl}
    class="snow-drift-canvas"
    style="top: -{TOP_PAD}px; height: {canvasHeight}px;"
  ></canvas>
</div>

<style>
  .snow-drift-bar {
    position: absolute;
    bottom: 100%;
    left: 0;
    right: 0;
    pointer-events: none;
    overflow: visible;
    z-index: 2;
  }

  .snow-drift-bar.interactive {
    pointer-events: auto;
    touch-action: none;
    cursor: grab;
  }

  .snow-drift-canvas {
    position: absolute;
    top: 0;
    left: 0;
    display: block;
    width: 100%;
    pointer-events: none;
  }
</style>
