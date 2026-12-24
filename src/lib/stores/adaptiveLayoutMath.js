export const MIN_LEFT_COL_WIDTH = 260;
export const MAX_LEFT_COL_WIDTH = 540;
export const MIN_MAIN_COL_WIDTH = 380;
export const COMPACT_LEFT_COL_WIDTH = 74;
export const COMPACT_COLLAPSE_THRESHOLD = 130;
export const COMPACT_EXPAND_THRESHOLD = 160;
export const SPLIT_BODY_MIN_WIDTH = MIN_LEFT_COL_WIDTH + MIN_MAIN_COL_WIDTH;
export const RAIL_AUTO_MIN_WIDTH = 720;
export const TABLET_MAX_WIDTH = 959;
export const DEFAULT_FOLDERS_RAIL_WIDTH = 72;
export const MIN_FOLDERS_RAIL_WIDTH = 56;
export const MAX_FOLDERS_RAIL_WIDTH = 180;
export const DEFAULT_LEFT_RATIO = 0.30;

export const DEFAULT_PREFS = {
  leftRatio: null,
  isCompactLeft: false,
  foldersRailWidth: DEFAULT_FOLDERS_RAIL_WIDTH,
  foldersLayout: "auto",
  chatListDensity: "comfortable",
};

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function computeAdaptiveMetrics(vw, prefs = DEFAULT_PREFS) {
  const width = Number.isFinite(vw) && vw > 0 ? Math.round(vw) : 1024;
  const foldersLayout =
    prefs?.foldersLayout === "rail" || prefs?.foldersLayout === "tabs"
      ? prefs.foldersLayout
      : "auto";
  const chatListDensity = prefs?.chatListDensity === "compact" ? "compact" : "comfortable";

  const deviceTier =
    width < SPLIT_BODY_MIN_WIDTH
      ? "mobile"
      : width <= TABLET_MAX_WIDTH
        ? "tablet"
        : "desktop";

  const isSplitMode = width >= SPLIT_BODY_MIN_WIDTH;

  let showFoldersRail = false;
  if (isSplitMode) {
    if (foldersLayout === "rail") {
      showFoldersRail = width >= SPLIT_BODY_MIN_WIDTH + MIN_FOLDERS_RAIL_WIDTH;
    } else if (foldersLayout === "auto") {
      showFoldersRail = width >= RAIL_AUTO_MIN_WIDTH;
    }
  }

  let foldersRailWidth = 0;
  if (showFoldersRail) {
    const rawRail = Number.isFinite(prefs?.foldersRailWidth)
      ? prefs.foldersRailWidth
      : DEFAULT_FOLDERS_RAIL_WIDTH;
    const maxRailForViewport = Math.max(
      MIN_FOLDERS_RAIL_WIDTH,
      Math.min(MAX_FOLDERS_RAIL_WIDTH, width - SPLIT_BODY_MIN_WIDTH)
    );
    foldersRailWidth = clamp(Math.round(rawRail), MIN_FOLDERS_RAIL_WIDTH, maxRailForViewport);
  }

  const bodyWidth = Math.max(0, width - foldersRailWidth);

  if (!isSplitMode) {
    return {
      viewportWidth: width,
      deviceTier,
      isSplitMode: false,
      showFoldersRail: false,
      foldersRailWidth: 0,
      bodyWidth: width,
      leftColumnWidth: width,
      chatColumnWidth: width,
      maxLeftWidth: width,
      isCompactLeft: false,
      foldersLayout,
      chatListDensity,
    };
  }

  const isCompactLeft = Boolean(prefs?.isCompactLeft);
  const maxLeftWidth = Math.max(
    MIN_LEFT_COL_WIDTH,
    Math.min(MAX_LEFT_COL_WIDTH, bodyWidth - MIN_MAIN_COL_WIDTH)
  );

  let leftColumnWidth;
  if (isCompactLeft) {
    leftColumnWidth = COMPACT_LEFT_COL_WIDTH;
  } else {
    const ratio =
      Number.isFinite(prefs?.leftRatio) && prefs.leftRatio > 0
        ? prefs.leftRatio
        : DEFAULT_LEFT_RATIO;
    const target = Math.round(bodyWidth * ratio);
    leftColumnWidth = clamp(target, MIN_LEFT_COL_WIDTH, maxLeftWidth);
  }

  const chatColumnWidth = Math.max(MIN_MAIN_COL_WIDTH, bodyWidth - leftColumnWidth);

  return {
    viewportWidth: width,
    deviceTier,
    isSplitMode: true,
    showFoldersRail,
    foldersRailWidth,
    bodyWidth,
    leftColumnWidth,
    chatColumnWidth,
    maxLeftWidth,
    isCompactLeft,
    foldersLayout,
    chatListDensity,
  };
}

export function resolveLeftDragState(rawPx, bodyWidth, wasCompact) {
  const maxLeftWidth = Math.max(
    MIN_LEFT_COL_WIDTH,
    Math.min(MAX_LEFT_COL_WIDTH, bodyWidth - MIN_MAIN_COL_WIDTH)
  );
  if (wasCompact) {
    if (rawPx >= COMPACT_EXPAND_THRESHOLD) {
      return {
        isCompact: false,
        width: clamp(Math.round(rawPx), MIN_LEFT_COL_WIDTH, maxLeftWidth),
      };
    }
    return { isCompact: true, width: COMPACT_LEFT_COL_WIDTH };
  }
  if (rawPx < COMPACT_COLLAPSE_THRESHOLD) {
    return { isCompact: true, width: COMPACT_LEFT_COL_WIDTH };
  }
  return {
    isCompact: false,
    width: clamp(Math.round(rawPx), MIN_LEFT_COL_WIDTH, maxLeftWidth),
  };
}

export function resolveRailDragWidth(rawPx, viewportWidth) {
  const maxRail = Math.max(
    MIN_FOLDERS_RAIL_WIDTH,
    Math.min(MAX_FOLDERS_RAIL_WIDTH, viewportWidth - SPLIT_BODY_MIN_WIDTH)
  );
  return clamp(Math.round(rawPx), MIN_FOLDERS_RAIL_WIDTH, maxRail);
}
