const BLOCK_SURFACE_SELECTOR = [
  ".bubble",
  ".chat-item",
  ".pinned-chat",
  ".settings-card",
  ".section-card",
  ".card",
  "[data-snow-surface]",
].join(", ");

const driftListeners = new Map();

export function registerDriftTarget(surfaceId, handler) {
  if (!surfaceId || typeof handler !== "function") return () => {};
  let set = driftListeners.get(surfaceId);
  if (!set) {
    set = new Set();
    driftListeners.set(surfaceId, set);
  }
  set.add(handler);
  return () => {
    set.delete(handler);
    if (set.size === 0) driftListeners.delete(surfaceId);
  };
}

export function emitDriftHit(surfaceId, localX, amount) {
  const set = driftListeners.get(surfaceId);
  if (!set) return;
  for (const fn of set) {
    fn(localX, amount);
  }
}

export function readSnowThemeTokens() {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return {
      flakeColor: "rgba(255, 255, 255, 0.9)",
      flakeGlow: "rgba(210, 232, 255, 0.35)",
      driftFill: "rgba(242, 247, 255, 0.95)",
      driftHighlight: "rgba(255, 255, 255, 1)",
      driftShadow: "rgba(15, 23, 42, 0.24)",
    };
  }
  const styles = getComputedStyle(document.documentElement);
  const pick = (name, fallback) => {
    const v = styles.getPropertyValue(name)?.trim();
    return v || fallback;
  };
  return {
    flakeColor: pick("--snow-flake-color", "rgba(255, 255, 255, 0.9)"),
    flakeGlow: pick("--snow-flake-glow", "rgba(210, 232, 255, 0.35)"),
    driftFill: pick("--snow-drift-fill", "rgba(242, 247, 255, 0.95)"),
    driftHighlight: pick("--snow-drift-highlight", "rgba(255, 255, 255, 1)"),
    driftShadow: pick("--snow-drift-shadow", "rgba(15, 23, 42, 0.24)"),
  };
}

export function createFlakeSprite(radius, color, glow) {
  const pad = Math.ceil(radius * 2);
  const size = pad * 2;
  const off = document.createElement("canvas");
  off.width = size;
  off.height = size;
  const octx = off.getContext("2d");
  if (!octx) return off;

  const grad = octx.createRadialGradient(pad, pad, radius * 0.15, pad, pad, pad);
  grad.addColorStop(0, color);
  grad.addColorStop(0.55, color);
  grad.addColorStop(0.8, glow);
  grad.addColorStop(1, "rgba(255, 255, 255, 0)");

  octx.fillStyle = grad;
  octx.beginPath();
  octx.arc(pad, pad, pad, 0, Math.PI * 2);
  octx.fill();
  return off;
}

export function collectDriftTargets(rootEl, containerRect) {
  if (!rootEl || !containerRect) return [];
  const nodes = rootEl.querySelectorAll("[data-snow-drift]");
  const targets = [];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (el.closest("[inert]")) continue;
    const id = el.getAttribute("data-snow-drift");
    if (!id) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 20) continue;
    targets.push({
      id,
      left: rect.left - containerRect.left,
      right: rect.right - containerRect.left,
      top: rect.bottom - containerRect.top,
    });
  }
  return targets;
}

export function collectBlockTopEdges(rootEl, containerRect, maxItems = 32) {
  if (!rootEl || !containerRect) return [];
  const nodes = rootEl.querySelectorAll(BLOCK_SURFACE_SELECTOR);
  const edges = [];
  const viewTop = containerRect.top + 8;
  const viewBottom = containerRect.bottom - 28;

  for (let i = 0; i < nodes.length && edges.length < maxItems; i++) {
    const el = nodes[i];
    if (el.closest("[inert]")) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 44 || rect.height < 18) continue;
    if (rect.top < viewTop || rect.top > viewBottom) continue;
    if (rect.right <= containerRect.left + 8 || rect.left >= containerRect.right - 8) continue;

    edges.push({
      left: rect.left - containerRect.left + 6,
      right: rect.right - containerRect.left - 6,
      top: rect.top - containerRect.top,
    });
  }
  return edges;
}
