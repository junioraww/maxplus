export function normalizeRangeList(ranges, allowMerge = true) {
  if (!ranges || ranges.length <= 1) return ranges ? [...ranges] : [];
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const result = [{ ...sorted[0] }];

  for (let i = 1; i < sorted.length; i++) {
    const current = sorted[i];
    const prev = result[result.length - 1];

    const sameMetadata = JSON.stringify(prev.metadata ?? null) === JSON.stringify(current.metadata ?? null);
    const overlaps = allowMerge ? current.start <= prev.end : current.start < prev.end;

    if (overlaps && sameMetadata) {
      if (current.end > prev.end) {
        prev.end = current.end;
      }
    } else {
      result.push({ ...current });
    }
  }

  return result;
}

export function appendSpan(ranges, start, end, metadata = null, allowMerge = true) {
  if (start >= end) return ranges ? [...ranges] : [];
  let base = ranges ? [...ranges] : [];
  if (metadata && metadata.color) {
    base = clipSpan(base, start, end);
  }
  const next = [...base, { start, end, metadata }];
  return normalizeRangeList(next, allowMerge);
}

export function clipSpan(ranges, start, end) {
  if (!ranges || !ranges.length || start >= end) return ranges ? [...ranges] : [];
  const result = [];

  for (const range of ranges) {
    if (range.end <= start || range.start >= end) {
      result.push({ ...range });
      continue;
    }
    if (range.start < start) {
      result.push({
        start: range.start,
        end: start,
        metadata: range.metadata,
      });
    }
    if (range.end > end) {
      result.push({
        start: end,
        end: range.end,
        metadata: range.metadata,
      });
    }
  }

  return result;
}

export function isSpanEnclosed(ranges, start, end) {
  if (!ranges || !ranges.length || start >= end) return false;
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  let needle = start;

  for (const span of sorted) {
    if (span.start > needle) return false;
    if (span.end > needle) {
      needle = span.end;
    }
    if (needle >= end) return true;
  }

  return needle >= end;
}

export function shiftSpansOnTextChange(ranges, oldText, newText, allowMerge = true, editHint = null) {
  if (!ranges || !ranges.length) return [];
  const oldLen = oldText.length;
  const newLen = newText.length;

  let prefix = 0;
  const maxPrefix = Math.min(oldLen, newLen);
  while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) {
    prefix++;
  }
  if (
    typeof editHint === "number" &&
    Number.isFinite(editHint) &&
    editHint >= 0 &&
    newLen !== oldLen &&
    prefix > editHint
  ) {
    prefix = Math.min(editHint, maxPrefix);
  }

  let suffix = 0;
  const maxSuffix = maxPrefix - prefix;
  while (
    suffix < maxSuffix &&
    oldText[oldLen - 1 - suffix] === newText[newLen - 1 - suffix]
  ) {
    suffix++;
  }

  const editStart = prefix;
  const oldEditEnd = oldLen - suffix;
  const lengthDelta = newLen - oldLen;

  function remapPosition(pos, isEnd) {
    if (pos < editStart) return pos;
    if (pos > oldEditEnd) return pos + lengthDelta;
    if (pos === oldEditEnd) {
      if (!allowMerge && isEnd && editStart === oldEditEnd && lengthDelta > 0) {
        return pos;
      }
      return pos + lengthDelta;
    }
    return editStart;
  }

  const updated = [];
  for (const range of ranges) {
    if (!allowMerge && editStart < range.end && oldEditEnd > range.start) {
      continue;
    }
    const nextStart = remapPosition(range.start, false);
    const nextEnd = remapPosition(range.end, true);
    if (nextEnd > nextStart) {
      updated.push({
        start: nextStart,
        end: nextEnd,
        metadata: range.metadata,
      });
    }
  }

  return normalizeRangeList(updated, allowMerge);
}
