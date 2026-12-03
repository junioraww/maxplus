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
      const resp = await fetch(source);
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

  return { origBase64, blurBase64 };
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
