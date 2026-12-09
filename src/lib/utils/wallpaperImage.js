import { getAssetUrl, getProxiedMediaUrl } from "$lib/utils/images";

const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_INPUT_DIM = 12000;

/**
 * Fast pure-JS 2-pass box/stack approximation blur on RGBA ImageData.
 * Works identically across WebKitGTK, WKWebView, WebView2, and Android WebView.
 */
function stackBlurImageData(imageData, radius) {
  const r = Math.max(0, Math.min(48, Math.round(radius)));
  if (r < 1) return imageData;

  const { width: w, height: h, data } = imageData;
  const tmp = new Uint8ClampedArray(data.length);
  const div = r * 2 + 1;

  for (let pass = 0; pass < 2; pass++) {
    // Horizontal pass
    for (let y = 0; y < h; y++) {
      let rSum = 0, gSum = 0, bSum = 0;
      const row = y * w;
      for (let i = -r; i <= r; i++) {
        const idx = (row + Math.max(0, Math.min(w - 1, i))) * 4;
        rSum += data[idx];
        gSum += data[idx + 1];
        bSum += data[idx + 2];
      }
      for (let x = 0; x < w; x++) {
        const out = (row + x) * 4;
        tmp[out] = (rSum / div) | 0;
        tmp[out + 1] = (gSum / div) | 0;
        tmp[out + 2] = (bSum / div) | 0;
        tmp[out + 3] = 255;

        const addIdx = (row + Math.min(w - 1, x + r + 1)) * 4;
        const subIdx = (row + Math.max(0, x - r)) * 4;
        rSum += data[addIdx] - data[subIdx];
        gSum += data[addIdx + 1] - data[subIdx + 1];
        bSum += data[addIdx + 2] - data[subIdx + 2];
      }
    }

    // Vertical pass
    for (let x = 0; x < w; x++) {
      let rSum = 0, gSum = 0, bSum = 0;
      for (let i = -r; i <= r; i++) {
        const idx = (Math.max(0, Math.min(h - 1, i)) * w + x) * 4;
        rSum += tmp[idx];
        gSum += tmp[idx + 1];
        bSum += tmp[idx + 2];
      }
      for (let y = 0; y < h; y++) {
        const out = (y * w + x) * 4;
        data[out] = (rSum / div) | 0;
        data[out + 1] = (gSum / div) | 0;
        data[out + 2] = (bSum / div) | 0;
        data[out + 3] = 255;

        const addIdx = (Math.min(h - 1, y + r + 1) * w + x) * 4;
        const subIdx = (Math.max(0, y - r) * w + x) * 4;
        rSum += tmp[addIdx] - tmp[subIdx];
        gSum += tmp[addIdx + 1] - tmp[subIdx + 1];
        bSum += tmp[addIdx + 2] - tmp[subIdx + 2];
      }
    }
  }
  return imageData;
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode wallpaper image"));
    img.src = src;
  });
}

