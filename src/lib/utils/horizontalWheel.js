/**
 * Svelte action that converts vertical mouse-wheel scrolling into horizontal
 * scrolling whenever the element has horizontal overflow.
 */
export function horizontalWheel(node) {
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
    }
  }

  node.addEventListener("wheel", onWheel, { passive: false });
  return {
    destroy() {
      node.removeEventListener("wheel", onWheel);
    },
  };
}
