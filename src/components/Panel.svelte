<script>
  import { createEventDispatcher } from "svelte";
  import { flip } from "svelte/animate";
  import { quintOut, cubicOut } from "svelte/easing";
  import { fade, fly } from "svelte/transition";
  import { panelConfig, CATALOG, pluginPanelItems } from "$lib/stores/panel";
  import { openSheet } from "$lib/services/layerManager";
  import PanelAddSheet from "$components/PanelAddSheet.svelte";
  import { getMountStore } from "$lib/plugins/mount-registry";
  import PluginMountSlot from "$components/plugins/PluginMountSlot.svelte";
  import { currentRealChats } from "$lib/stores/api";
  import { derived } from "svelte/store";
  import { getChatInfo } from "$lib/stores/messages";
  import Session from "$lib/stores/session";
  import { effectiveSnowConfig } from "$lib/stores/clientSettings";
  import SnowDriftBar from "$components/common/SnowDriftBar.svelte";

  const pluginNavTop = getMountStore("nav:top");
  const pluginNavItems = getMountStore("nav:item");
  const pluginNavBottom = getMountStore("nav:bottom");

  const dispatch = createEventDispatcher();

  export let pages = [];
  export let active = 0;
  export let isSplitMode = false;
  export let isCompact = false;

  let isEditing = false;
  let draggingIndex = null;
  let dragOriginX = 0;
  let dragOriginY = 0;
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let longPressTimer = null;
  let startX = 0;
  let startY = 0;
  let isLongPressTriggered = false;
  let lastReorderTime = 0;
  const REORDER_COOLDOWN = 110;

  $: currentDefault = $panelConfig.defaultItem;
  const unreadChatsCount = derived(currentRealChats, (ids, set) => {
    let total = 0;
    let initializing = true;
    const unsubscribe = ids.map(id => {
      let unread = false;
      return getChatInfo(id).subscribe(/** @param {{newMessages?: number} | null} chat */ chat => {
        const next = Number(chat?.newMessages || 0) > 0;
        if (unread === next) return;
        unread = next;
        total += next ? 1 : -1;
        if (!initializing) set(total);
      });
    });
    initializing = false;
    set(total);
    return () => unsubscribe.forEach(stop => stop());
  }, 0);
  $: availableCatalogItems = [
    ...Object.values(CATALOG),
    ...Array.from($pluginPanelItems.values()),
  ].filter((item) => !pages.some((p) => p.id === item.id));

  function handleClick(index, page) {
    if (isEditing || isLongPressTriggered) return;
    dispatch("open", { index, page });
  }

  function beginDrag(index, pt) {
    draggingIndex = index;
    dragOriginX = pt.clientX;
    dragOriginY = pt.clientY;
    dragOffsetX = 0;
    dragOffsetY = 0;
  }

  function startLongPress(index, e) {
    const pt = e.touches ? e.touches[0] : e;
    if (isEditing) {
      beginDrag(index, pt);
      return;
    }
    isLongPressTriggered = false;
    startX = pt.clientX;
    startY = pt.clientY;

    if (longPressTimer) clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => {
      isEditing = true;
      isLongPressTriggered = true;
      beginDrag(index, pt);
      if (typeof navigator !== "undefined" && navigator.vibrate) {
        try {
          navigator.vibrate(35);
        } catch {}
      }
    }, 450);
  }

  function cancelLongPress(e) {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  function handlePointerMove(e) {
    const pt = e.touches ? e.touches[0] : e;
    if (!pt) return;

    if (!isEditing) {
      if (longPressTimer) {
        if (Math.abs(pt.clientX - startX) > 10 || Math.abs(pt.clientY - startY) > 10) {
          clearTimeout(longPressTimer);
          longPressTimer = null;
        }
      }
      return;
    }

    if (draggingIndex === null) return;
    if (e.type.startsWith("touch") && e.cancelable) {
      e.preventDefault();
    }

    const clientX = pt.clientX;
    dragOffsetX = clientX - dragOriginX;
    const rawY = pt.clientY - dragOriginY;
    dragOffsetY = Math.max(-36, Math.min(18, rawY));

    if (Date.now() - lastReorderTime < REORDER_COOLDOWN) return;

    const wrappers = Array.from(document.querySelectorAll(".panel .option-wrapper"));
    if (wrappers.length === 0 || draggingIndex < 0 || draggingIndex >= wrappers.length) return;

    const currentWrapper = wrappers[draggingIndex];
    const currentSlotLeft = currentWrapper.offsetLeft;
    const currentSlotWidth = currentWrapper.offsetWidth;
    const draggedCenterX = currentSlotLeft + currentSlotWidth / 2 + dragOffsetX;

    let hoverIndex = draggingIndex;
    if (draggingIndex > 0) {
      const prevWrapper = wrappers[draggingIndex - 1];
      if (draggedCenterX < prevWrapper.offsetLeft + prevWrapper.offsetWidth * 0.55) {
        hoverIndex = draggingIndex - 1;
      }
    }
    if (hoverIndex === draggingIndex && draggingIndex < wrappers.length - 1) {
      const nextWrapper = wrappers[draggingIndex + 1];
      if (draggedCenterX > nextWrapper.offsetLeft + nextWrapper.offsetWidth * 0.45) {
        hoverIndex = draggingIndex + 1;
      }
    }

    if (hoverIndex !== draggingIndex && hoverIndex >= 0 && hoverIndex < pages.length) {
      const targetWrapper = wrappers[hoverIndex];
      const slotShiftX = targetWrapper.offsetLeft - currentSlotLeft;
      dragOriginX += slotShiftX;
      dragOffsetX = clientX - dragOriginX;

      const nextIds = pages.map((p) => p.id);
      const [moved] = nextIds.splice(draggingIndex, 1);
      nextIds.splice(hoverIndex, 0, moved);
      draggingIndex = hoverIndex;
      lastReorderTime = Date.now();
      panelConfig.reorder(nextIds);
    }
  }

  function handlePointerEnd() {
    cancelLongPress();
    draggingIndex = null;
    dragOffsetX = 0;
    dragOffsetY = 0;
    setTimeout(() => {
      isLongPressTriggered = false;
    }, 100);
  }

  function exitEditing() {
    isEditing = false;
    draggingIndex = null;
  }

  function handleRemove(e, pageId) {
    e.stopPropagation();
    if (pageId === "settings") return;
    panelConfig.removeItem(pageId);
  }

  function handleSetDefault(e, pageId) {
    e.stopPropagation();
    panelConfig.setDefaultItem(pageId);
  }

  function handleAddItem(catalogId) {
    panelConfig.addItem(catalogId);
  }

  function openAddSheet() {
    openSheet(PanelAddSheet, { onAdd: handleAddItem });
  }
</script>

<svelte:window
  on:mouseup={handlePointerEnd}
  on:mousemove={handlePointerMove}
  on:touchend={handlePointerEnd}
  on:touchmove|nonpassive={handlePointerMove}
/>

{#if isEditing}
  <div class="edit-backdrop" on:click={exitEditing} transition:fade={{ duration: 180 }}></div>
{/if}

<div
  class="panel-container"
  class:editing={isEditing}
  class:split-mode={isSplitMode}
  class:compact={isSplitMode && isCompact}
>
  {#if $effectiveSnowConfig.active && $effectiveSnowConfig.scope === "everywhere" && !isEditing && $Session.openedChats.length === 0}
    <SnowDriftBar surface="panel" />
  {/if}
  {#if isEditing}
    <div class="edit-toolbar" transition:fly={{ y: 20, duration: 200, easing: cubicOut }}>
      <button
        class="toolbar-btn add-btn"
        disabled={availableCatalogItems.length === 0}
        on:click|stopPropagation={openAddSheet}
      >
        <span class="toolbar-plus-icon" aria-hidden="true" style="-webkit-mask-image: url('/icons/plus.svg'); mask-image: url('/icons/plus.svg');"></span>
        <span>Добавить</span>
      </button>

      <span class="toolbar-hint">Зажмите и тяните</span>

      <button class="toolbar-btn done-btn" on:click|stopPropagation={exitEditing}>
        <span>Готово</span>
      </button>
    </div>
  {/if}

  <div class="panel">
    {#each $pluginNavTop as item (item.id)}
      <PluginMountSlot {item} context={{}} className="plugin-nav-wrapper plugin-nav-top" />
    {/each}

    {#each pages as page, index (page.id || page.name)}
      <div
        animate:flip={{ duration: draggingIndex === index ? 0 : 220, easing: quintOut }}
        class="option-wrapper"
        class:shaking={isEditing && draggingIndex !== index}
        class:dragging={draggingIndex === index}
        style={draggingIndex === index
          ? `transform: translate3d(${dragOffsetX}px, ${dragOffsetY}px, 0) scale(1.08);`
          : ""}
        data-index={index}
        on:mousedown={(e) => startLongPress(index, e)}
        on:touchstart|passive={(e) => startLongPress(index, e)}
      >
        <div
          class="option"
          class:active={index === active && !isEditing}
          class:editing-item={isEditing}
          on:click={() => handleClick(index, page)}
        >
          {#if isEditing}
            <button
              class="star-badge"
              class:is-default={currentDefault === page.id}
              title={currentDefault === page.id ? "Главная страница" : "Сделать главной"}
              on:click|stopPropagation={(e) => handleSetDefault(e, page.id)}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill={currentDefault === page.id ? "var(--status-warning)" : "none"}
                stroke={currentDefault === page.id ? "var(--status-warning)" : "var(--text-muted)"}
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
              </svg>
            </button>

            {#if page.id !== "settings"}
              <button
                class="remove-badge"
                title="Удалить из меню"
                on:click|stopPropagation={(e) => handleRemove(e, page.id)}
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </button>
            {:else}
              <div class="lock-badge" title="Настройки нельзя удалить">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                  <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                </svg>
              </div>
            {/if}
          {/if}

          <div class="icon-box">
            {#if page.iconSvg}
              <span class="plugin-tab-svg">{@html page.iconSvg}</span>
            {:else}
              <span
                class="nav-icon"
                role="img"
                aria-label={page.name}
                style="-webkit-mask-image: url('/icons/{page.icon}.svg'); mask-image: url('/icons/{page.icon}.svg');"
              ></span>
            {/if}
            {#if page.id === "chats" && $unreadChatsCount > 0}
              <span class="nav-badge font-title">{$unreadChatsCount > 999 ? "999+" : $unreadChatsCount}</span>
            {/if}
          </div>
          <span class="label">{page.name}</span>
        </div>
      </div>
    {/each}

    {#each $pluginNavItems as item (item.id)}
      <PluginMountSlot {item} context={{}} className="plugin-nav-wrapper plugin-nav-item" />
    {/each}

    {#each $pluginNavBottom as item (item.id)}
      <PluginMountSlot {item} context={{}} className="plugin-nav-wrapper plugin-nav-bottom" />
    {/each}
  </div>
</div>

<style>
  .edit-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-sheet-backdrop, 6);
    background: var(--bg-overlay);
  }

  .panel-container {
    position: fixed;
    bottom: 0;
    left: 0;
    width: 100%;
    z-index: var(--z-panel, 2);
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  .panel-container.split-mode {
    position: relative;
    bottom: auto;
    left: auto;
    width: 100%;
    flex-shrink: 0;
  }

  .panel-container.split-mode .panel {
    border-top: 1px solid var(--border-subtle);
  }

  .panel-container.compact .panel {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    height: auto;
    padding: 6px 4px calc(6px + var(--safe-bottom, 0px));
    gap: 2px;
  }

  .panel-container.compact .option-wrapper {
    height: 36px;
    max-width: none;
  }

  .panel-container.compact .label {
    display: none;
  }

  .panel-container.compact .icon-box {
    width: 22px;
    height: 22px;
  }

  .panel-container.compact .nav-icon,
  .panel-container.compact .plugin-tab-svg {
    width: 20px;
    height: 20px;
  }

  .panel-container.compact .nav-badge {
    top: -5px;
    left: 10px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    font-size: 10px;
    line-height: 14px;
  }

  .panel-container.editing {
    z-index: var(--z-sheet, 7);
  }

  .edit-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: calc(100% - 24px);
    max-width: 500px;
    margin-bottom: 8px;
    padding: 6px 12px;
    background: var(--bg-surface-elevated);
    border: 1px solid var(--border-subtle);
    border-radius: 14px;
    box-sizing: border-box;
    box-shadow: var(--shadow-card);
  }

  .toolbar-hint {
    font-size: var(--font-size-caption, 12px);
    color: var(--text-muted);
  }

  .toolbar-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: 8px;
    border: none;
    font-size: var(--font-size-subtitle, 13px);
    font-weight: 500;
    cursor: pointer;
    transition: background 0.15s;
  }

  .add-btn {
    background: var(--bg-pill);
    color: var(--text-primary);
  }

  .toolbar-plus-icon {
    width: 16px;
    height: 16px;
    display: block;
    background-color: currentColor;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
  }

  .add-btn:hover:not(:disabled) {
    background: var(--bg-active);
  }

  .add-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .done-btn {
    background: var(--accent-primary);
    color: var(--accent-contrast);
    font-weight: 600;
  }

  .done-btn:hover {
    background: var(--accent-primary-hover);
  }

  .panel {
    background-color: var(--bg-panel);
    height: calc(var(--panel-height, 68px) + var(--safe-bottom, 0px));
    width: 100%;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    color: var(--panel-label-inactive, var(--text-muted));
    padding: 0 4px var(--safe-bottom, 0px);
    box-shadow: var(--panel-shadow);
    box-sizing: border-box;
    user-select: none;
    -webkit-user-select: none;
  }

  .panel-container.editing .panel {
    background-color: var(--bg-panel);
    box-shadow: var(--panel-shadow);
  }

  .option-wrapper {
    flex: 1 1 0;
    min-width: 0;
    max-width: 110px;
    height: var(--panel-height, 68px);
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
    box-sizing: border-box;
    padding: 0;
    touch-action: pan-y;
    transform-origin: 50% 50%;
    transition: transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1);
  }

  .panel-container.editing .option-wrapper {
    padding: 6px 4px;
    touch-action: none;
  }

  .option-wrapper.dragging {
    opacity: 0.96;
    z-index: var(--z-dropdown, 90);
    transition: none;
    cursor: grabbing;
  }

  @keyframes shake {
    0% {
      transform: rotate(-1.5deg);
    }
    50% {
      transform: rotate(1.5deg);
    }
    100% {
      transform: rotate(-1.5deg);
    }
  }

  .option-wrapper.shaking {
    transform-origin: 50% 50%;
    animation: shake 0.5s infinite ease-in-out;
    cursor: grab;
  }

  .option-wrapper:nth-child(even).shaking {
    animation-duration: 0.54s;
    animation-delay: -0.27s;
  }

  .option {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    padding-top: 0;
    gap: 2px;
    cursor: pointer;
    position: relative;
    box-sizing: border-box;
    border-radius: 14px;
    border: 1px solid transparent;
    transition: background 0.15s, border-color 0.15s, transform 0.1s;
    transform-origin: 50% 50%;
  }

  .option.editing-item {
    background: var(--bg-surface-secondary);
    border: 1px solid var(--border-subtle);
  }

  .option.editing-item:hover {
    background: var(--bg-active);
    border-color: var(--checkbox-border);
  }

  .option-wrapper.dragging .option {
    background: var(--bg-surface-elevated);
    border-color: var(--accent-primary);
    box-shadow: var(--shadow-elevated);
  }

  .star-badge {
    position: absolute;
    top: -5px;
    left: -2px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--bg-surface-elevated);
    border: 1px solid var(--border-subtle);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    cursor: pointer;
    z-index: var(--z-floating, 5);
    line-height: 0;
    transition: transform 0.15s, background-color 0.15s, border-color 0.15s;
  }

  .star-badge.is-default {
    background: var(--status-warning-subtle);
    border-color: var(--status-warning);
  }

  .star-badge:hover {
    transform: scale(1.15);
  }

  .star-badge svg {
    display: block;
    margin: auto;
    pointer-events: none;
    transform: translateY(0.5px);
  }

  .remove-badge {
    position: absolute;
    top: -5px;
    right: -2px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--status-danger);
    color: var(--accent-contrast);
    border: 1px solid var(--status-danger);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    cursor: pointer;
    z-index: var(--z-floating, 5);
    line-height: 0;
    transition: transform 0.15s, opacity 0.15s;
  }

  .remove-badge:hover {
    transform: scale(1.15);
    opacity: 0.9;
  }

  .remove-badge svg {
    display: block;
    margin: auto;
    pointer-events: none;
  }

  .lock-badge {
    position: absolute;
    top: -5px;
    right: -2px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--bg-pill);
    color: var(--text-muted);
    border: 1px solid var(--border-subtle);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    z-index: var(--z-floating, 5);
    line-height: 0;
  }

  .lock-badge svg {
    display: block;
    margin: auto;
    pointer-events: none;
  }

  .icon-box {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
  }

  .nav-badge {
    position: absolute;
    top: -4px;
    left: 14px;
    background: var(--status-danger);
    color: var(--accent-contrast);
    font-size: var(--font-size-subtitle, 13px);
    font-weight: 400;
    font-feature-settings: "tnum";
    min-width: 20px;
    height: 20px;
    padding: 0 6px;
    border-radius: 999px;
    display: flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    line-height: 16px;
    border: 1.5px solid var(--panel-badge-stroke, var(--bg-panel));
    z-index: var(--z-panel, 2);
  }

  .nav-icon {
    width: 28px;
    height: 28px;
    display: block;
    background-color: currentColor;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
    color: var(--panel-icon-inactive, var(--icon-muted));
    pointer-events: none;
    transition: color 0.15s ease;
  }

  .plugin-tab-svg {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    color: var(--panel-icon-inactive, var(--icon-muted));
    pointer-events: none;
    transition: color 0.15s ease;
  }

  .plugin-tab-svg :global(svg) {
    width: 100%;
    height: 100%;
    display: block;
  }

  .option.active .nav-icon,
  .option.active .plugin-tab-svg {
    color: var(--accent-primary);
  }

  .label {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
    padding: 0 1px;
    box-sizing: border-box;
    text-align: center;
    font-size: 10px;
    font-weight: 500;
    line-height: 12px;
    letter-spacing: 0.01em;
    color: var(--panel-label-inactive, var(--text-muted));
    transition: color 0.15s ease;
  }

  .option.active .label {
    color: var(--accent-primary);
  }
</style>
