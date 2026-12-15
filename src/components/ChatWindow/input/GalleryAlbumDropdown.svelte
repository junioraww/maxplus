<script>
  import { onMount, onDestroy, tick } from "svelte";
  import { getLocalMediaUrl } from "$lib/utils/mediaAttachments";

  export let albums = [];
  export let activeAlbumId = "all";
  export let onSelect = null;
  export let returnFocusEl = null;
  export let close = null;
  export let onClose = null;

  let listEl = null;
  let restoredFocus = false;

  function restoreTriggerFocus() {
    if (restoredFocus) return;
    restoredFocus = true;
    if (returnFocusEl && returnFocusEl.isConnected && typeof returnFocusEl.focus === "function") {
      requestAnimationFrame(() => {
        if (returnFocusEl?.isConnected) {
          returnFocusEl.focus();
        }
      });
    }
  }

  function dismiss() {
    if (typeof close === "function") close();
    if (typeof onClose === "function") onClose();
    restoreTriggerFocus();
  }

  onDestroy(() => {
    restoreTriggerFocus();
  });

  function handlePick(album) {
    if (typeof onSelect === "function") {
      onSelect(album);
    }
    dismiss();
  }

  function getOptionButtons() {
    if (!listEl) return [];
    return Array.from(listEl.querySelectorAll('button[role="option"]'));
  }

  function handleListKeydown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
      return;
    }
    const buttons = getOptionButtons();
    if (buttons.length === 0) return;

    const currentIdx = buttons.indexOf(document.activeElement);
    let nextIdx = -1;
    if (e.key === "ArrowDown") {
      nextIdx = currentIdx >= 0 ? (currentIdx + 1) % buttons.length : 0;
    } else if (e.key === "ArrowUp") {
      nextIdx = currentIdx >= 0 ? (currentIdx - 1 + buttons.length) % buttons.length : buttons.length - 1;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = buttons.length - 1;
    } else {
      return;
    }
    e.preventDefault();
    buttons[nextIdx]?.focus();
  }

  onMount(async () => {
    await tick();
    const buttons = getOptionButtons();
    const activeIdx = albums.findIndex((a) => a.id === activeAlbumId);
    const target = buttons[activeIdx >= 0 ? activeIdx : 0];
    target?.focus();
  });
</script>

<div
  bind:this={listEl}
  class="album-dropdown-card"
  role="listbox"
  aria-label="Выбор альбома"
  tabindex="-1"
  on:keydown={handleListKeydown}
>
  {#each albums as album (album.id)}
    {@const isActive = album.id === activeAlbumId}
    <button
      type="button"
      class="album-row"
      class:is-active={isActive}
      role="option"
      aria-selected={isActive}
      on:click={() => handlePick(album)}
    >
      <div class="album-cover">
        {#if album.cover_path}
          <img
            src={getLocalMediaUrl(album.cover_path)}
            alt={album.name}
            class="album-cover-img"
            loading="lazy"
            decoding="async"
          />
        {:else}
          <span
            class="mask-icon album-fallback-icon"
            style="-webkit-mask-image: url('/icons/gallery.svg'); mask-image: url('/icons/gallery.svg');"
          ></span>
        {/if}
      </div>

      <div class="album-meta">
        <span class="album-name">{album.name}</span>
        <span class="album-count">{album.count}</span>
      </div>

      {#if isActive}
        <span
          class="mask-icon album-check-icon"
          style="-webkit-mask-image: url('/icons/check.svg'); mask-image: url('/icons/check.svg');"
        ></span>
      {/if}
    </button>
  {/each}
</div>

<style>
  .album-dropdown-card {
    position: relative;
    z-index: var(--z-dropdown);
    width: 260px;
    max-width: calc(100vw - 24px);
    max-height: min(340px, 60vh);
    overflow-y: auto;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 14px;
    padding: 6px;
    box-shadow: 0 12px 32px var(--bg-overlay);
    display: flex;
    flex-direction: column;
    gap: 2px;
    box-sizing: border-box;
    overscroll-behavior: contain;
  }

  .album-row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 8px;
    border: none;
    border-radius: 10px;
    background: transparent;
    color: var(--text-primary);
    cursor: pointer;
    text-align: left;
    transition: background 0.14s ease;
  }

  .album-row:hover {
    background: var(--bg-hover);
  }

  .album-row.is-active {
    background: var(--accent-subtle);
  }

  .album-cover {
    width: 40px;
    height: 40px;
    border-radius: 8px;
    background: var(--bg-surface-secondary);
    overflow: hidden;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .album-cover-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .album-fallback-icon {
    width: 20px;
    height: 20px;
    background-color: var(--text-muted);
  }

  .album-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .album-name {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .album-count {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-muted);
  }

  .album-check-icon {
    width: 16px;
    height: 16px;
    background-color: var(--accent-primary);
    flex-shrink: 0;
  }
</style>
