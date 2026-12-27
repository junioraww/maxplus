import { SERVER_NAME_TO_STYLE, STYLE_KEYS } from "./constants";
import { parseStegoMessage } from "./stego";
import "./colorStego";
import "$lib/utils/bgMarker";

const WEB_LINK_PATTERN = /(?:https?:\/\/[^\s<>"'()]+|www\.[^\s<>"'()]+|\bmax\.ru\/[A-Za-z0-9_/-]+)/gi;

export function compileDisplayBlocks(rawText, rawElements = []) {
  if (!rawText) return [];

  const { cleanText, colorSpans, elements: cleanElements } = parseStegoMessage(rawText, rawElements);
  const elements = Array.isArray(cleanElements) ? cleanElements : [];
  const textLength = cleanText.length;

  const parsedRanges = [];
  let hasExplicitLinks = false;

  for (const item of elements) {
    if (!item || typeof item !== "object") continue;
    const style = SERVER_NAME_TO_STYLE[item.type];
    if (!style) continue;

    const from = Math.max(0, Math.min(Number(item.from) || 0, textLength));
    const length = Math.max(0, Number(item.length) || 0);
    const to = Math.min(from + length, textLength);
    if (to <= from) continue;

    if (style === STYLE_KEYS.LINK) {
      hasExplicitLinks = true;
    }

    parsedRanges.push({
      style,
      start: from,
      end: to,
      entityId: item.entityId ?? null,
      entityName: item.entityName ?? null,
      attributes: item.attributes ?? null,
    });
  }

  for (const span of colorSpans) {
    parsedRanges.push({
      style: STYLE_KEYS.COLOR,
      start: span.start,
      end: span.end,
      color: span.color,
    });
  }

  if (!hasExplicitLinks) {
    let match;
    WEB_LINK_PATTERN.lastIndex = 0;
    while ((match = WEB_LINK_PATTERN.exec(cleanText)) !== null) {
      const matchText = match[0];
      const start = match.index;
      const end = start + matchText.length;
      let url = matchText;
      if (!/^https?:\/\//i.test(url)) {
        url = "https://" + url;
      }
      parsedRanges.push({
        style: STYLE_KEYS.LINK,
        start,
        end,
        attributes: { url },
      });
    }
  }

  const boundarySet = new Set([0, textLength]);
  for (const range of parsedRanges) {
    boundarySet.add(range.start);
    boundarySet.add(range.end);
  }
  const splitPoints = Array.from(boundarySet).sort((a, b) => a - b);

  const flatSlices = [];
  for (let i = 0; i < splitPoints.length - 1; i++) {
    const sliceStart = splitPoints[i];
    const sliceEnd = splitPoints[i + 1];
    if (sliceEnd <= sliceStart) continue;

    const activeStyles = new Set();
    let linkUrl = null;
    let animojiId = null;
    let animojiUrl = null;
    let mentionId = null;
    let mentionName = null;
    let color = null;

    for (const range of parsedRanges) {
      if (range.start <= sliceStart && range.end >= sliceEnd) {
        if (range.style === STYLE_KEYS.COLOR && range.color) {
          color = range.color;
        } else {
          activeStyles.add(range.style);
        }
        if (range.style === STYLE_KEYS.LINK && range.attributes?.url) {
          linkUrl = range.attributes.url;
        }
        if (range.style === STYLE_KEYS.ANIMOJI) {
          if (range.entityId != null) {
            animojiId = range.entityId;
          }
          if (range.attributes?.animojiLottieUrl) {
            animojiUrl = range.attributes.animojiLottieUrl;
          }
        }
        if (range.style === STYLE_KEYS.MENTION) {
          mentionId = range.entityId;
          mentionName = range.entityName;
        }
      }
    }

    flatSlices.push({
      start: sliceStart,
      end: sliceEnd,
      text: cleanText.substring(sliceStart, sliceEnd),
      styles: activeStyles,
      color,
      linkUrl,
      animojiId,
      animojiUrl,
      mentionId,
      mentionName,
    });
  }

  const blocks = [];
  let currentBlockQuote = false;
  let currentSpans = [];

  function finalizeBlock() {
    if (!currentSpans.length) return;
    trimSpanEdges(currentSpans);
    if (currentSpans.length) {
      blocks.push({
        isQuote: currentBlockQuote,
        spans: currentSpans,
      });
    }
    currentSpans = [];
  }

  for (const slice of flatSlices) {
    const isQuote = slice.styles.has(STYLE_KEYS.QUOTE);
    if (isQuote !== currentBlockQuote) {
      finalizeBlock();
      currentBlockQuote = isQuote;
    }
    currentSpans.push(slice);
  }

  finalizeBlock();
  return blocks;
}

function trimSpanEdges(spans) {
  while (spans.length) {
    const first = spans[0];
    const trimmed = first.text.replace(/^\n+/, "");
    if (!trimmed) {
      spans.shift();
      continue;
    }
    if (trimmed !== first.text) {
      first.text = trimmed;
    }
    break;
  }

  while (spans.length) {
    const last = spans[spans.length - 1];
    const trimmed = last.text.replace(/\n+$/, "");
    if (!trimmed) {
      spans.pop();
      continue;
    }
    if (trimmed !== last.text) {
      last.text = trimmed;
    }
    break;
  }
}

export function compileBackdropSpans(rawText, rawElements = [], colorRanges = []) {
  if (!rawText) return [];

  const textLength = rawText.length;
  const elements = Array.isArray(rawElements) ? rawElements : [];

  const parsedRanges = [];
  for (const item of elements) {
    if (!item || typeof item !== "object") continue;
    const style = SERVER_NAME_TO_STYLE[item.type];
    if (!style) continue;

    const from = Math.max(0, Math.min(Number(item.from) || 0, textLength));
    const length = Math.max(0, Number(item.length) || 0);
    const to = Math.min(from + length, textLength);
    if (to <= from) continue;

    parsedRanges.push({
      style,
      start: from,
      end: to,
      linkUrl: item.attributes?.url || null,
      animojiId: style === STYLE_KEYS.ANIMOJI ? (item.entityId ?? null) : null,
      animojiUrl: style === STYLE_KEYS.ANIMOJI ? (item.attributes?.animojiLottieUrl ?? null) : null,
    });
  }

  for (const cr of (colorRanges || [])) {
    if (!cr || cr.start >= cr.end) continue;
    const color = cr.metadata?.color || cr.color;
    if (!color) continue;
    const start = Math.max(0, Math.min(Number(cr.start) || 0, textLength));
    const end = Math.max(0, Math.min(Number(cr.end) || 0, textLength));
    if (end <= start) continue;

    parsedRanges.push({
      style: STYLE_KEYS.COLOR,
      start,
      end,
      color,
    });
  }

  const boundarySet = new Set([0, textLength]);
  for (const range of parsedRanges) {
    boundarySet.add(range.start);
    boundarySet.add(range.end);
  }
  const splitPoints = Array.from(boundarySet).sort((a, b) => a - b);

  const spans = [];
  for (let i = 0; i < splitPoints.length - 1; i++) {
    const sliceStart = splitPoints[i];
    const sliceEnd = splitPoints[i + 1];
    if (sliceEnd <= sliceStart) continue;

    const activeStyles = new Set();
    let linkUrl = null;
    let animojiId = null;
    let animojiUrl = null;
    let animojiRangeKey = null;
    let color = null;

    for (const range of parsedRanges) {
      if (range.start <= sliceStart && range.end >= sliceEnd) {
        if (range.style === STYLE_KEYS.COLOR && range.color) {
          color = range.color;
        } else {
          activeStyles.add(range.style);
        }
        if (range.style === STYLE_KEYS.LINK && range.linkUrl) {
          linkUrl = range.linkUrl;
        }
        if (range.style === STYLE_KEYS.ANIMOJI) {
          if (range.animojiId != null) animojiId = range.animojiId;
          if (range.animojiUrl) animojiUrl = range.animojiUrl;
          animojiRangeKey = `${range.start}:${range.end}`;
        }
      }
    }

    const span = {
      start: sliceStart,
      end: sliceEnd,
      text: rawText.substring(sliceStart, sliceEnd),
      styles: activeStyles,
      color,
      linkUrl,
      animojiId,
      animojiUrl,
      animojiRangeKey,
    };

    const prevSpan = spans[spans.length - 1];
    if (
      prevSpan &&
      prevSpan.end === span.start &&
      animojiId != null &&
      animojiRangeKey != null &&
      prevSpan.animojiRangeKey === animojiRangeKey &&
      prevSpan.animojiId === animojiId &&
      prevSpan.styles?.has(STYLE_KEYS.ANIMOJI) &&
      activeStyles.has(STYLE_KEYS.ANIMOJI)
    ) {
      prevSpan.end = span.end;
      prevSpan.text += span.text;
      if (!prevSpan.animojiUrl && span.animojiUrl) prevSpan.animojiUrl = span.animojiUrl;
      for (const st of activeStyles) prevSpan.styles.add(st);
    } else {
      spans.push(span);
    }
  }

  return spans;
}

const EMOJI_GRAPHEME_RE = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3)(?:\uFE0F|\u200D|\p{Emoji_Modifier}|\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{E0020}-\u{E007E}]|\u{E007F})*$/u;

