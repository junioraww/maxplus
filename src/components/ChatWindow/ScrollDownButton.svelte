<script>
  import { createEventDispatcher } from "svelte";
  import { fade } from "svelte/transition";
  import { keyboardOpen } from "$lib/stores/keyboard";

  export let showScrollDown = false;
  export let chatType = "";
  export let hasReply = false;
  export let showStickerPanel = false;
  export let unreadBadgeCount = 0;

  const dispatch = createEventDispatcher();

  function handleClick() {
    dispatch("click");
  }
</script>

{#if showScrollDown}
  <div
    in:fade={{ duration: 100 }}
    out:fade={{ duration: 100 }}
    class="scroll-down-container"
    class:nije={chatType === "CHANNEL"}
    class:vise={hasReply}
    class:with-stickers={showStickerPanel}
    class:keyboard-open={$keyboardOpen || showStickerPanel}
  >
    <button
      class="scroll-down-btn"
      on:click={handleClick}
      aria-label="Scroll to bottom"
    >
      <svg viewBox="0 0 640 640">
        <path
          fill="currentColor"
          d="M297.4 470.6C309.9 483.1 330.2 483.1 342.7 470.6L534.7 278.6C547.2 266.1 547.2 245.8 534.7 233.3C522.2 220.8 501.9 220.8 489.4 233.3L320 402.7L150.6 233.4C138.1 220.9 117.8 220.9 105.3 233.4C92.8 245.9 92.8 266.2 105.3 278.7L297.3 470.7z"
        />
      </svg>
    </button>
    {#if unreadBadgeCount > 0}
      <div class="scroll-down-badge" on:click={handleClick} role="button" tabindex="0" on:keydown={(e) => { if (e.key === 'Enter') handleClick(); }}>
        {unreadBadgeCount > 999 ? "999+" : unreadBadgeCount}
      </div>
    {/if}
  </div>
{/if}

<style>
  .scroll-down-container {
    position: absolute;
    bottom: calc(80px + var(--safe-bottom, 0px) + var(--keyboard-inset, 0px));
    right: 10px;
    width: 55px;
    height: 55px;
    z-index: var(--z-floating, 5);
    transition: bottom 0.25s cubic-bezier(0.1, 0.9, 0.2, 1);
  }

  .scroll-down-container.keyboard-open {
    bottom: calc(80px + var(--keyboard-inset, 0px));
  }

  .scroll-down-container.keyboard-open.vise {
    bottom: calc(140px + var(--keyboard-inset, 0px));
  }

  .scroll-down-container.nije {
    bottom: calc(20px + var(--safe-bottom, 0px));
  }

  .scroll-down-container.vise {
    bottom: calc(140px + var(--safe-bottom, 0px) + var(--keyboard-inset, 0px));
  }

  .scroll-down-container.with-stickers {
    bottom: calc(80px + var(--keyboard-height, 340px));
  }

  .scroll-down-container.with-stickers.vise {
    bottom: calc(140px + var(--keyboard-height, 340px));
  }

  .scroll-down-btn {
    width: 55px;
    height: 55px;
    background: var(--bg-surface-elevated);
    color: var(--icon-secondary);
    border: 1px solid var(--border-subtle);
    box-shadow: var(--shadow-card);
    border-radius: 50%;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background-color 0.15s, transform 0.1s;
  }

  .scroll-down-btn:hover {
    background: var(--bg-surface-secondary);
  }

  .scroll-down-btn svg {
    width: 36px;
  }

  .scroll-down-badge {
    position: absolute;
    top: -5px;
    left: -5px;
    min-width: 22px;
    height: 22px;
    box-sizing: border-box;
    padding: 0 5px;
    background: var(--accent-primary);
    color: var(--accent-contrast, #ffffff);
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
    line-height: 22px;
    text-align: center;
    border-radius: 11px;
    pointer-events: auto;
    cursor: pointer;
    user-select: none;
  }
</style>
