/**
 * Svelte action that:
 * 1. Converts vertical mouse-wheel scrolling into horizontal scrolling.
 * 2. Enables mouse drag-to-scroll on horizontally overflowing toolbars.
 * 3. Updates data-scroll-left / data-scroll-right attributes so CSS can
 *    render subtle edge-fade overflow indicators.
 */
export function horizontalWheel(node) {
  let isMouseDown = false;
  let startX = 0;
  let startScrollLeft = 0;
  let didDrag = false;

  function updateOverflowAttrs() {
    const canLeft = node.scrollLeft > 2;
    const canRight = node.scrollLeft + node.clientWidth < node.scrollWidth - 2;
    node.dataset.scrollLeft = canLeft ? "1" : "0";
    node.dataset.scrollRight = canRight ? "1" : "0";
  }

  function onWheel(e) {
    if (node.scrollWidth <= node.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      let delta = e.deltaY;
      if (e.deltaMode === 1) {
        const lineHeight = parseFloat(getComputedStyle(node).lineHeight) || 16;
        delta *= lineHeight;
      } else if (e.deltaMode === 2) {
        delta *= node.clientWidth || window.innerWidth;
      }
      node.scrollLeft += delta;
      updateOverflowAttrs();
    }
  }

  function onPointerDown(e) {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    if (node.scrollWidth <= node.clientWidth) return;
    isMouseDown = true;
    didDrag = false;
    startX = e.clientX;
    startScrollLeft = node.scrollLeft;
  }

  function onPointerMove(e) {
    if (!isMouseDown) return;
    const dx = e.clientX - startX;
    if (!didDrag && Math.abs(dx) > 5) {
      didDrag = true;
    }
    if (didDrag) {
      node.scrollLeft = startScrollLeft - dx;
      updateOverflowAttrs();
    }
  }

  function onPointerUp() {
    isMouseDown = false;
  }

  function onClickCapture(e) {
    if (didDrag) {
      e.preventDefault();
      e.stopPropagation();
      didDrag = false;
    }
  }

  node.addEventListener("wheel", onWheel, { passive: false });
  node.addEventListener("scroll", updateOverflowAttrs, { passive: true });
  node.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerUp);
  node.addEventListener("click", onClickCapture, true);

  let ro = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(updateOverflowAttrs);
    ro.observe(node);
  }
  const rafId = typeof requestAnimationFrame !== "undefined" ? requestAnimationFrame(updateOverflowAttrs) : null;

  return {
    destroy() {
      if (rafId !== null && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(rafId);
      if (ro) ro.disconnect();
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("scroll", updateOverflowAttrs);
      node.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      node.removeEventListener("click", onClickCapture, true);
    },
  };
}
