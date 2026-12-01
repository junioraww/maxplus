<script>
  import { classifyFile } from "$lib/utils/fileTypeUtils";

  export let name = "";
  export let mime = "";
  export let size = 40;
  /** @type {"ready" | "download" | "progress"} */
  export let state = "ready";
  /** @type {number | null} 0..100 when state === "progress", or null for indeterminate */
  export let progress = null;

  $: info = classifyFile(name, mime);
  $: dark = info.palette.dark;
  $: light = info.palette.light;
  $: isFaded = state === "download" || state === "progress";
  $: clampedProgress =
    progress !== null && Number.isFinite(progress)
      ? Math.max(4, Math.min(100, progress))
      : null;

  // Progress ring geometry (r = 11 in 24x24 viewBox -> circumference ~ 69.115)
  const RING_C = 2 * Math.PI * 10;
  $: dashOffset =
    clampedProgress !== null ? RING_C * (1 - clampedProgress / 100) : RING_C * 0.72;
</script>

<div
  class="ft-root"
  style="
    width: {size}px;
    height: {size}px;
    --ft-bkg-dark: {dark.bkg};
    --ft-badge-dark: {dark.badge};
    --ft-icon-dark: {dark.icon};
    --ft-elem-dark: {dark.element};
    --ft-bkg-light: {light.bkg};
    --ft-badge-light: {light.badge};
    --ft-icon-light: {light.icon};
    --ft-elem-light: {light.element};
  "
>
  <div class="ft-sheet-wrap" class:is-faded={isFaded}>
    <svg
      class="ft-sheet-svg"
      viewBox="0 0 28 36"
      fill="none"
      aria-hidden="true"
    >
      <!-- Base paper tint for contrast on any bubble -->
      <path
        class="ft-paper-base"
        d="M0 10C0 3.5 3.5 0 10 0H17.2C18.6 0 19.9 0.55 20.9 1.5L26.5 7.1C27.45 8.1 28 9.4 28 10.8V26C28 32.5 24.5 36 18 36H10C3.5 36 0 32.5 0 26V10Z"
      />
      <!-- Category foreground tint -->
      <path
        class="ft-paper-tint"
        d="M0 10C0 3.5 3.5 0 10 0H17.2C18.6 0 19.9 0.55 20.9 1.5L26.5 7.1C27.45 8.1 28 9.4 28 10.8V26C28 32.5 24.5 36 18 36H10C3.5 36 0 32.5 0 26V10Z"
      />
      <!-- Folded corner -->
      <path
        class="ft-paper-corner"
        d="M17.5 0.15C18.8 0.3 19.95 0.9 20.85 1.8L26.2 7.15C27.1 8.05 27.7 9.2 27.85 10.5H21.5C19.3 10.5 17.5 8.7 17.5 6.5V0.15Z"
      />
    </svg>

    <div class="ft-badge">
      <span class="ft-badge-text">{info.extLabel}</span>
    </div>
  </div>

  {#if state === "download"}
    <div class="ft-overlay" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 4v11" />
        <path d="M7.5 11.5L12 16l4.5-4.5" />
        <path d="M5 19.5h14" />
      </svg>
    </div>
  {:else if state === "progress"}
    <div class="ft-overlay" aria-hidden="true">
      <svg class="ft-progress-svg" class:is-spinning={clampedProgress === null} viewBox="0 0 24 24" width="24" height="24">
        <circle
          class="ft-progress-track"
          cx="12"
          cy="12"
          r="10"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        />
        <circle
          class="ft-progress-arc"
          cx="12"
          cy="12"
          r="10"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-dasharray={RING_C}
          stroke-dashoffset={dashOffset}
          transform="rotate(-90 12 12)"
        />
        <path
          d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6"
          stroke="currentColor"
          stroke-width="1.9"
          stroke-linecap="round"
        />
      </svg>
    </div>
  {/if}
</div>

<style>
  .ft-root {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    user-select: none;
    --ft-bkg: var(--ft-bkg-dark);
    --ft-badge: var(--ft-badge-dark);
    --ft-icon: var(--ft-icon-dark);
    --ft-elem: var(--ft-elem-dark);
    --ft-paper-base: rgba(255, 255, 255, 0.45);
  }

  :global(html[data-theme="light"]) .ft-root {
    --ft-bkg: var(--ft-bkg-light);
    --ft-badge: var(--ft-badge-light);
    --ft-icon: var(--ft-icon-light);
    --ft-elem: var(--ft-elem-light);
    --ft-paper-base: rgba(255, 255, 255, 0.64);
  }

  .ft-sheet-wrap {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: opacity 0.18s ease;
  }

  .ft-sheet-wrap.is-faded .ft-sheet-svg {
    opacity: 0.35;
  }

  .ft-sheet-wrap.is-faded .ft-badge {
    opacity: 0;
  }

  .ft-sheet-svg {
    width: 70%;
    height: 90%;
    display: block;
  }

  .ft-paper-base {
    fill: var(--ft-paper-base);
  }

  .ft-paper-tint {
    fill: var(--ft-bkg);
  }

  .ft-paper-corner {
    fill: var(--ft-elem);
  }

  .ft-badge {
    position: absolute;
    left: 10%;
    right: 10%;
    bottom: 18%;
    height: 36%;
    min-height: 13px;
    border-radius: 4px;
    background: var(--ft-badge);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 2px;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.14);
  }

  .ft-badge-text {
    color: #ffffff;
    font-size: 9px;
    font-weight: 700;
    line-height: 1;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: clip;
  }

  .ft-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--ft-icon);
    pointer-events: none;
  }

  .ft-progress-track {
    opacity: 0.25;
  }

  .ft-progress-svg.is-spinning .ft-progress-arc {
    transform-origin: center;
    animation: ft-spin 0.9s linear infinite;
  }

  @keyframes ft-spin {
    from {
      transform: rotate(-90deg);
    }
    to {
      transform: rotate(270deg);
    }
  }
</style>
