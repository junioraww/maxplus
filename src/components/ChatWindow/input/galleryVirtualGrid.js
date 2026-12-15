/**
 * Pure virtual-grid math for the attachment gallery.
 * Renders only visible rows + overscan rows while keeping exact scrollHeight
 * via top/bottom padding spacers on the CSS grid container.
 */

export function getGalleryGridMetrics(containerWidth = 360, viewportWidth = 360) {
  const isCompact = viewportWidth <= 520;
  const columns = isCompact ? 3 : 5;
  const gap = isCompact ? 2 : 6;
  const padding = isCompact ? 0 : 2;
  const usableWidth = Math.max(120, (containerWidth || viewportWidth || 360) - padding * 2);
  const cellSize = Math.max(40, (usableWidth - gap * (columns - 1)) / columns);

  return {
    columns,
    gap,
    padding,
    cellSize,
    rowStride: cellSize + gap,
  };
}

export function computeVirtualGridWindow({
  totalItems = 0,
  columns = 3,
  cellSize = 100,
  gap = 2,
  padding = 0,
  scrollTop = 0,
  viewportHeight = 220,
  overscanRows = 2,
}) {
  if (totalItems <= 0 || columns <= 0) {
    return {
      startRow: 0,
      endRow: -1,
      startIndex: 0,
      endIndex: 0,
      topSpacer: 0,
      bottomSpacer: 0,
      totalHeight: 0,
      totalRows: 0,
      rowStride: cellSize + gap,
    };
  }

  const totalRows = Math.ceil(totalItems / columns);
  const rowStride = cellSize + gap;
  const totalHeight = totalRows * cellSize + Math.max(0, totalRows - 1) * gap + padding * 2;
  const effectiveViewport = Math.max(cellSize, viewportHeight || 220);
  const maxScrollTop = Math.max(0, totalHeight - effectiveViewport);
  const clampedScrollTop = Math.min(Math.max(0, scrollTop), maxScrollTop);
  const effectiveScrollTop = Math.max(0, clampedScrollTop - padding);

  const firstVisibleRow = Math.max(0, Math.floor(effectiveScrollTop / rowStride));
  const lastVisibleRow = Math.min(
    totalRows - 1,
    Math.floor((effectiveScrollTop + effectiveViewport) / rowStride),
  );

  const startRow = Math.max(0, firstVisibleRow - overscanRows);
  const endRow = Math.min(totalRows - 1, lastVisibleRow + overscanRows);

  const startIndex = startRow * columns;
  const endIndex = Math.min(totalItems, (endRow + 1) * columns);

  const topSpacer = startRow * rowStride;
  const bottomSpacer = Math.max(0, (totalRows - 1 - endRow) * rowStride);

  return {
    startRow,
    endRow,
    startIndex,
    endIndex,
    topSpacer,
    bottomSpacer,
    totalHeight,
    totalRows,
    rowStride,
  };
}
