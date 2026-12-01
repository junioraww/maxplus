/**
 * File type classification, visual palettes, and formatting helpers for FILE attachments.
 */

const CATEGORY_THEMES = {
  DOCS: {
    light: {
      bkg: "rgba(214, 64, 81, 0.23)",
      badge: "#D64051",
      icon: "#D64051",
      element: "rgba(214, 64, 81, 0.16)",
    },
    dark: {
      bkg: "rgba(4, 39, 80, 0.18)",
      badge: "#BD3E50",
      icon: "#F8FAFC",
      element: "rgba(210, 212, 216, 0.28)",
    },
  },
  TABLES: {
    light: {
      bkg: "rgba(20, 125, 67, 0.23)",
      badge: "#147D43",
      icon: "#147D43",
      element: "rgba(20, 125, 67, 0.16)",
    },
    dark: {
      bkg: "rgba(4, 39, 80, 0.18)",
      badge: "#167E44",
      icon: "#F8FAFC",
      element: "rgba(210, 212, 216, 0.28)",
    },
  },
  TEXTS: {
    light: {
      bkg: "rgba(31, 98, 195, 0.23)",
      badge: "#1F62C3",
      icon: "#1F62C3",
      element: "rgba(31, 98, 195, 0.16)",
    },
    dark: {
      bkg: "rgba(4, 39, 80, 0.18)",
      badge: "#2164C4",
      icon: "#F8FAFC",
      element: "rgba(210, 212, 216, 0.28)",
    },
  },
  IMAGES: {
    light: {
      bkg: "rgba(244, 90, 8, 0.23)",
      badge: "#F45A08",
      icon: "#F45A08",
      element: "rgba(244, 90, 8, 0.16)",
    },
    dark: {
      bkg: "rgba(4, 39, 80, 0.18)",
      badge: "#D6500A",
      icon: "#F8FAFC",
      element: "rgba(210, 212, 216, 0.28)",
    },
  },
  VIDEOS: {
    light: {
      bkg: "rgba(120, 68, 214, 0.23)",
      badge: "#7844D6",
      icon: "#7844D6",
      element: "rgba(120, 68, 214, 0.16)",
    },
    dark: {
      bkg: "rgba(4, 39, 80, 0.18)",
      badge: "#6338D6",
      icon: "#F8FAFC",
      element: "rgba(210, 212, 216, 0.28)",
    },
  },
  ARCHIVES: {
    light: {
      bkg: "rgba(151, 43, 171, 0.23)",
      badge: "#972BAB",
      icon: "#972BAB",
      element: "rgba(151, 43, 171, 0.16)",
    },
    dark: {
      bkg: "rgba(4, 39, 80, 0.18)",
      badge: "#952CA8",
      icon: "#F8FAFC",
      element: "rgba(210, 212, 216, 0.28)",
    },
  },
  BINS: {
    light: {
      bkg: "rgba(90, 117, 166, 0.23)",
      badge: "#5A75A6",
      icon: "#5A75A6",
      element: "rgba(90, 117, 166, 0.16)",
    },
    dark: {
      bkg: "rgba(4, 39, 80, 0.18)",
      badge: "#3B3BC7",
      icon: "#F8FAFC",
      element: "rgba(210, 212, 216, 0.28)",
    },
  },
  MUSIC: {
    light: {
      bkg: "rgba(8, 144, 214, 0.23)",
      badge: "#0890D6",
      icon: "#0890D6",
      element: "rgba(8, 144, 214, 0.16)",
    },
    dark: {
      bkg: "rgba(4, 39, 80, 0.18)",
      badge: "#1D98D6",
      icon: "#F8FAFC",
      element: "rgba(210, 212, 216, 0.28)",
    },
  },
  UNKNOWN: {
    light: {
      bkg: "rgba(24, 142, 146, 0.23)",
      badge: "#188E92",
      icon: "#188E92",
      element: "rgba(24, 142, 146, 0.16)",
    },
    dark: {
      bkg: "rgba(16, 83, 102, 0.18)",
      badge: "#125466",
      icon: "#F8FAFC",
      element: "rgba(210, 212, 216, 0.28)",
    },
  },
};