async function resolveSourceToImage(source) {
  if (source instanceof Blob) {
    if (source.size > MAX_INPUT_BYTES) {
      throw new Error("Image exceeds 25MB limit");
    }
    const url = URL.createObjectURL(source);
    try {
      return await loadImageElement(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (typeof source === "string" && source.length > 0) {
    if (source.startsWith("data:") || source.startsWith("blob:")) {
      return await loadImageElement(source);
    }
    try {
      let fetchTarget = source;
      if (source.startsWith("http://") || source.startsWith("https://")) {
        fetchTarget = (await getAssetUrl(source).catch(() => null)) || getProxiedMediaUrl(source);
        if (!fetchTarget) {
          throw new Error("Failed to resolve cached wallpaper URL");
        }
      }
      const resp = await fetch(fetchTarget);
      if (resp.ok) {
        const blob = await resp.blob();
        if (blob.size > MAX_INPUT_BYTES) {
          throw new Error("Image exceeds 25MB limit");
        }
        const objUrl = URL.createObjectURL(blob);
        try {
          return await loadImageElement(objUrl);
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      }
    } catch {
      // Fallback to direct image load if fetch is blocked
    }
    return await loadImageElement(source);
  }
  throw new Error("Unsupported image source");
}

function drawResized(img, maxDim) {
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  if (!sw || !sh || sw > MAX_INPUT_DIM || sh > MAX_INPUT_DIM) {
    throw new Error("Invalid or oversized image dimensions");
  }
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return { canvas, ctx, w, h };
}

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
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
  return [h * 60, s, l];
}

function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(1, s));
  l = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (v) =>
    Math.max(0, Math.min(255, Math.round((v + m) * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function extractWallpaperBubblePalette(srcCanvas) {
  const sampleSize = 48;
  const sc = document.createElement("canvas");
  sc.width = sampleSize;
  sc.height = sampleSize;
  const sctx = sc.getContext("2d", { willReadFrequently: true });
  sctx.drawImage(srcCanvas, 0, 0, sampleSize, sampleSize);
  const { data } = sctx.getImageData(0, 0, sampleSize, sampleSize);

  const bins = Array.from({ length: 24 }, () => ({ w: 0, hSin: 0, hCos: 0, s: 0, l: 0 }));
  let satWeightTotal = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (s < 0.14 || l < 0.08 || l > 0.92) continue;
    const w = 0.25 + s * 1.75;
    const binIdx = Math.min(23, Math.floor(h / 15));
    const rad = (h * Math.PI) / 180;
    bins[binIdx].w += w;
    bins[binIdx].hSin += Math.sin(rad) * w;
    bins[binIdx].hCos += Math.cos(rad) * w;
    bins[binIdx].s += s * w;
    bins[binIdx].l += l * w;
    satWeightTotal += w;
  }

  if (satWeightTotal < 12) {
    return {
      dark: {
        bubbleIn: "#2a2c35",
        bubbleOut: "linear-gradient(135deg, #4b5568 0%, #68748a 100%)",
      },
      light: {
        bubbleIn: "#ffffff",
        bubbleOut: "linear-gradient(135deg, #3e4756 0%, #586478 100%)",
      },
    };
  }

  const ranked = bins
    .filter((b) => b.w > 0)
    .map((b) => ({
      w: b.w,
      h: ((Math.atan2(b.hSin, b.hCos) * 180) / Math.PI + 360) % 360,
      s: b.s / b.w,
      l: b.l / b.w,
    }))
    .sort((a, b) => b.w - a.w);

  const peak1 = ranked[0];
  const hueDist = (a, b) => {
    const d = Math.abs(a - b);
    return Math.min(d, 360 - d);
  };
  const peak2 =
    ranked.find((p) => hueDist(p.h, peak1.h) >= 32 && p.w >= peak1.w * 0.26) || {
      h: (peak1.h + 26) % 360,
      s: peak1.s,
      l: Math.min(0.62, peak1.l + 0.08),
    };

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

  const darkC1 = hslToHex(peak1.h, clamp(peak1.s, 0.45, 0.82), clamp(peak1.l, 0.38, 0.50));
  const darkC2 = hslToHex(peak2.h, clamp(peak2.s, 0.45, 0.84), clamp(peak2.l + 0.05, 0.44, 0.56));
  const darkIn = hslToHex(peak1.h, Math.min(0.28, peak1.s * 0.45), 0.20);

  const lightC1 = hslToHex(peak1.h, clamp(peak1.s, 0.48, 0.84), clamp(peak1.l, 0.36, 0.48));
  const lightC2 = hslToHex(peak2.h, clamp(peak2.s, 0.48, 0.84), clamp(peak2.l + 0.04, 0.42, 0.52));
  const lightIn = hslToHex(peak1.h, Math.min(0.18, peak1.s * 0.25), 0.97);

  return {
    dark: {
      bubbleIn: darkIn,
      bubbleOut: `linear-gradient(135deg, ${darkC1} 0%, ${darkC2} 100%)`,
    },
    light: {
      bubbleIn: lightIn,
      bubbleOut: `linear-gradient(135deg, ${lightC1} 0%, ${lightC2} 100%)`,
    },
  };
}

/**
 * Strips all EXIF/GPS metadata by re-encoding on canvas, and optionally pre-bakes
 * a blurred copy so ChatWindow never runs live CSS filter: blur().
 */
export async function sanitizeAndBakeWallpaper(
  source,
  { blurPx = 0, maxOrigDim = 1920, maxBlurDim = 768 } = {},
) {
  const img = await resolveSourceToImage(source);
  const { canvas: origCanvas } = drawResized(img, maxOrigDim);
  const origBase64 = origCanvas.toDataURL("image/jpeg", 0.88);
  const adaptiveBubbles = extractWallpaperBubblePalette(origCanvas);

  let blurBase64 = null;
  const clampedBlur = Math.max(0, Math.min(24, Number(blurPx) || 0));
  if (clampedBlur > 0) {
    const { canvas: blurCanvas, ctx, w, h } = drawResized(img, maxBlurDim);
    const scaleFactor = Math.max(w, h) / 768;
    const effectiveRadius = Math.max(1, Math.round(clampedBlur * 1.15 * scaleFactor));
    const imgData = ctx.getImageData(0, 0, w, h);
    stackBlurImageData(imgData, effectiveRadius);
    ctx.putImageData(imgData, 0, 0);
    blurBase64 = blurCanvas.toDataURL("image/jpeg", 0.86);
  }

  return { origBase64, blurBase64, adaptiveBubbles };
}

/**
 * Re-bakes blur from an already-sanitized base64/asset source without re-saving _orig.
 */
export async function bakeBlurOnly(source, blurPx, maxBlurDim = 768) {
  const clampedBlur = Math.max(0, Math.min(24, Number(blurPx) || 0));
  if (clampedBlur <= 0) return null;
  const img = await resolveSourceToImage(source);
  const { canvas, ctx, w, h } = drawResized(img, maxBlurDim);
  const scaleFactor = Math.max(w, h) / 768;
  const effectiveRadius = Math.max(1, Math.round(clampedBlur * 1.15 * scaleFactor));
  const imgData = ctx.getImageData(0, 0, w, h);
  stackBlurImageData(imgData, effectiveRadius);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.86);
}
