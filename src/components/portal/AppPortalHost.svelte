<script>
  import { onDestroy, setContext } from "svelte";
  import {
    layerStack,
    dismissLayer,
    finalizeLayer,
  } from "$lib/services/layerManager";
  import { registerBackHandler } from "$lib/utils/backButton";
  import { getSafeAreaInsets } from "$lib/utils/safeArea";
  import { getMountStore } from "$lib/plugins/mount-registry";
  import PluginMountSlot from "$components/plugins/PluginMountSlot.svelte";

  const pluginGlobalModals = getMountStore("global:modal");

  setContext("appPortalHost", true);

  let unregisterBack = null;
  let enteredLayers = new Set();

  function markEntered(id) {
    if (!enteredLayers.has(id)) {
      enteredLayers.add(id);
      enteredLayers = new Set(enteredLayers);
    }
  }

  $: {
    for (const l of $layerStack) {
      if (!enteredLayers.has(l.id)) {
        setTimeout(() => markEntered(l.id), 280);
      }
    }
  }

  $: activeLayers = $layerStack.filter((l) => !l.isClosing);
  $: hasLayers = activeLayers.length > 0;

  let lastActiveLayerCount = 0;
  let lastTopLayerId = null;

  $: {
    const count = activeLayers.length;
    const topId = count > 0 ? activeLayers[count - 1].id : null;
    if (count !== lastActiveLayerCount || topId !== lastTopLayerId) {
      lastActiveLayerCount = count;
      lastTopLayerId = topId;
      if (count > 0) {
        if (typeof unregisterBack === "function") {
          const fn = unregisterBack;
          unregisterBack = null;
          fn();
        }
        unregisterBack = registerBackHandler(handleBackPress);
      } else {
        if (typeof unregisterBack === "function") {
          const fn = unregisterBack;
          unregisterBack = null;
          fn();
        }
      }
    }
  }

  onDestroy(() => {
    if (typeof unregisterBack === "function") {
      const fn = unregisterBack;
      unregisterBack = null;
      fn();
    }
  });

  async function handleBackPress() {
    const active = $layerStack.filter((l) => !l.isClosing);
    if (active.length === 0) return true;

    const top = active[active.length - 1];

    if (typeof top.customBackHandler === "function") {
      const handled = await top.customBackHandler();
      if (handled === false) return false;
    } else if (typeof top.options?.onBack === "function") {
      const handled = await top.options.onBack();
      if (handled === false) return false;
    }

    dismissLayer(top.id);
    return false;
  }

  function handleKeyDown(e) {
    if (e.key === "Escape") {
      const active = $layerStack.filter((l) => !l.isClosing);
      if (active.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        handleBackPress();
      }
    }
  }

  function handleScrimClick() {
    const active = $layerStack.filter((l) => !l.isClosing);
    if (active.length === 0) return;
    const top = active[active.length - 1];
    if (top.options?.dismissOnDim !== false) {
      dismissLayer(top.id);
    }
  }

  $: allDimmingLayers = $layerStack.filter((l) => l.options?.dim && l.type !== "screen" && l.type !== "viewer");
  $: hasDimmingLayer = allDimmingLayers.length > 0;
  $: anyDimmingActive = allDimmingLayers.some((l) => !l.isClosing);
  $: topDimLayer = allDimmingLayers[allDimmingLayers.length - 1];
  $: topDimLayerIndex = topDimLayer ? $layerStack.indexOf(topDimLayer) : -1;
  $: scrimOpacity = anyDimmingActive
    ? (topDimLayer?.options?.dimOpacity ?? 0.65)
    : 0;

  $: topOpaqueScreenIndex = (() => {
    for (let i = $layerStack.length - 1; i >= 0; i--) {
      const l = $layerStack[i];
      if (l.type === "screen" && !l.isClosing && !l.options?.transparent) {
        return i;
      }
    }
    return -1;
  })();

  function getBaseOffset(layer) {
    const defaultOffset =
      layer.type === "screen"
        ? 1
        : layer.type === "drawer"
        ? 2
        : layer.type === "sheet"
        ? 4
        : layer.type === "dialog"
        ? 25
        : layer.type === "dropout"
        ? 15
        : layer.type === "viewer"
        ? 20
        : 25;
    return typeof layer.options?.zOffset === "number" ? layer.options.zOffset : defaultOffset;
  }

  function isAbovePluginModal(layer) {
    return layer.type === "dialog" || (typeof layer.options?.zOffset === "number" && layer.options.zOffset >= 28);
  }

  $: maxBelowPluginOffset = $layerStack.reduce((max, layer, idx) => {
    if (isAbovePluginModal(layer)) return max;
    return Math.max(max, idx * 30 + getBaseOffset(layer));
  }, 0);

  $: pluginModalOffset = Math.max(22, maxBelowPluginOffset + 2);

  $: effectiveLayerOffsets = (() => {
    const offsets = [];
    let prev = -1;
    for (let idx = 0; idx < $layerStack.length; idx++) {
      const layer = $layerStack[idx];
      let val = idx * 30 + getBaseOffset(layer);
      if (isAbovePluginModal(layer)) {
        const minAbove = pluginModalOffset + (layer.type === "dialog" ? 3 : 5);
        if (val < minAbove) val = minAbove;
      }
      if (prev >= 0 && val <= prev) {
        val = prev + 2;
      }
      offsets.push(val);
      prev = val;
    }
    return offsets;
  })();

  function getLayerZIndex(layer, idx, offsets = effectiveLayerOffsets) {
    const val = typeof offsets?.[idx] === "number" ? offsets[idx] : idx * 30 + getBaseOffset(layer);
    return `calc(var(--z-modal) + ${val})`;
  }

  $: scrimZIndex = topDimLayerIndex >= 0
    ? `calc(var(--z-modal) + ${
        topDimLayer?.type === "dialog"
          ? Math.max(topDimLayerIndex * 30 + 24, (effectiveLayerOffsets[topDimLayerIndex] ?? (topDimLayerIndex * 30 + 25)) - 1)
          : (topDimLayerIndex > 0 ? Math.max(topDimLayerIndex * 30, (effectiveLayerOffsets[topDimLayerIndex - 1] ?? 0) + 1) : topDimLayerIndex * 30)
      })`
    : "var(--z-modal-backdrop)";

  let activeSwipeLayerId = null;
  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeStartTime = 0;
  let swipeOffsetX = 0;
  let isSwiping = false;
  let isFinishingSwipe = false;

  function isInteractiveElement(target) {
    return Boolean(
      target.closest(
        "input, textarea, select, button, a, [role='button'], .chips-scroll, .tg-seg-btn, .clickable, .tab-btn, .avatar-camera-badge, .btn, .pip-container, .no-drag, [data-no-drag]"
      )
    );
  }

  function onScreenPointerDown(e, layer) {
    if ((layer.type !== "screen" && layer.type !== "drawer") || layer.isClosing || layer.options?.canSwipe === false) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    if (
      Boolean(
        e.target.closest(
          "input, textarea, select, [contenteditable], .chips-scroll, .tabs-container, .folder-tabs-row, .slider, .no-drag, [data-no-drag]"
        )
      )
    ) {
      return;
    }

    const isHeader = Boolean(
      e.target.closest(
        "header, [class*='topbar'], [class*='toolbar'], [class*='header'], .nav-bar, .settings-topbar, .toolbar, .top-nav, .tg-topbar, .settings-header"
      )
    );
    if (isHeader && Boolean(e.target.closest("button, a, [role='button']"))) {
      return;
    }

    swipeStartX = e.clientX;
    swipeStartY = e.clientY;
    swipeStartTime = Date.now();
    swipeOffsetX = 0;
    isSwiping = false;
    isFinishingSwipe = false;
    activeSwipeLayerId = layer.id;
  }

  function onScreenTouchMove(e, layer) {
    if (activeSwipeLayerId !== layer.id || isFinishingSwipe) return;
    const touch = e.touches?.[0];
    if (!touch) return;
    const dx = touch.clientX - swipeStartX;
    const dy = touch.clientY - swipeStartY;
    const isLeftDrawer = layer.type === "drawer" && layer.options?.side === "left";
    const activeDrag = isLeftDrawer
      ? (isSwiping || (dx < -10 && -dx > Math.abs(dy) * 1.15))
      : (isSwiping || (dx > 10 && dx > Math.abs(dy) * 1.15));
    if (activeDrag && e.cancelable) {
      e.preventDefault();
    }
  }

  function onScreenPointerMove(e, layer) {
    if (activeSwipeLayerId !== layer.id || isFinishingSwipe) return;
    const dx = e.clientX - swipeStartX;
    const dy = e.clientY - swipeStartY;
    const isLeftDrawer = layer.type === "drawer" && layer.options?.side === "left";

    if (!isSwiping) {
      const triggered = isLeftDrawer
        ? (dx < -10 && -dx > Math.abs(dy) * 1.15)
        : (dx > 10 && dx > Math.abs(dy) * 1.15);
      const wrongDir = isLeftDrawer ? dx > 14 : dx < -14;
      if (triggered) {
        isSwiping = true;
        if (typeof window !== "undefined") {
          window.getSelection?.()?.removeAllRanges?.();
        }
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
      } else if ((Math.abs(dy) > 14 && Math.abs(dy) >= Math.abs(dx)) || wrongDir) {
        activeSwipeLayerId = null;
        return;
      }
    }

    if (isSwiping && (isLeftDrawer ? dx <= 0 : dx >= 0)) {
      if (e.cancelable) e.preventDefault();
      swipeOffsetX = dx;
    }
  }

  function onScreenPointerUp(e, layer) {
    try {
      if (e.currentTarget?.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}

    if (activeSwipeLayerId !== layer.id || !isSwiping || isFinishingSwipe) {
      activeSwipeLayerId = null;
      isSwiping = false;
      swipeOffsetX = 0;
      return;
    }

    const isLeftDrawer = layer.type === "drawer" && layer.options?.side === "left";
    const winWidth = typeof window !== "undefined" ? window.innerWidth : 380;
    const dt = Math.max(1, Date.now() - swipeStartTime);
    const velocity = swipeOffsetX / dt;
    const threshold = Math.min(winWidth * 0.28, 110);
    const shouldClose = isLeftDrawer
      ? (-swipeOffsetX >= threshold || (velocity < -0.42 && -swipeOffsetX >= 28))
      : (swipeOffsetX >= threshold || (velocity > 0.42 && swipeOffsetX >= 28));
    const targetX = shouldClose ? (isLeftDrawer ? -Math.min(winWidth, 420) : winWidth) : 0;

    isFinishingSwipe = true;
    requestAnimationFrame(() => {
      swipeOffsetX = targetX;
      setTimeout(() => {
        if (shouldClose) {
          finalizeLayer(layer.id, layer.result);
        }
        activeSwipeLayerId = null;
        isSwiping = false;
        isFinishingSwipe = false;
        swipeOffsetX = 0;
      }, 210);
    });
  }

  let activeSheetLayerId = null;
  let sheetStartY = 0;
  let sheetStartTime = 0;
  let sheetCurrentDy = 0;
  let isDraggingSheet = false;
  let isFinishingSheet = false;

  function onSheetPointerDown(e, layer) {
    const canVerticalSwipe = layer.type === "sheet" ? layer.options?.canSwipe !== false : (layer.type === "viewer" && layer.options?.canSwipe === true);
    if (!canVerticalSwipe || layer.isClosing || isFinishingSheet) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (isInteractiveElement(e.target)) return;

    const target = e.target;
    const isHandle = target.closest(".bottom-sheet-handle, .drag-pill, .sheet-header, .bottom-sheet-header, .sheet-drag-handle, .modal-header, .sheet-handle");
    const scrollParent = target.closest(".bottom-sheet-content, .scrollable, .sheet-content, .modal-content, .grid--many");
    const isAtTop = !scrollParent || scrollParent.scrollTop <= 0;

    if (!isHandle && !isAtTop) return;

    sheetStartY = e.clientY;
    sheetStartTime = Date.now();
    sheetCurrentDy = 0;
    isDraggingSheet = false;
    isFinishingSheet = false;
    activeSheetLayerId = layer.id;
  }

  function onSheetTouchMove(e, layer) {
    if (activeSheetLayerId !== layer.id || isFinishingSheet) return;
    const touch = e.touches?.[0];
    if (!touch) return;
    const dy = touch.clientY - sheetStartY;
    if ((isDraggingSheet || dy > 0) && e.cancelable) {
      e.preventDefault();
    }
  }

  function onSheetPointerMove(e, layer) {
    if (activeSheetLayerId !== layer.id || isFinishingSheet) return;
    const dy = e.clientY - sheetStartY;

    if (!isDraggingSheet) {
      if (dy > 6) {
        isDraggingSheet = true;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
      } else if (dy < -20) {
        activeSheetLayerId = null;
        return;
      }
    }

    if (isDraggingSheet && dy >= 0) {
      if (e.cancelable) e.preventDefault();
      sheetCurrentDy = dy;
    }
  }

  function onSheetPointerEnd(e, layer, allowClose = true) {
    try {
      if (e.currentTarget?.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}

    if (isFinishingSheet) return;
    if (activeSheetLayerId !== layer.id || !isDraggingSheet) {
      activeSheetLayerId = null;
      isDraggingSheet = false;
      sheetCurrentDy = 0;
      return;
    }

    let shouldClose = false;
    if (allowClose) {
      const dt = Math.max(1, Date.now() - sheetStartTime);
      const velocity = sheetCurrentDy / dt;
      const threshold = layer.type === "viewer" ? Math.min((typeof window !== "undefined" ? window.innerHeight : 700) * 0.22, 150) : 82;
      shouldClose = sheetCurrentDy >= threshold || (velocity > 0.42 && sheetCurrentDy >= 25);
    }

    const duration = layer.type === "viewer" && !shouldClose ? 245 : 210;
    const targetDy = shouldClose ? (typeof window !== "undefined" ? window.innerHeight : 600) : 0;

    isFinishingSheet = true;
    requestAnimationFrame(() => {
      sheetCurrentDy = targetDy;
      setTimeout(() => {
        if (shouldClose) {
          finalizeLayer(layer.id);
        }
        activeSheetLayerId = null;
        isDraggingSheet = false;
        isFinishingSheet = false;
        sheetCurrentDy = 0;
      }, duration);
    });
  }

  function onTransitionEnd(e, layer) {
    if (e && e.target !== e.currentTarget) return;
    if (layer.isClosing) {
      finalizeLayer(layer.id, layer.result);
    }
  }

  function computeDropoutPosition(coords, width = 220, height = 260) {
    const safe = getSafeAreaInsets();
    const minX = safe.left + 8;
    const minY = safe.top + 8;
    if (!coords) return `top: ${minY + 52}px; left: ${minX + 8}px;`;
    const w = typeof window !== "undefined" ? window.innerWidth : 360;
    const h = typeof window !== "undefined" ? window.innerHeight : 640;
    const maxX = Math.max(minX, w - safe.right - width - 8);
    const maxY = Math.max(minY, h - safe.bottom - height - 8);
    const x = Math.max(minX, Math.min(maxX, coords.x ?? minX + 8));
    const y = Math.max(minY, Math.min(maxY, coords.y ?? minY + 8));
    return `top: ${y}px; left: ${x}px; max-width: calc(100vw - ${safe.left + safe.right + 16}px); max-height: calc(100dvh - ${safe.top + safe.bottom + 16}px);`;
  }

  function clampDropout(node, coords) {
    let currentCoords = coords;
    const applyClamp = () => {
      if (!currentCoords || typeof window === "undefined") return;
      const safe = getSafeAreaInsets();
      const width = node.offsetWidth || 220;
      const height = node.offsetHeight || 260;
      const minX = safe.left + 8;
      const minY = safe.top + 8;
      const maxX = Math.max(minX, window.innerWidth - safe.right - width - 8);
      const maxY = Math.max(minY, window.innerHeight - safe.bottom - height - 8);
      const x = Math.max(minX, Math.min(maxX, currentCoords.x ?? minX + 8));
      const y = Math.max(minY, Math.min(maxY, currentCoords.y ?? minY + 8));
      node.style.left = `${x}px`;
      node.style.top = `${y}px`;
    };

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(applyClamp) : null;
    ro?.observe(node);
    requestAnimationFrame(applyClamp);

    return {
      update(nextCoords) {
        currentCoords = nextCoords;
        requestAnimationFrame(applyClamp);
      },
      destroy() {
        ro?.disconnect();
      },
    };
  }
</script>

<svelte:window on:keydown={handleKeyDown} />

{#if $layerStack.length > 0 || $pluginGlobalModals.length > 0}
  <div class="portal-root" role="region" aria-label="Portals">
    {#if hasDimmingLayer}
      <div
        class="portal-global-scrim"
        style="opacity: {scrimOpacity}; z-index: {scrimZIndex};"
        on:click={handleScrimClick}
        role="presentation"
      ></div>
    {/if}

    {#each $layerStack as layer, idx (layer.id)}
      {@const isScreen = layer.type === "screen"}
      {@const isDormant = isScreen && topOpaqueScreenIndex > idx}
      {@const isDirectlyUnderSwiping = isDormant && activeSwipeLayerId && topOpaqueScreenIndex === idx + 1 && isSwiping}

      {#if layer.type === "screen"}
        <div
          class="portal-layer-screen"
          class:layer-entering={!enteredLayers.has(layer.id)}
          class:layer-closing={layer.isClosing}
          class:layer-dormant={isDormant}
          class:layer-transparent={layer.options?.transparent}
          class:layer-no-anim={layer.options?.noAnimation}
          class:swiping={activeSwipeLayerId === layer.id && isSwiping}
          inert={isDormant || layer.isClosing ? true : null}
          style="z-index: {getLayerZIndex(layer, idx, effectiveLayerOffsets)}; {activeSwipeLayerId === layer.id && isSwiping ? `transform: translate3d(${swipeOffsetX}px, 0, 0); opacity: ${isFinishingSwipe && swipeOffsetX > 0 ? 0 : Math.max(0, 1 - (swipeOffsetX / (typeof window !== 'undefined' ? window.innerWidth : 380)) * 0.9)}; ${isFinishingSwipe ? 'transition: transform 210ms cubic-bezier(0.15, 0.9, 0.25, 1), opacity 210ms ease;' : 'transition: none;'}` : isDirectlyUnderSwiping ? `transform: translate3d(${-14 + (swipeOffsetX / (typeof window !== 'undefined' ? window.innerWidth : 380)) * 14}px, 0, 0); opacity: 1; visibility: visible; ${isFinishingSwipe ? 'transition: transform 210ms cubic-bezier(0.15, 0.9, 0.25, 1);' : 'transition: none;'}` : ''}"
          on:pointerdown={(e) => onScreenPointerDown(e, layer)}
          on:touchmove={(e) => onScreenTouchMove(e, layer)}
          on:pointermove={(e) => onScreenPointerMove(e, layer)}
          on:pointerup={(e) => onScreenPointerUp(e, layer)}
          on:pointercancel={(e) => onScreenPointerUp(e, layer)}
          on:transitionend={(e) => onTransitionEnd(e, layer)}
          on:animationend={(e) => {
            if (e.target !== e.currentTarget) return;
            markEntered(layer.id);
            onTransitionEnd(e, layer);
          }}
        >
          <svelte:component
            this={layer.component}
            {...layer.props}
            setBackHandler={(fn) => {
              layer.customBackHandler = fn;
            }}
            close={(res) => dismissLayer(layer.id, res)}
            onClose={(res) => dismissLayer(layer.id, res)}
            on:close={(e) => dismissLayer(layer.id, e?.detail)}
            on:cancel={() => dismissLayer(layer.id, false)}
            on:confirm={(e) => dismissLayer(layer.id, e?.detail ?? true)}
          />
        </div>

      {:else if layer.type === "sheet"}
        <div
          class="portal-layer-sheet-container"
          class:layer-closing={layer.isClosing}
          style="z-index: {getLayerZIndex(layer, idx, effectiveLayerOffsets)};"
          on:transitionend={(e) => onTransitionEnd(e, layer)}
          on:animationend={(e) => onTransitionEnd(e, layer)}
        >
          <div
            class="portal-sheet-wrapper"
            class:sheet-entering={!enteredLayers.has(layer.id)}
            class:dragging={activeSheetLayerId === layer.id && isDraggingSheet}
            style={activeSheetLayerId === layer.id && isDraggingSheet ? `transform: translate3d(0, ${sheetCurrentDy}px, 0); opacity: ${isFinishingSheet && sheetCurrentDy > 0 ? 0 : 1}; ${isFinishingSheet ? 'transition: transform 210ms cubic-bezier(0.15, 0.9, 0.25, 1), opacity 210ms ease;' : 'transition: none;'}` : ''}
            on:pointerdown={(e) => onSheetPointerDown(e, layer)}
            on:touchmove={(e) => onSheetTouchMove(e, layer)}
            on:pointermove={(e) => onSheetPointerMove(e, layer)}
            on:pointerup={(e) => onSheetPointerEnd(e, layer, true)}
            on:pointercancel={(e) => onSheetPointerEnd(e, layer, false)}
            on:animationend={(e) => {
              markEntered(layer.id);
              onTransitionEnd(e, layer);
            }}
          >
            <svelte:component
              this={layer.component}
              {...layer.props}
              setBackHandler={(fn) => {
                layer.customBackHandler = fn;
              }}
              close={(res) => dismissLayer(layer.id, res)}
              onClose={(res) => dismissLayer(layer.id, res)}
              on:close={(e) => dismissLayer(layer.id, e?.detail)}
              on:cancel={() => dismissLayer(layer.id, false)}
              on:confirm={(e) => dismissLayer(layer.id, e?.detail ?? true)}
            />
          </div>
        </div>

      {:else if layer.type === "dialog"}
        <div
          class="portal-layer-dialog-container"
          class:layer-closing={layer.isClosing}
          style="z-index: {getLayerZIndex(layer, idx, effectiveLayerOffsets)};"
          on:transitionend={(e) => onTransitionEnd(e, layer)}
          on:animationend={(e) => onTransitionEnd(e, layer)}
        >
          <svelte:component
            this={layer.component}
            {...layer.props}
            setBackHandler={(fn) => {
              layer.customBackHandler = fn;
            }}
            close={(res) => dismissLayer(layer.id, res)}
            onClose={(res) => dismissLayer(layer.id, res)}
            on:close={(e) => dismissLayer(layer.id, e?.detail)}
            on:cancel={() => dismissLayer(layer.id, false)}
            on:confirm={(e) => dismissLayer(layer.id, e?.detail ?? true)}
          />
        </div>

      {:else if layer.type === "dropout"}
        <div
          class="portal-layer-dropout-container"
          class:layer-closing={layer.isClosing}
          style="z-index: {getLayerZIndex(layer, idx, effectiveLayerOffsets)};"
          on:transitionend={(e) => onTransitionEnd(e, layer)}
          on:animationend={(e) => onTransitionEnd(e, layer)}
        >
          <div
            class="portal-dropout-backdrop"
            on:click={() => dismissLayer(layer.id)}
            role="presentation"
          ></div>
          <div
            class="portal-dropout-wrapper"
            style={computeDropoutPosition(layer.options?.coords)}
            use:clampDropout={layer.options?.coords}
          >
            <svelte:component
              this={layer.component}
              {...layer.props}
              setBackHandler={(fn) => {
                layer.customBackHandler = fn;
              }}
              close={(res) => dismissLayer(layer.id, res)}
              onClose={(res) => dismissLayer(layer.id, res)}
              on:close={(e) => dismissLayer(layer.id, e?.detail)}
              on:cancel={() => dismissLayer(layer.id, false)}
              on:confirm={(e) => dismissLayer(layer.id, e?.detail ?? true)}
            />
          </div>
        </div>

      {:else if layer.type === "drawer"}
        {@const isLeftDrawer = layer.options?.side === "left"}
        {@const isDrawerSwiping = activeSwipeLayerId === layer.id && isSwiping && (isLeftDrawer ? swipeOffsetX < 0 : swipeOffsetX > 0)}
        <div
          class="portal-layer-drawer-container"
          class:drawer-left={isLeftDrawer}
          class:layer-closing={layer.isClosing}
          style="z-index: {getLayerZIndex(layer, idx, effectiveLayerOffsets)};"
          on:transitionend={(e) => onTransitionEnd(e, layer)}
          on:animationend={(e) => onTransitionEnd(e, layer)}
        >
          <div
            class="portal-drawer-wrapper"
            class:drawer-entering={!enteredLayers.has(layer.id)}
            class:swiping={activeSwipeLayerId === layer.id && isSwiping}
            style="{layer.options?.maxWidth ? `max-width: ${layer.options.maxWidth}; ` : ''}{isDrawerSwiping
              ? `transform: translate3d(${swipeOffsetX}px, 0, 0); opacity: ${isFinishingSwipe && Math.abs(swipeOffsetX) > 20 ? 0.3 : 1}; ${isFinishingSwipe ? 'transition: transform 190ms cubic-bezier(0.2, 0.8, 0.3, 1), opacity 190ms ease;' : 'transition: none;'}`
              : ''}"
            on:pointerdown={(e) => onScreenPointerDown(e, layer)}
            on:pointermove={(e) => onScreenPointerMove(e, layer)}
            on:pointerup={(e) => onScreenPointerUp(e, layer)}
            on:pointercancel={(e) => onScreenPointerUp(e, layer)}
            on:animationend={(e) => {
              markEntered(layer.id);
              onTransitionEnd(e, layer);
            }}
          >
            <svelte:component
              this={layer.component}
              {...layer.props}
              setBackHandler={(fn) => {
                layer.customBackHandler = fn;
              }}
              close={(res) => dismissLayer(layer.id, res)}
              onClose={(res) => dismissLayer(layer.id, res)}
              on:close={(e) => dismissLayer(layer.id, e?.detail)}
              on:cancel={() => dismissLayer(layer.id, false)}
              on:confirm={(e) => dismissLayer(layer.id, e?.detail ?? true)}
            />
          </div>
        </div>

      {:else if layer.type === "viewer"}
        {@const viewerDragging = activeSheetLayerId === layer.id && isDraggingSheet}
        <div
          class="portal-layer-viewer-container"
          class:layer-closing={layer.isClosing}
          class:viewer-can-swipe={layer.options?.canSwipe === true}
          class:viewer-swiping={viewerDragging}
          class:viewer-finishing={viewerDragging && isFinishingSheet}
          class:viewer-dismissing={viewerDragging && isFinishingSheet && sheetCurrentDy > 0}
          style="z-index: {getLayerZIndex(layer, idx, effectiveLayerOffsets)}; --viewer-dy: {viewerDragging ? sheetCurrentDy : 0}px;"
          on:pointerdown={(e) => onSheetPointerDown(e, layer)}
          on:touchmove={(e) => onSheetTouchMove(e, layer)}
          on:pointermove={(e) => onSheetPointerMove(e, layer)}
          on:pointerup={(e) => onSheetPointerEnd(e, layer, true)}
          on:pointercancel={(e) => onSheetPointerEnd(e, layer, false)}
          on:transitionend={(e) => onTransitionEnd(e, layer)}
          on:animationend={(e) => onTransitionEnd(e, layer)}
        >
          <svelte:component
            this={layer.component}
            {...layer.props}
            setBackHandler={(fn) => {
              layer.customBackHandler = fn;
            }}
            close={(res) => dismissLayer(layer.id, res)}
            onClose={(res) => dismissLayer(layer.id, res)}
            on:close={(e) => dismissLayer(layer.id, e?.detail)}
            on:cancel={() => dismissLayer(layer.id, false)}
            on:confirm={(e) => dismissLayer(layer.id, e?.detail ?? true)}
          />
        </div>
      {/if}
    {/each}

    {#each $pluginGlobalModals as item (item.id)}
      <div class="plugin-global-modal-layer" style="z-index: calc(var(--z-modal) + {pluginModalOffset});">
        <PluginMountSlot {item} context={{}} className="plugin-global-modal" />
      </div>
    {/each}
  </div>
{/if}

<style>
  .portal-root {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    pointer-events: none;
    user-select: none;
  }

  .plugin-global-modal-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
  }

  :global(.plugin-global-modal) {
    position: fixed;
    inset: 0;
    pointer-events: none;
  }

  :global(.plugin-global-modal > *) {
    pointer-events: auto;
  }

  .portal-global-scrim {
    position: fixed;
    inset: 0;
    background: #000000;
    pointer-events: auto;
    transition: opacity 220ms cubic-bezier(0.2, 0, 0, 1);
  }

  .portal-layer-screen {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    background: var(--bg-main, #101114);
    color: var(--text-color, #ffffff);
    box-sizing: border-box;
    pointer-events: auto;
    overflow: hidden;
    touch-action: pan-y;
    will-change: transform, opacity;
  }

  .portal-layer-screen.layer-entering {
    animation: pushInScreen 255ms cubic-bezier(0.12, 0.94, 0.22, 1) forwards;
  }

  .portal-layer-screen.swiping {
    animation: none !important;
    transition: none !important;
    touch-action: none !important;
    user-select: none;
  }

  .portal-layer-screen.layer-transparent {
    background: transparent;
  }

  .portal-layer-screen.layer-no-anim {
    animation: none;
    will-change: auto;
  }

  .portal-layer-screen.layer-no-anim.layer-closing {
    animation: none;
  }

  .portal-layer-screen > :global(*:not(.profile-toast):not(.toast-popup):not(.tg-toast):not(.toast-notification)) {
    width: 100%;
    height: 100%;
  }

  .portal-layer-screen.layer-closing {
    animation: pushOutScreen 190ms cubic-bezier(0.2, 0.8, 0.3, 1) forwards;
  }

  .portal-layer-screen.layer-dormant {
    transform: translate3d(-14px, 0, 0);
    pointer-events: none;
  }

  @keyframes pushInScreen {
    from {
      opacity: 0;
      transform: translate3d(32px, 0, 0);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
  }

  @keyframes pushOutScreen {
    from {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
    to {
      opacity: 0;
      transform: translate3d(100%, 0, 0);
    }
  }

  .portal-layer-sheet-container {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    padding-top: var(--safe-top, 0px);
    box-sizing: border-box;
    pointer-events: none;
  }

  .portal-sheet-wrapper {
    pointer-events: auto;
    width: 100%;
    max-width: 520px;
    touch-action: pan-y;
    will-change: transform, opacity;
  }

  .portal-sheet-wrapper.sheet-entering {
    animation: sheetEnter 250ms cubic-bezier(0.1, 0.9, 0.2, 1) forwards;
  }

  .portal-sheet-wrapper.dragging {
    animation: none !important;
    touch-action: none;
  }

  .portal-sheet-wrapper :global(.bottom-sheet-handle),
  .portal-sheet-wrapper :global(.drag-pill),
  .portal-sheet-wrapper :global(.sheet-drag-handle) {
    touch-action: none;
  }

  .portal-layer-sheet-container.layer-closing,
  .portal-layer-sheet-container.layer-closing .portal-sheet-wrapper,
  .portal-layer-dropout-container.layer-closing,
  .portal-layer-dropout-container.layer-closing .portal-dropout-wrapper,
  .portal-layer-dropout-container.layer-closing .portal-dropout-backdrop,
  .portal-layer-dialog-container.layer-closing,
  .portal-layer-dialog-container.layer-closing > :global(*),
  .portal-layer-drawer-container.layer-closing,
  .portal-layer-drawer-container.layer-closing .portal-drawer-wrapper {
    pointer-events: none !important;
  }

  .portal-layer-sheet-container.layer-closing .portal-sheet-wrapper {
    animation: sheetExit 180ms cubic-bezier(0.2, 0.8, 0.3, 1) forwards;
  }

  @keyframes sheetEnter {
    from {
      transform: translate3d(0, 100%, 0);
    }
    to {
      transform: translate3d(0, 0, 0);
    }
  }

  @keyframes sheetExit {
    from {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
    to {
      opacity: 0;
      transform: translate3d(0, 100%, 0);
    }
  }

  .portal-layer-dialog-container {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    padding: calc(20px + var(--safe-top, 0px)) calc(20px + var(--safe-right, 0px)) calc(20px + var(--safe-bottom, 0px)) calc(20px + var(--safe-left, 0px));
    box-sizing: border-box;
  }

  .portal-layer-dialog-container > :global(*) {
    pointer-events: auto;
    animation: dialogEnter 190ms cubic-bezier(0.14, 0.95, 0.25, 1) forwards;
    will-change: transform, opacity;
  }

  .portal-layer-dialog-container.layer-closing > :global(*) {
    animation: dialogExit 160ms cubic-bezier(0.2, 0.8, 0.3, 1) forwards;
  }

  @keyframes dialogEnter {
    from {
      opacity: 0;
      transform: scale(0.93);
    }
    to {
      opacity: 1;
      transform: scale(1);
    }
  }

  @keyframes dialogExit {
    from {
      opacity: 1;
      transform: scale(1);
    }
    to {
      opacity: 0;
      transform: scale(0.95) translate3d(24px, 0, 0);
    }
  }

  .portal-layer-dropout-container {
    position: fixed;
    inset: 0;
    pointer-events: none;
  }

  .portal-dropout-backdrop {
    position: fixed;
    inset: 0;
    background: transparent;
    pointer-events: auto;
  }

  .portal-dropout-wrapper {
    pointer-events: auto;
    position: absolute;
    animation: dropoutEnter 165ms cubic-bezier(0.15, 0.98, 0.3, 1) forwards;
    will-change: transform, opacity;
    transform-origin: top left;
  }

  .portal-layer-dropout-container.layer-closing .portal-dropout-wrapper {
    animation: dropoutExit 130ms cubic-bezier(0.4, 0, 1, 1) forwards;
  }

  @keyframes dropoutEnter {
    from {
      opacity: 0;
      transform: scale(0.88);
    }
    to {
      opacity: 1;
      transform: scale(1);
    }
  }

  @keyframes dropoutExit {
    from {
      opacity: 1;
      transform: scale(1);
    }
    to {
      opacity: 0;
      transform: scale(0.9);
    }
  }

  .portal-layer-drawer-container {
    position: fixed;
    inset: 0;
    display: flex;
    justify-content: flex-end;
    pointer-events: none;
  }

  .portal-layer-drawer-container.drawer-left {
    justify-content: flex-start;
  }

  .portal-drawer-wrapper {
    position: relative;
    width: 100%;
    max-width: 420px;
    height: 100%;
    pointer-events: auto;
    overflow: hidden;
    will-change: transform;
    touch-action: pan-y;
  }

  .portal-drawer-wrapper.drawer-entering {
    animation: drawerEnter 260ms cubic-bezier(0.12, 0.95, 0.22, 1) forwards;
  }

  .portal-layer-drawer-container.drawer-left .portal-drawer-wrapper.drawer-entering {
    animation: drawerEnterLeft 240ms cubic-bezier(0.12, 0.95, 0.22, 1) forwards;
  }

  .portal-drawer-wrapper.swiping {
    animation: none !important;
  }

  .portal-layer-drawer-container.layer-closing .portal-drawer-wrapper {
    animation: drawerExit 195ms cubic-bezier(0.36, 0.05, 0.95, 0.9) forwards;
  }

  .portal-layer-drawer-container.drawer-left.layer-closing .portal-drawer-wrapper {
    animation: drawerExitLeft 195ms cubic-bezier(0.36, 0.05, 0.95, 0.9) forwards;
  }

  @keyframes drawerEnter {
    from {
      transform: translate3d(100%, 0, 0);
    }
    to {
      transform: translate3d(0, 0, 0);
    }
  }

  @keyframes drawerExit {
    from {
      transform: translate3d(0, 0, 0);
    }
    to {
      transform: translate3d(100%, 0, 0);
    }
  }

  @keyframes drawerEnterLeft {
    from {
      transform: translate3d(-100%, 0, 0);
    }
    to {
      transform: translate3d(0, 0, 0);
    }
  }

  @keyframes drawerExitLeft {
    from {
      transform: translate3d(0, 0, 0);
    }
    to {
      transform: translate3d(-100%, 0, 0);
    }
  }

  .portal-layer-viewer-container {
    position: fixed;
    inset: 0;
    pointer-events: auto;
    overflow: hidden;
    will-change: transform, opacity;
    transform-origin: center top;
  }

  .portal-layer-viewer-container.viewer-can-swipe {
    touch-action: none;
  }

  .portal-layer-viewer-container.viewer-swiping {
    transform: translate3d(0, var(--viewer-dy, 0px), 0);
    transition: none;
  }

  .portal-layer-viewer-container.viewer-finishing {
    transition: transform 240ms cubic-bezier(0.18, 0.89, 0.32, 1.12), opacity 200ms ease;
  }

  .portal-layer-viewer-container.viewer-dismissing {
    opacity: 0;
    transition: transform 210ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
  }

  .portal-layer-viewer-container.layer-closing:not(.viewer-swiping) {
    animation: viewerExit 180ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
  }

  @keyframes viewerExit {
    from {
      opacity: 1;
      transform: scale(1);
    }
    to {
      opacity: 0;
      transform: scale(0.96);
    }
  }
</style>
