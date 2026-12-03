export const STEGO_MARKER = "\u200B";

const STEGO_URL_REGEX = /^https?:\/\/max\.ru\/([a-z0-9]+)\/([A-Za-z0-9_-]+)$/i;
const E2E_MODIFIER_REGEX = /\u200B#([a-z0-9]+):([A-Za-z0-9_-]+)$/i;

const MODIFIER_HANDLERS = {};

export function registerModifierHandler(key, handler) {
  if (key && handler && typeof handler.parse === "function") {
    MODIFIER_HANDLERS[String(key).toLowerCase()] = handler;
  }
}

function countMarkersBefore(positions, target) {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (positions[mid] < target) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

function countInsertionsBefore(cleanPositions, cleanPos, isEnd) {
  let low = 0;
  let high = cleanPositions.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const cond = isEnd ? cleanPositions[mid] < cleanPos : cleanPositions[mid] <= cleanPos;
    if (cond) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

function normalizeStegoSpans(spans, maxLen) {
  let result = [];
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    const start = Math.max(0, Math.min(span.start, maxLen));
    const end = Math.max(0, Math.min(span.end, maxLen));
    if (start >= end) continue;

    const next = [];
    for (let j = 0; j < result.length; j++) {
      const existing = result[j];
      if (existing.end <= start || existing.start >= end) {
        next.push(existing);
      } else {
        if (existing.start < start) {
          next.push({ start: existing.start, end: start, key: existing.key, value: existing.value });
        }
        if (existing.end > end) {
          next.push({ start: end, end: existing.end, key: existing.key, value: existing.value });
        }
      }
    }
    next.push({ start, end, key: span.key, value: span.value });
    next.sort((a, b) => a.start - b.start);

    const merged = [];
    for (let j = 0; j < next.length; j++) {
      const item = next[j];
      const last = merged[merged.length - 1];
      if (last && last.end >= item.start && last.key === item.key && last.value === item.value) {
        last.end = Math.max(last.end, item.end);
      } else {
        merged.push({ ...item });
      }
    }
    result = merged;
  }
  return result.map((s) => ({ ...s, length: s.end - s.start }));
}

export function parseStegoMessage(rawText, rawElements = [], options = {}) {
  if (!rawText) return { cleanText: "", colorSpans: [], modifiers: {}, elements: [] };

  const allowedScopes = Array.isArray(options?.scopes) ? new Set(options.scopes) : null;
  const elements = Array.isArray(rawElements) ? rawElements : [];
  const modifiers = {};
  let workingText = rawText;

  if (!allowedScopes || allowedScopes.has("message")) {
    const e2eMatch = workingText.match(E2E_MODIFIER_REGEX);
    if (e2eMatch) {
      const key = e2eMatch[1].toLowerCase();
      const handler = MODIFIER_HANDLERS[key];
      if (handler?.scope === "message") {
        const parsed = handler.parse(e2eMatch[2]);
        if (parsed != null) {
          modifiers[key] = parsed;
          workingText = workingText.slice(0, e2eMatch.index);
        }
      }
    }
  }

  if (elements.length === 0 || !workingText.includes(STEGO_MARKER)) {
    return {
      cleanText: workingText,
      colorSpans: [],
      modifiers,
      elements: [...elements],
    };
  }

  const detected = [];
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (
      el &&
      el.type === "LINK" &&
      Number(el.length) === 1 &&
      typeof el.attributes?.url === "string"
    ) {
      const match = el.attributes.url.match(STEGO_URL_REGEX);
      if (!match) continue;

      const key = match[1].toLowerCase();
      const handler = MODIFIER_HANDLERS[key];
      if (!handler) continue;
      const scope = handler.scope || "span";
      if (allowedScopes && !allowedScopes.has(scope)) continue;

      const rawPos = Number(el.from) || 0;
      if (workingText[rawPos] !== STEGO_MARKER) continue;

      const parsed = handler.parse(match[2]);
      if (!parsed) continue;

      detected.push({
        elementIndex: i,
        rawPos,
        key,
        scope,
        type: handler.type || key,
        parsed,
      });
    }
  }

  if (detected.length === 0) {
    return {
      cleanText: workingText,
      colorSpans: [],
      modifiers,
      elements: [...elements],
    };
  }

  detected.sort((a, b) => a.rawPos - b.rawPos);
  const stegoIndexSet = new Set(detected.map((d) => d.elementIndex));
  const markerPositions = detected.map((d) => d.rawPos);

  const textChunks = [];
  let lastRaw = 0;
  for (let i = 0; i < markerPositions.length; i++) {
    const pos = markerPositions[i];
    textChunks.push(workingText.slice(lastRaw, pos));
    lastRaw = pos + 1;
  }
  textChunks.push(workingText.slice(lastRaw));
  const cleanText = textChunks.join("");

  function mapRawToClean(rawPos) {
    const removed = countMarkersBefore(markerPositions, rawPos);
    return Math.max(0, Math.min(rawPos - removed, cleanText.length));
  }

  const colorSpans = [];
  for (let i = 0; i < detected.length; i++) {
    const d = detected[i];
    if (d.scope === "message") {
      modifiers[d.key] = d.parsed;
    } else if (d.type === "color") {
      const cleanStart = mapRawToClean(d.rawPos);
      const cleanEnd = Math.max(cleanStart, Math.min(cleanStart + d.parsed.length, cleanText.length));
      colorSpans.push({
        start: cleanStart,
        end: cleanEnd,
        color: d.parsed.value,
      });
    }
  }

  const mappedElements = [];
  for (let i = 0; i < elements.length; i++) {
    if (stegoIndexSet.has(i)) continue;
    const el = elements[i];
    if (!el || typeof el !== "object") continue;

    const rawFrom = Math.max(0, Math.min(Number(el.from) || 0, workingText.length));
    const rawLen = Math.max(0, Number(el.length) || 0);
    const rawTo = Math.min(rawFrom + rawLen, workingText.length);
    if (rawTo <= rawFrom) continue;

    const cleanFrom = mapRawToClean(rawFrom);
    const cleanTo = mapRawToClean(rawTo);
    const cleanLen = cleanTo - cleanFrom;
    if (cleanLen > 0) {
      mappedElements.push({
        ...el,
        from: cleanFrom,
        length: cleanLen,
      });
    }
  }

  return { cleanText, colorSpans, modifiers, elements: mappedElements };
}