const EXTENSION_CATEGORY_MAP = {
  // DOCS (Presentations / PDF)
  PDF: "DOCS",
  PPT: "DOCS",
  PPTX: "DOCS",
  KEY: "DOCS",
  // TABLES (Spreadsheets / Data)
  XLS: "TABLES",
  XLSX: "TABLES",
  CSV: "TABLES",
  // TEXTS (Documents / Text)
  DOC: "TEXTS",
  DOCX: "TEXTS",
  TXT: "TEXTS",
  RTF: "TEXTS",
  ODT: "TEXTS",
  // IMAGES
  JPG: "IMAGES",
  JPEG: "IMAGES",
  PNG: "IMAGES",
  GIF: "IMAGES",
  BMP: "IMAGES",
  HEIC: "IMAGES",
  HEIF: "IMAGES",
  AVIF: "IMAGES",
  WEBP: "IMAGES",
  SVG: "IMAGES",
  // VIDEOS
  MP4: "VIDEOS",
  MOV: "VIDEOS",
  AVI: "VIDEOS",
  MKV: "VIDEOS",
  WEBM: "VIDEOS",
  // ARCHIVES
  ZIP: "ARCHIVES",
  RAR: "ARCHIVES",
  "7Z": "ARCHIVES",
  TAR: "ARCHIVES",
  GZ: "ARCHIVES",
  // BINS (Programs / Executables)
  EXE: "BINS",
  APK: "BINS",
  DMG: "BINS",
  BAT: "BINS",
  SH: "BINS",
  // MUSIC (Audio)
  MP3: "MUSIC",
  WAV: "MUSIC",
  AAC: "MUSIC",
  OGG: "MUSIC",
  FLAC: "MUSIC",
};

/**
 * Extract lowercase extension without leading dot from a filename or path.
 * @param {string} name
 * @returns {string}
 */
export function extractFileExtension(name) {
  if (!name || typeof name !== "string") return "";
  const cleaned = name.trim().replace(/^["']+|["']+$/g, "");
  const base = cleaned.split(/[\\/]/).pop() || "";
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "";
  return base.slice(dotIdx + 1).trim();
}

/**
 * Classify a file by its filename (and optional MIME fallback).
 * @param {string} name
 * @param {string} [mime]
 */
export function classifyFile(name, mime = "") {
  let ext = extractFileExtension(name);
  const upperExt = ext.toUpperCase();
  let category = EXTENSION_CATEGORY_MAP[upperExt] || null;

  if (!category && mime && typeof mime === "string") {
    const lowerMime = mime.toLowerCase();
    if (lowerMime.startsWith("image/")) category = "IMAGES";
    else if (lowerMime.startsWith("video/")) category = "VIDEOS";
    else if (lowerMime.startsWith("audio/")) category = "MUSIC";
    else if (lowerMime === "application/pdf") {
      category = "DOCS";
      if (!ext) ext = "pdf";
    }
  }

  if (!category) category = "UNKNOWN";

  let extLabel;
  if (category !== "UNKNOWN") {
    extLabel = upperExt === "JPEG" ? "JPG" : upperExt || category.slice(0, 4);
  } else if (ext && ext.length <= 4) {
    extLabel = ext.toUpperCase();
  } else {
    extLabel = "file";
  }

  const palette = CATEGORY_THEMES[category] || CATEGORY_THEMES.UNKNOWN;

  return {
    category,
    ext: ext.toLowerCase(),
    extLabel,
    palette,
    isImage: category === "IMAGES",
    isVideo: category === "VIDEOS",
    isAudio: category === "MUSIC",
  };
}

/**
 * Format byte count into a compact human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
export function formatFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Truncate long filenames in the middle so the extension stays visible.
 * @param {string} name
 * @param {number} [maxLen]
 * @returns {string}
 */
export function middleTruncateFilename(name, maxLen = 32) {
  if (!name || typeof name !== "string") return "Файл";
  if (name.length <= maxLen) return name;

  const dotIdx = name.lastIndexOf(".");
  const hasExt = dotIdx > 0 && name.length - dotIdx <= 8;
  const extPart = hasExt ? name.slice(dotIdx) : "";
  const stem = hasExt ? name.slice(0, dotIdx) : name;

  const available = Math.max(6, maxLen - extPart.length - 1);
  const headLen = Math.ceil(available * 0.6);
  const tailLen = Math.max(2, available - headLen);

  return `${stem.slice(0, headLen)}…${stem.slice(-tailLen)}${extPart}`;
}
