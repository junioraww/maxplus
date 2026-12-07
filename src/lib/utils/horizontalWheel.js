/**
 * Svelte action that converts vertical mouse-wheel scrolling into horizontal
 * scrolling whenever the element has horizontal overflow.
 */
export function horizontalWheel(node) {
  function onWheel(e) {
    if (node.scrollWidth <= node.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      node.scrollLeft += e.deltaY;
    }
  }

  node.addEventListener("wheel", onWheel, { passive: false });
  return {
    destroy() {
      node.removeEventListener("wheel", onWheel);
    },
  };
}
