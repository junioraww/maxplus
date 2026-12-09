export const STORY_FILTERS = [
  { id: "none", name: "Обычный", css: "none" },
  { id: "warm", name: "Теплый", css: "sepia(0.3) saturate(1.4)" },
  { id: "cool", name: "Холодный", css: "hue-rotate(190deg) saturate(1.2)" },
  { id: "bw", name: "Ч/Б", css: "grayscale(1)" },
  { id: "cyber", name: "Кибер", css: "contrast(1.3) saturate(1.8) hue-rotate(90deg)" },
  { id: "vintage", name: "Винтаж", css: "sepia(0.5) contrast(1.1) brightness(0.95)" }
];

export function applyFilterToImageData(imageData, filterId) {
  if (!filterId || filterId === "none") return;
  const d = imageData.data;
  const len = d.length;

  if (filterId === "warm") {
    for (let i = 0; i < len; i += 4) {
      d[i] = Math.min(255, d[i] * 1.15 + 10);
      d[i + 1] = Math.min(255, d[i + 1] * 1.05);
      d[i + 2] = Math.max(0, d[i + 2] * 0.85 - 5);
    }
  } else if (filterId === "cool") {
    for (let i = 0; i < len; i += 4) {
      d[i] = Math.max(0, d[i] * 0.85);
      d[i + 1] = Math.min(255, d[i + 1] * 1.02);
      d[i + 2] = Math.min(255, d[i + 2] * 1.2 + 10);
    }
  } else if (filterId === "bw") {
    for (let i = 0; i < len; i += 4) {
      const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      d[i] = g;
      d[i + 1] = g;
      d[i + 2] = g;
    }
  } else if (filterId === "cyber") {
    for (let i = 0; i < len; i += 4) {
      d[i] = Math.min(255, d[i] * 1.25);
      d[i + 1] = Math.min(255, d[i + 1] * 1.15);
      d[i + 2] = Math.min(255, d[i + 2] * 1.35 + 15);
    }
  } else if (filterId === "vintage") {
    for (let i = 0; i < len; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      d[i] = Math.min(255, (r * 0.393) + (g * 0.769) + (b * 0.189));
      d[i + 1] = Math.min(255, (r * 0.349) + (g * 0.686) + (b * 0.168));
      d[i + 2] = Math.min(255, (r * 0.272) + (g * 0.534) + (b * 0.131));
    }
  }
}

export function drawDoodleStrokes(ctx, strokes, logicalWidth, logicalHeight, options = {}) {
  if (!ctx || !Array.isArray(strokes) || strokes.length === 0) return;
  const cropRect = options.cropRect || null;
  const hasCrop =
    cropRect &&
    (cropRect.w < 0.999 || cropRect.h < 0.999 || cropRect.x > 0.001 || cropRect.y > 0.001);
  const cx = hasCrop ? cropRect.x : 0;
  const cy = hasCrop ? cropRect.y : 0;
  const cw = hasCrop ? Math.max(0.01, cropRect.w) : 1;
  const ch = hasCrop ? Math.max(0.01, cropRect.h) : 1;

  const mapPoint = (pt) => {
    const nx = pt.nx !== undefined ? pt.nx : pt.x / Math.max(1, options.sourceWidth || logicalWidth);
    const ny = pt.ny !== undefined ? pt.ny : pt.y / Math.max(1, options.sourceHeight || logicalHeight);
    return {
      x: ((nx - cx) / cw) * logicalWidth,
      y: ((ny - cy) / ch) * logicalHeight,
    };
  };

  for (const stroke of strokes) {
    if (!stroke?.points?.length) continue;
    const baseWidth = stroke.sizeNorm
      ? stroke.sizeNorm * (logicalWidth / cw)
      : (stroke.size || 6) * (logicalWidth / (Math.max(1, options.sourceWidth || logicalWidth) * cw));
    const size = Math.max(1, baseWidth);

    if (stroke.type === "arrow" && stroke.points.length >= 2) {
      const start = mapPoint(stroke.points[0]);
      const end = mapPoint(stroke.points[1]);
      const angle = Math.atan2(end.y - start.y, end.x - start.x);
      const headLen = Math.max(12, size * 3);
      ctx.save();
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = size;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(end.x - headLen * Math.cos(angle - Math.PI / 6), end.y - headLen * Math.sin(angle - Math.PI / 6));
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(end.x - headLen * Math.cos(angle + Math.PI / 6), end.y - headLen * Math.sin(angle + Math.PI / 6));
      ctx.stroke();
      ctx.restore();
    } else if (stroke.points.length === 1) {
      const p = mapPoint(stroke.points[0]);
      ctx.save();
      ctx.fillStyle = stroke.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, size / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else {
      ctx.save();
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = size;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      const first = mapPoint(stroke.points[0]);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < stroke.points.length; i++) {
        const prev = mapPoint(stroke.points[i - 1]);
        const curr = mapPoint(stroke.points[i]);
        const xc = (curr.x + prev.x) / 2;
        const yc = (curr.y + prev.y) / 2;
        ctx.quadraticCurveTo(prev.x, prev.y, xc, yc);
      }
      const last = mapPoint(stroke.points[stroke.points.length - 1]);
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
      ctx.restore();
    }
  }
}

