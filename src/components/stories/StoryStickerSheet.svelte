<script>
  import StickerPanel from "$components/ChatWindow/Stickers/StickerPanel.svelte";

  export let close = () => {};
  export let onSelectSticker = null;
  export let onSelectEmoji = null;
  export let initialTab = "emoji";

  let isExpanded = false;
  let isDragging = false;
  let activePointerId = null;
  let startY = 0;
  let currentDy = 0;
  let suppressClick = false;

  function onHandlePointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (activePointerId !== null) return;
    activePointerId = e.pointerId ?? null;
    isDragging = true;
    startY = e.clientY;
    currentDy = 0;
    suppressClick = false;
    try {
      e.currentTarget?.setPointerCapture?.(e.pointerId);
    } catch {}
  }

  function onHandlePointerMove(e) {
    if (!isDragging) return;
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    currentDy = e.clientY - startY;
  }

  function onHandlePointerUp(e) {
    if (!isDragging) return;
    if (activePointerId !== null && e?.pointerId !== undefined && e.pointerId !== activePointerId) return;
    activePointerId = null;
    isDragging = false;
    suppressClick = currentDy < -60 || currentDy > 70;
    if (currentDy < -60) {
      isExpanded = true;
    } else if (currentDy > 70) {
      if (isExpanded) {
        isExpanded = false;
      } else {
        close();
      }
    }
    currentDy = 0;
  }

  function onHandlePointerCancel(e) {
    if (!isDragging) return;
    if (activePointerId !== null && e?.pointerId !== undefined && e.pointerId !== activePointerId) return;
    activePointerId = null;
    isDragging = false;
    currentDy = 0;
  }
  let containerEl = null;

  $: dragHeightBoostPx = !isExpanded && currentDy < 0 ? Math.min(260, -currentDy) : 0;
  $: dragTranslateY = currentDy > 0
    ? currentDy
    : (isExpanded && currentDy < 0 ? Math.max(-40, currentDy * 0.25) : 0);
  $: sheetDynamicStyle = currentDy !== 0
    ? `height: calc(${isExpanded ? "92dvh" : "58dvh"} + ${dragHeightBoostPx}px); transform: translate3d(0, ${dragTranslateY}px, 0); transition: none;`
    : "";
</script>

<div
  bind:this={containerEl}
  class="story-sticker-sheet"
  class:is-expanded={isExpanded}
  style={sheetDynamicStyle}
>
  <div
    class="sheet-handle-area"
    on:pointerdown|stopPropagation={onHandlePointerDown}
    on:pointermove={onHandlePointerMove}
    on:pointerup={onHandlePointerUp}
    on:pointercancel={onHandlePointerCancel}
    on:click={() => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      isExpanded = !isExpanded;
    }}
    role="button"
    tabindex="0"
    aria-label="Изменить размер панели стикеров"
    on:keydown={(e) => {
      if (e.key === "Enter" || e.key === " ") isExpanded = !isExpanded;
    }}
  >
    <div class="sheet-handle-bar"></div>
  </div>

  <div class="sheet-header">
    <h3>Стикеры и эмодзи</h3>
    <button type="button" class="sheet-close-btn" on:click={close} aria-label="Закрыть">
      <img src="/icons/close.svg" alt="" width="18" height="18" />
    </button>
  </div>

  <div class="sheet-content">
    <StickerPanel
      {initialTab}
      on:sendSticker={(e) => {
        onSelectSticker?.(e.detail);
        close();
      }}
      on:stickerSelect={(e) => {
        onSelectSticker?.(e.detail);
        close();
      }}
      on:insertEmoji={(e) => {
        onSelectEmoji?.(e.detail);
        close();
      }}
      on:emojiSelect={(e) => {
        onSelectEmoji?.(e.detail);
        close();
      }}
    />
  </div>
</div>

<style>
  .story-sticker-sheet {
    width: 100%;
    max-width: 560px;
    height: 58dvh;
    max-height: 100%;
    box-sizing: border-box;
    background: var(--bg-sheet, #181920);
    color: var(--text-primary, #ffffff);
    border-top-left-radius: 20px;
    border-top-right-radius: 20px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    padding-bottom: var(--safe-bottom, 0px);
    transition: height 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), transform 0.2s ease;
  }

  .story-sticker-sheet.is-expanded {
    height: 92dvh;
  }

  .sheet-handle-area {
    width: 100%;
    padding: 10px 0 4px;
    display: flex;
    justify-content: center;
    cursor: grab;
    flex-shrink: 0;
    touch-action: none;
  }

  .sheet-handle-bar {
    width: 40px;
    height: 4px;
    border-radius: 999px;
    background: var(--viewer-text-muted, rgba(255, 255, 255, 0.35));
  }

  .sheet-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 16px 10px;
    border-bottom: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08));
    flex-shrink: 0;
  }

  .sheet-header h3 {
    margin: 0;
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 600;
    color: var(--text-primary, #ffffff);
  }

  .sheet-close-btn {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: none;
    background: transparent;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    opacity: 0.75;
  }
  .sheet-close-btn:hover {
    opacity: 1;
    background: var(--viewer-control-hover, rgba(255, 255, 255, 0.12));
  }

  .sheet-content {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .sheet-content :global(.sticker-panel-wrapper) {
    height: 100% !important;
    max-height: 100% !important;
    flex: 1;
    border-top: none;
  }
</style>
