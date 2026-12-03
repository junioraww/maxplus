import {
  STEGO_MARKER,
  registerModifierHandler,
  parseStegoMessage,
  encodeStegoMessage,
} from "./stego";

export const COLOR_MARKER = STEGO_MARKER;
export { registerModifierHandler, parseStegoMessage, encodeStegoMessage };

registerModifierHandler("c", {
  scope: "span",
  type: "color",
  normalizeSpan: (range) => {
    const rawColor = String(range?.metadata?.color || range?.color || "").trim();
    if (!rawColor) return null;
    const hexMatch = rawColor.replace(/^#/, "").match(/^([a-fA-F0-9]{6})$|^([a-fA-F0-9]{3})$/);
    if (!hexMatch) return null;
    return (
      hexMatch[1] ||
      hexMatch[2][0] + hexMatch[2][0] + hexMatch[2][1] + hexMatch[2][1] + hexMatch[2][2] + hexMatch[2][2]
    ).toUpperCase();
  },
  encode: (len, val) => `https://max.ru/c/${len}-${val}`,
  parse: (payload) => {
    const m = String(payload || "").match(/^(\d+)-([0-9a-fA-F]{6})$/);
    if (!m) return null;
    const targetLen = parseInt(m[1], 10);
    if (!Number.isFinite(targetLen) || targetLen <= 0) return null;
    return { length: targetLen, value: `#${m[2].toUpperCase()}` };
  },
});

export function parseStegoColors(rawText, rawElements = []) {
  const { cleanText, colorSpans, elements } = parseStegoMessage(rawText, rawElements);
  return { cleanText, colorSpans, elements };
}

export function hexToRgb(hex) {
  if (!hex || typeof hex !== "string") return null;
  const m =
    hex.trim().replace(/^#/, "").match(/^([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i) ||
    hex.trim().replace(/^#/, "").match(/^([a-f\d])([a-f\d])([a-f\d])$/i);
  if (!m) return null;
  return [
    parseInt(m[1].length === 1 ? m[1] + m[1] : m[1], 16),
    parseInt(m[2].length === 1 ? m[2] + m[2] : m[2], 16),
    parseInt(m[3].length === 1 ? m[3] + m[3] : m[3], 16),
  ];
}

export function rgbToHex(r, g, b) {
  const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

export function hsvToRgb(h, s, v) {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const [r, g, b] = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i % 6];
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

export function rgbToHsv(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h;
  const v = max;
  const d = max - min;
  const s = max === 0 ? 0 : d / max;
  if (max === min) {
    h = 0;
  } else {
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h, s, v];
}

export function getContrastStyle(hex, isMe = false) {
  return "text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);";
}
