<script>
  import { onMount, createEventDispatcher } from "svelte";
  import { drawDoodleStrokes } from "$lib/utils/storyCompositor";

  export let isEnabled = false;
  export let tool = "line"; // "line" | "arrow"
  export let brushColor = "#ff4444";
  export let brushSize = 6;
  export let width = 360;
  export let height = 640;
  export let initialStrokes = null;

  const dispatch = createEventDispatcher();

  let canvasEl;
  let ctx;
  let isDrawing = false;
  let currentStroke = [];
  let arrowEnd = null;
  let strokes = [];
  let redoStack = [];
  let hydratedSource = null;

  $: if (Array.isArray(initialStrokes) && initialStrokes !== hydratedSource) {
    hydratedSource = initialStrokes;
    strokes = initialStrokes.map((s) => ({
      ...s,
      points: (s.points || []).map((p) => ({ ...p })),
    }));
    redoStack = [];
    redrawAll();
    dispatch("historyChange", { canUndo: strokes.length > 0, canRedo: false });
  }

  $: if (canvasEl && (width || height)) {
    resizeCanvas();
  }

  $: if (isEnabled && canvasEl) {
    redrawAll();
  }

  function resizeCanvas() {
    if (!canvasEl) return;
    const dpr = window.devicePixelRatio || 1;
    const measuredW = canvasEl.clientWidth || width || 1;
    const measuredH = canvasEl.clientHeight || height || 1;
    const safeW = Math.max(1, Math.round(measuredW));
    const safeH = Math.max(1, Math.round(measuredH));
    if (canvasEl.width === safeW * dpr && canvasEl.height === safeH * dpr && ctx) {
      return;
    }
    canvasEl.width = safeW * dpr;
    canvasEl.height = safeH * dpr;
    ctx = canvasEl.getContext("2d");
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      redrawAll();
    }
  }

  onMount(() => {
    resizeCanvas();
    let ro = null;
    if (typeof ResizeObserver !== "undefined" && canvasEl) {
      ro = new ResizeObserver(() => resizeCanvas());
      ro.observe(canvasEl);
    }
    return () => {
      if (ro) ro.disconnect();
    };
  });

  let activePointerId = null;
  let activeStrokeTool = "line";

  function getNormalizedPoint(e) {
    const rect = canvasEl.getBoundingClientRect();
    const rw = rect.width || width || 1;
    const rh = rect.height || height || 1;
    return {
      nx: Math.max(0, Math.min(1, (e.clientX - rect.left) / rw)),
      ny: Math.max(0, Math.min(1, (e.clientY - rect.top) / rh)),
    };
  }

  function handlePointerDown(e) {
    if (!isEnabled || !canvasEl) return;
    e.stopPropagation();
    try {
      e.currentTarget?.setPointerCapture?.(e.pointerId);
    } catch {}
    activePointerId = e.pointerId;
    activeStrokeTool = tool;
    isDrawing = true;
    const pt = getNormalizedPoint(e);
    currentStroke = [pt];
    arrowEnd = pt;
    redrawAll();
  }

  function handlePointerMove(e) {
    if (!isEnabled || !isDrawing || !canvasEl) return;
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    const pt = getNormalizedPoint(e);
    if (activeStrokeTool === "arrow") {
      arrowEnd = pt;
    } else {
      currentStroke.push(pt);
    }
    redrawAll();
  }

  function handlePointerUp(e) {
    if (!isDrawing) return;
    if (e && e.type !== "blur" && activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) {
      return;
    }
    activePointerId = null;
    isDrawing = false;
    const sizeNorm = brushSize / Math.max(1, width || 360);
    if (activeStrokeTool === "arrow" && currentStroke.length > 0 && arrowEnd) {
      const start = currentStroke[0];
      const pixelDist = Math.hypot((arrowEnd.nx - start.nx) * width, (arrowEnd.ny - start.ny) * height);
      if (pixelDist >= 4) {
        strokes.push({
          type: "arrow",
          color: brushColor,
          sizeNorm,
          size: brushSize,
          points: [start, { ...arrowEnd }],
        });
        redoStack = [];
      }
      currentStroke = [];
      arrowEnd = null;
      redrawAll();
      dispatch("historyChange", { canUndo: strokes.length > 0, canRedo: redoStack.length > 0 });
      return;
    }
    if (currentStroke.length > 0) {
      strokes.push({
        type: "line",
        color: brushColor,
        sizeNorm,
        size: brushSize,
        points: [...currentStroke],
      });
      currentStroke = [];
      arrowEnd = null;
      redoStack = [];
      redrawAll();
      dispatch("historyChange", { canUndo: strokes.length > 0, canRedo: redoStack.length > 0 });
    }
  }

  function redrawAll() {
    if (!ctx) return;
    const safeW = Math.max(1, Math.round(width || 1));
    const safeH = Math.max(1, Math.round(height || 1));
    ctx.clearRect(0, 0, safeW, safeH);
    const list = [...strokes];
    if (isDrawing && currentStroke.length > 0) {
      const sizeNorm = brushSize / Math.max(1, safeW);
      if (activeStrokeTool === "arrow" && arrowEnd) {
        list.push({
          type: "arrow",
          color: brushColor,
          sizeNorm,
          size: brushSize,
          points: [currentStroke[0], arrowEnd],
        });
      } else {
        list.push({
          type: "line",
          color: brushColor,
          sizeNorm,
          size: brushSize,
          points: currentStroke,
        });
      }
    }
    drawDoodleStrokes(ctx, list, safeW, safeH);
  }

  export function undo() {
    if (strokes.length === 0) return;
    const popped = strokes.pop();
    redoStack.push(popped);
    redrawAll();
    dispatch("historyChange", { canUndo: strokes.length > 0, canRedo: redoStack.length > 0 });
  }

  export function redo() {
    if (redoStack.length === 0) return;
    const restored = redoStack.pop();
    strokes.push(restored);
    redrawAll();
    dispatch("historyChange", { canUndo: strokes.length > 0, canRedo: redoStack.length > 0 });
  }

  export function clear() {
    if (strokes.length === 0) return;
    redoStack = [...strokes, ...redoStack];
    strokes = [];
    redrawAll();
    dispatch("historyChange", { canUndo: false, canRedo: redoStack.length > 0 });
  }

  export function getStrokes() {
    return strokes.map((s) => ({
      ...s,
      points: (s.points || []).map((p) => ({ ...p })),
    }));
  }

  export function setStrokes(nextStrokes) {
    strokes = Array.isArray(nextStrokes)
      ? nextStrokes.map((s) => ({ ...s, points: (s.points || []).map((p) => ({ ...p })) }))
      : [];
    redoStack = [];
    redrawAll();
    dispatch("historyChange", { canUndo: strokes.length > 0, canRedo: false });
  }

  export function getCanvas() {
    return canvasEl;
  }

  export function hasContent() {
    return strokes.length > 0;
  }
</script>

<svelte:window on:pointerup={handlePointerUp} on:pointercancel={handlePointerUp} on:blur={handlePointerUp} />

<canvas
  bind:this={canvasEl}
  class="doodle-canvas"
  class:interactive={isEnabled}
  style="width: 100%; height: 100%;"
  on:pointerdown={handlePointerDown}
  on:pointermove={handlePointerMove}
  on:pointerup={handlePointerUp}
  on:pointercancel={handlePointerUp}
></canvas>

<style>
  .doodle-canvas {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: var(--z-panel, 2);
    touch-action: none;
  }
  .doodle-canvas.interactive {
    pointer-events: auto;
    cursor: crosshair;
  }
</style>
