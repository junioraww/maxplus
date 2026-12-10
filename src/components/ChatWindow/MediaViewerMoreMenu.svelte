<script>
  export let mediaType = "PHOTO";
  export let hasMessageId = false;
  export let canGoToMessage = false;
  export let canForward = false;
  export let onShare = null;
  export let onGoToMessage = null;
  export let onForward = null;
  export let close = () => {};

  function runAction(fn) {
    close();
    if (typeof fn === "function") fn();
  }
</script>

<div class="viewer-more-menu" role="menu">
  <button
    type="button"
    class="viewer-more-item"
    on:click={() => runAction(onShare)}
  >
    <img src="/icons/export.svg" alt="" width="18" height="18" />
    <span>Поделиться</span>
  </button>

  {#if hasMessageId && canGoToMessage}
    <button
      type="button"
      class="viewer-more-item"
      on:click={() => runAction(onGoToMessage)}
    >
      <img src="/icons/reply.svg" alt="" width="18" height="18" />
      <span>Перейти к сообщению</span>
    </button>
  {/if}

  {#if canForward}
    <button
      type="button"
      class="viewer-more-item"
      on:click={() => runAction(onForward)}
    >
      <img src="/icons/forward.svg" alt="" width="18" height="18" />
      <span>{mediaType === "VIDEO" ? "Переслать видео" : "Переслать фото"}</span>
    </button>
  {/if}
</div>

<style>
  .viewer-more-menu {
    min-width: 204px;
    background: var(--dropout-bg);
    color: var(--dropout-text);
    border: 1px solid var(--dropout-border);
    border-radius: var(--dropout-radius);
    box-shadow: var(--dropout-shadow);
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    user-select: none;
  }

  .viewer-more-item {
    background: transparent;
    border: none;
    color: var(--dropout-text);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    text-align: left;
    padding: 10px 12px;
    border-radius: 10px;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 10px;
    white-space: nowrap;
    transition: background 0.14s ease;
  }

  .viewer-more-item:hover {
    background: var(--dropout-item-hover);
  }

  .viewer-more-item:active {
    background: var(--dropout-item-active);
  }

  .viewer-more-item img {
    flex-shrink: 0;
    opacity: 0.9;
  }
</style>
