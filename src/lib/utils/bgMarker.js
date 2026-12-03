import {
  registerModifierHandler,
  parseStegoMessage,
  encodeStegoMessage,
} from "$lib/formatting/stego";

const MAGIC_MASK = 0x05;

function clampInt(val, min, max) {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function checksum4(n0, n1, n2, n3) {
  return (n0 ^ n1 ^ n2 ^ n3 ^ 0x0a) & 0x0f;
}

function encodeNibbles(settings = {}) {
  const dim = clampInt((Number(settings.dim ?? 0.2) / 0.85) * 15, 0, 15);
  const blur = clampInt((Number(settings.blur ?? 0) / 24) * 15, 0, 15);
  const parallax = settings.parallax ? 1 : 0;
  const ox = clampInt(((Number(settings.offsetX ?? 0) + 1) / 2) * 15, 0, 15);

  const n0 = dim & 0x0f;
  const n1 = blur & 0x0f;
  const n2 = ox & 0x0f;
  const n3 = ((MAGIC_MASK & 0x07) << 1) | parallax;
  const n4 = checksum4(n0, n1, n2, n3);

  return [n0, n1, n2, n3, n4];
}

function decodeNibbles(n0, n1, n2, n3, n4) {
  if ([n0, n1, n2, n3, n4].some((n) => !Number.isInteger(n) || n < 0 || n > 15)) {
    return null;
  }
  if (((n3 >> 1) & 0x07) !== MAGIC_MASK) return null;
  if (checksum4(n0, n1, n2, n3) !== n4) return null;

  return {
    dim: Number(((n0 / 15) * 0.85).toFixed(2)),
    blur: Math.round((n1 / 15) * 24),
    offsetX: Number(((n2 / 15) * 2 - 1).toFixed(2)),
    parallax: (n3 & 1) === 1,
  };
}

function decodeHex5(hex) {
  if (!hex || hex.length !== 5) return null;
  return decodeNibbles(
    parseInt(hex[0], 16),
    parseInt(hex[1], 16),
    parseInt(hex[2], 16),
    parseInt(hex[3], 16),
    parseInt(hex[4], 16)
  );
}

registerModifierHandler("w", {
  scope: "message",
  type: "wallpaper",
  encodePayload: (settings) => encodeNibbles(settings).map((n) => n.toString(16)).join(""),
  parse: (payload) => decodeHex5(payload),
});

export function encodeBgMarker(caption = "", settings = {}, options = {}) {
  const { textToSend, elementsToSend } = encodeStegoMessage(
    caption,
    [],
    [],
    { w: settings },
    options
  );
  return { text: textToSend, elements: elementsToSend };
}

export function parseBgMarker(text, elements = []) {
  return parseStegoMessage(text, elements, { scopes: ["message"] }).modifiers.w ?? null;
}

export function stripBgMarkerElements(text, elements = []) {
  const { cleanText, elements: cleanElements } = parseStegoMessage(text, elements, {
    scopes: ["message"],
  });
  return { cleanText, elements: cleanElements };
}

export function buildE2eBgMeta(settings = {}) {
  return {
    v: 1,
    dim: Number(Math.max(0, Math.min(0.85, Number(settings.dim ?? 0.2))).toFixed(2)),
    blur: Math.max(0, Math.min(24, Math.round(Number(settings.blur ?? 0)))),
    parallax: Boolean(settings.parallax),
    offsetX: Number(Math.max(-1, Math.min(1, Number(settings.offsetX ?? 0))).toFixed(2)),
    offsetY: Number(Math.max(-1, Math.min(1, Number(settings.offsetY ?? 0))).toFixed(2)),
  };
}