function splitGraphemes(text) {
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(seg.segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

/**
 * Check if compiled display blocks represent a standalone 1–4 emoji/animoji message.
 * @param {Array} blocks
 * @returns {{ isEmojiOnly: boolean, count: number, hasAnimoji: boolean }}
 */
export function analyzeEmojiOnlyBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length !== 1 || blocks[0]?.isQuote) {
    return { isEmojiOnly: false, count: 0, hasAnimoji: false };
  }

  let count = 0;
  let hasAnimoji = false;
  let textBuffer = "";

  const flushTextBuffer = () => {
    const trimmed = textBuffer.replace(/\s+/g, "");
    textBuffer = "";
    if (!trimmed) return true;
    const graphemes = splitGraphemes(trimmed);
    for (const g of graphemes) {
      if (!EMOJI_GRAPHEME_RE.test(g)) {
        return false;
      }
      count += 1;
      if (count > 4) {
        return false;
      }
    }
    return true;
  };

  for (const span of blocks[0].spans || []) {
    if (!span) continue;
    if (
      span.linkUrl ||
      span.mentionId ||
      span.styles?.has(STYLE_KEYS.CODE) ||
      span.styles?.has(STYLE_KEYS.HEADING)
    ) {
      return { isEmojiOnly: false, count: 0, hasAnimoji: false };
    }

    const isAnimoji =
      Boolean(span.styles?.has(STYLE_KEYS.ANIMOJI)) ||
      span.animojiId != null ||
      Boolean(span.animojiUrl);

    if (isAnimoji) {
      if (!flushTextBuffer()) {
        return { isEmojiOnly: false, count: 0, hasAnimoji: false };
      }
      if ((span.text || "").replace(/\s+/g, "")) {
        hasAnimoji = true;
        count += 1;
      }
    } else {
      textBuffer += span.text || "";
    }

    if (count > 4) {
      return { isEmojiOnly: false, count: 0, hasAnimoji: false };
    }
  }

  if (!flushTextBuffer()) {
    return { isEmojiOnly: false, count: 0, hasAnimoji: false };
  }

  return {
    isEmojiOnly: count >= 1 && count <= 4,
    count,
    hasAnimoji,
  };
}


