export const MIN_FONT_TIER = -1;
export const MAX_FONT_TIER = 6;
export const DEFAULT_FONT_TIER = 1;

let activeFontTier = DEFAULT_FONT_TIER;

const TIER_TABLES = {
  msgSize: [13, 15, 17, 19, 21, 24, 28, 32],
  msgLine: [16, 20, 22, 24, 24, 28, 32, 36],
  msgTrack: ["0.0192em", "0.01em", "0.0088em", "0em", "0em", "0em", "0em", "0em"],

  bodySize: [13, 14, 16, 18, 19, 20, 21, 24],
  bodyLine: [16, 16, 20, 24, 24, 24, 24, 28],
  bodyTrack: ["0.0115em", "0.0107em", "0.0094em", "0em", "0em", "0em", "0em", "0em"],

  compactSize: [12, 13, 15, 17, 18, 19, 20, 20],
  compactLine: [14, 16, 20, 24, 24, 24, 24, 24],
  compactTrack: ["0.0125em", "0.0115em", "0.01em", "0em", "0em", "0em", "0em", "0em"],

  subtitleSize: [11, 12, 13, 14, 15, 16, 17, 17],
  subtitleLine: [12, 14, 16, 16, 20, 20, 20, 20],
  subtitleTrack: ["0.0182em", "0.0167em", "0.0154em", "0.0143em", "0.0133em", "0.0125em", "0.0118em", "0.0118em"],

  captionSize: [11, 11, 11, 12, 13, 14, 15, 16],
  captionLine: [14, 14, 14, 14, 16, 20, 20, 20],

  metaSize: [10, 10, 10, 11, 12, 14, 16, 18],
  metaLine: [12, 12, 12, 14, 16, 18, 20, 20],
};

export function clampFontTier(tier) {
  const n = Math.round(Number(tier));
  if (!Number.isFinite(n)) return DEFAULT_FONT_TIER;
  return Math.max(MIN_FONT_TIER, Math.min(MAX_FONT_TIER, n));
}

export function resolveFontTierFromLegacyPx(px) {
  const n = Number(px);
  if (!Number.isFinite(n)) return DEFAULT_FONT_TIER;
  if (n === 15) return DEFAULT_FONT_TIER;
  let bestTier = DEFAULT_FONT_TIER;
  let bestDiff = Infinity;
  for (let i = 0; i < TIER_TABLES.msgSize.length; i++) {
    const diff = Math.abs(TIER_TABLES.msgSize[i] - n);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestTier = i - 1;
    }
  }
  return bestTier;
}

export function getMsgFontSizeForTier(tier) {
  const idx = clampFontTier(tier) + 1;
  return TIER_TABLES.msgSize[idx];
}

export function getActiveTypographyMetrics() {
  const tier = clampFontTier(activeFontTier);
  const idx = tier + 1;
  return {
    tier,
    msgSize: TIER_TABLES.msgSize[idx],
    msgLine: TIER_TABLES.msgLine[idx],
    compactSize: TIER_TABLES.compactSize[idx],
    compactLine: TIER_TABLES.compactLine[idx],
    subtitleSize: TIER_TABLES.subtitleSize[idx],
    subtitleLine: TIER_TABLES.subtitleLine[idx],
  };
}

export function applyTypographyTier(tier) {
  const clamped = clampFontTier(tier);
  activeFontTier = clamped;
  if (typeof document === "undefined") return;
  const idx = clamped + 1;
  const root = document.documentElement.style;
  root.setProperty("--msg-font-size", `${TIER_TABLES.msgSize[idx]}px`);
  root.setProperty("--msg-line-height", `${TIER_TABLES.msgLine[idx]}px`);
  root.setProperty("--msg-letter-spacing", TIER_TABLES.msgTrack[idx]);
  root.setProperty("--font-size-body-dynamic", `${TIER_TABLES.bodySize[idx]}px`);
  root.setProperty("--line-height-body-dynamic", `${TIER_TABLES.bodyLine[idx]}px`);
  root.setProperty("--letter-spacing-body-dynamic", TIER_TABLES.bodyTrack[idx]);
  root.setProperty("--font-size-compact-dynamic", `${TIER_TABLES.compactSize[idx]}px`);
  root.setProperty("--line-height-compact-dynamic", `${TIER_TABLES.compactLine[idx]}px`);
  root.setProperty("--letter-spacing-compact-dynamic", TIER_TABLES.compactTrack[idx]);
  root.setProperty("--font-size-subtitle-dynamic", `${TIER_TABLES.subtitleSize[idx]}px`);
  root.setProperty("--line-height-subtitle-dynamic", `${TIER_TABLES.subtitleLine[idx]}px`);
  root.setProperty("--letter-spacing-subtitle-dynamic", TIER_TABLES.subtitleTrack[idx]);
  root.setProperty("--font-size-caption-dynamic", `${TIER_TABLES.captionSize[idx]}px`);
  root.setProperty("--line-height-caption-dynamic", `${TIER_TABLES.captionLine[idx]}px`);
  root.setProperty("--font-size-meta-dynamic", `${TIER_TABLES.metaSize[idx]}px`);
  root.setProperty("--line-height-meta-dynamic", `${TIER_TABLES.metaLine[idx]}px`);
}