export async function renderStoryLayersToCanvas(
  ctx,
  layers,
  canvasWidth,
  canvasHeight,
  previewWidth = 360,
  doodleCanvas = null,
  cropRect = null,
  doodleImage = null,
  doodleStrokes = null,
) {
  const hasCrop =
    cropRect &&
    (cropRect.w < 0.999 || cropRect.h < 0.999 || cropRect.x > 0.001 || cropRect.y > 0.001);
  const cx = hasCrop ? cropRect.x : 0;
  const cy = hasCrop ? cropRect.y : 0;
  const cw = hasCrop ? Math.max(0.01, cropRect.w) : 1;
  const ch = hasCrop ? Math.max(0.01, cropRect.h) : 1;

  if (Array.isArray(doodleStrokes) && doodleStrokes.length > 0) {
    drawDoodleStrokes(ctx, doodleStrokes, canvasWidth, canvasHeight, {
      cropRect: hasCrop ? cropRect : null,
      sourceWidth: previewWidth,
    });
  } else {
    const doodleEl =
      doodleImage ||
      (doodleCanvas && typeof doodleCanvas.hasContent === "function" && doodleCanvas.hasContent()
        ? doodleCanvas.getCanvas()
        : null);

    if (doodleEl && doodleEl.width > 0 && doodleEl.height > 0) {
      if (hasCrop) {
        ctx.drawImage(
          doodleEl,
          cx * doodleEl.width,
          cy * doodleEl.height,
          cw * doodleEl.width,
          ch * doodleEl.height,
          0,
          0,
          canvasWidth,
          canvasHeight,
        );
      } else {
        ctx.drawImage(doodleEl, 0, 0, canvasWidth, canvasHeight);
      }
    }
  }

  if (!Array.isArray(layers) || layers.length === 0) return;

  const exportScale = canvasWidth / ((previewWidth || 360) * cw);

  for (const layer of layers) {
    const lx = ((layer.x - cx) / cw) * canvasWidth;
    const ly = ((layer.y - cy) / ch) * canvasHeight;
    const lScale = layer.scale || 1;
    const lRot = ((layer.rotation || 0) * Math.PI) / 180;

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(lRot);
    ctx.scale(lScale, lScale);

    if (layer.type === "text") {
      const fontPx = Math.max(12, Math.round(19 * exportScale));
      ctx.font = `600 ${fontPx}px ${layer.fontFamily || "sans-serif"}`;
      const targetBoxW = layer.boxWidth ? layer.boxWidth * exportScale : Math.round(240 * exportScale);
      const words = (layer.text || "").split(" ");
      const lines = [];
      let currentLine = "";

      for (const word of words) {
        const testLine = currentLine ? `${currentLine} ${word}` : word;
        const testWidth = ctx.measureText(testLine).width;
        if (testWidth > targetBoxW - Math.round(28 * exportScale) && currentLine) {
          lines.push(currentLine);
          currentLine = word;
        } else {
          currentLine = testLine;
        }
      }
      if (currentLine) lines.push(currentLine);

      const lineHeight = Math.round(fontPx * 1.3);
      const paddingX = Math.round(14 * exportScale);
      const paddingY = Math.round(8 * exportScale);
      let maxLineWidth = 0;
      for (const l of lines) {
        maxLineWidth = Math.max(maxLineWidth, ctx.measureText(l).width);
      }
      const boxW = Math.max(targetBoxW, maxLineWidth + paddingX * 2);
      const boxH = lines.length * lineHeight + paddingY * 2;

      if (layer.bg && layer.bg !== "transparent") {
        ctx.fillStyle = layer.bg;
        ctx.beginPath();
        const radius = Math.round(10 * exportScale);
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, radius);
        } else {
          ctx.rect(-boxW / 2, -boxH / 2, boxW, boxH);
        }
        ctx.fill();
      } else {
        ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
        ctx.shadowBlur = Math.round(4 * exportScale);
      }

      ctx.fillStyle = layer.color || "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const startY = -boxH / 2 + paddingY + lineHeight / 2;
      lines.forEach((lineText, idx) => {
        ctx.fillText(lineText, 0, startY + idx * lineHeight);
      });
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
    } else if (layer.type === "sticker") {
      const stickerSrc = layer.sticker?.url || layer.sticker?.lottieUrl || layer.stickerUrl;
      if (stickerSrc) {
        const sImg = new Image();
        sImg.crossOrigin = "anonymous";
        sImg.src = stickerSrc;
        await new Promise((resolve) => {
          sImg.onload = resolve;
          sImg.onerror = resolve;
        });
        if (sImg.width && sImg.height) {
          const sw = Math.round(120 * exportScale);
          const sh = sw * (sImg.height / sImg.width);
          ctx.drawImage(sImg, -sw / 2, -sh / 2, sw, sh);
        }
      } else if (layer.sticker?.emoji) {
        ctx.font = `${Math.round(80 * exportScale)}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(layer.sticker.emoji, 0, 0);
      }
    } else if (layer.type === "emoji") {
      ctx.font = `${Math.round(64 * exportScale)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(layer.emoji, 0, 0);
    }
    ctx.restore();
  }
}