export function encodeStegoMessage(
  cleanText = "",
  cleanElements = [],
  spanRanges = [],
  messageModifiers = {},
  options = {}
) {
  const text = typeof cleanText === "string" ? cleanText : "";
  const pendingMsgMods = [];
  if (messageModifiers && typeof messageModifiers === "object") {
    for (const [key, val] of Object.entries(messageModifiers)) {
      if (val == null) continue;
      const handler = MODIFIER_HANDLERS[key.toLowerCase()];
      if (handler?.scope === "message" && typeof handler.encodePayload === "function") {
        const payload = handler.encodePayload(val);
        if (payload) pendingMsgMods.push({ key: key.toLowerCase(), handler, payload });
      }
    }
  }

  if (!text && pendingMsgMods.length === 0) {
    return { textToSend: "", elementsToSend: [] };
  }

  const rawSpans = [];
  const inputRanges = text && Array.isArray(spanRanges) ? spanRanges : [];
  for (let i = 0; i < inputRanges.length; i++) {
    const r = inputRanges[i];
    if (!r || r.start >= r.end) continue;
    const key = String(r.key || "c").toLowerCase();
    const handler = MODIFIER_HANDLERS[key];
    if (!handler || handler.scope !== "span" || typeof handler.normalizeSpan !== "function") continue;
    const value = handler.normalizeSpan(r);
    if (!value) continue;
    const start = Math.max(0, Math.min(Number(r.start) || 0, text.length));
    const end = Math.max(0, Math.min(Number(r.end) || 0, text.length));
    if (start >= end) continue;
    rawSpans.push({ start, end, key, value });
  }

  const validSpans = text ? normalizeStegoSpans(rawSpans, text.length) : [];

  if (validSpans.length === 0 && pendingMsgMods.length === 0) {
    return {
      textToSend: text,
      elementsToSend: Array.isArray(cleanElements) ? cleanElements : [],
    };
  }

  validSpans.sort((a, b) => a.start - b.start || a.end - b.end);

  const cleanPositions = new Array(validSpans.length);
  const textChunks = [];
  let lastClean = 0;
  let currentRawLength = 0;
  const rawPositions = new Array(validSpans.length);

  for (let i = 0; i < validSpans.length; i++) {
    const span = validSpans[i];
    const prefix = text.slice(lastClean, span.start);
    textChunks.push(prefix);
    currentRawLength += prefix.length;
    rawPositions[i] = currentRawLength;
    textChunks.push(STEGO_MARKER);
    currentRawLength += 1;
    cleanPositions[i] = span.start;
    lastClean = span.start;
  }
  const tail = text.slice(lastClean);
  textChunks.push(tail);
  currentRawLength += tail.length;

  function mapCleanToRaw(cleanPos, isEnd = false) {
    const shift = countInsertionsBefore(cleanPositions, cleanPos, isEnd);
    return cleanPos + shift;
  }

  const stegoElements = new Array(validSpans.length);
  for (let i = 0; i < validSpans.length; i++) {
    const span = validSpans[i];
    const handler = MODIFIER_HANDLERS[span.key];
    stegoElements[i] = {
      type: "LINK",
      from: rawPositions[i],
      length: 1,
      attributes: {
        url: handler.encode(span.length, span.value),
      },
    };
  }

  for (const mod of pendingMsgMods) {
    if (options.encrypted) {
      const tag = `${STEGO_MARKER}#${mod.key}:${mod.payload}`;
      textChunks.push(tag);
      currentRawLength += tag.length;
    } else {
      const pos = currentRawLength;
      textChunks.push(STEGO_MARKER);
      currentRawLength += 1;
      stegoElements.push({
        type: "LINK",
        from: pos,
        length: 1,
        attributes: {
          url: `https://max.ru/${mod.key}/${mod.payload}`,
        },
      });
    }
  }

  const textToSend = textChunks.join("");

  const mappedCleanElements = [];
  const srcElements = Array.isArray(cleanElements) ? cleanElements : [];
  for (let i = 0; i < srcElements.length; i++) {
    const el = srcElements[i];
    if (!el || typeof el !== "object") continue;

    const cFrom = Math.max(0, Math.min(Number(el.from) || 0, text.length));
    const cLen = Math.max(0, Number(el.length) || 0);
    const cTo = Math.min(cFrom + cLen, text.length);
    if (cTo <= cFrom) continue;

    const rFrom = mapCleanToRaw(cFrom, false);
    const rTo = mapCleanToRaw(cTo, true);
    const rLen = rTo - rFrom;
    if (rLen <= 0) continue;

    mappedCleanElements.push({
      ...el,
      from: rFrom,
      length: rLen,
    });
  }

  const elementsToSend = [...stegoElements, ...mappedCleanElements].sort(
    (a, b) => (Number(a.from) || 0) - (Number(b.from) || 0)
  );

  return { textToSend, elementsToSend };
}
