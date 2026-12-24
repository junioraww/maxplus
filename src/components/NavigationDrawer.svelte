<script>
  import { flip } from "svelte/animate";
  import { quintOut } from "svelte/easing";
  import { fade } from "svelte/transition";
  import { panelConfig, CATALOG, pluginPanelItems } from "$lib/stores/panel";
  import { openSheet, openDropout } from "$lib/services/layerManager";
  import PanelAddSheet from "$components/PanelAddSheet.svelte";
  import LayoutQuickMenu from "$components/chats/LayoutQuickMenu.svelte";
  import Avatar from "$components/main/Avatar.svelte";
  import PluginMountSlot from "$components/plugins/PluginMountSlot.svelte";
  import { getMountStore } from "$lib/plugins/mount-registry";
  import { currentUser, currentUserDetails } from "$lib/stores/api";
  import { openChat, openSettingsPage, openProfileQrSheet, openFolderEdit } from "$lib/stores/session";
  import { activeThemeId, toggleTheme } from "$lib/stores/theme";
  import { navigationState, selectNavigationPage } from "$lib/stores/navigationState";
  import { adaptiveLayout } from "$lib/stores/adaptiveLayout";
  import { foldersState } from "$lib/stores/foldersState";

  export let close = () => {};

  const pluginNavTop = getMountStore("nav:top");
  const pluginNavItems = getMountStore("nav:item");
  const pluginNavBottom = getMountStore("nav:bottom");

  let isEditing = false;
  let draggingIndex = null;
  let dragOriginY = 0;
  let dragOffsetY = 0;
  let longPressTimer = null;
  let startX = 0;
  let startY = 0;
  let isLongPressTriggered = false;
  let lastReorderTime = 0;
  const REORDER_COOLDOWN = 110;
  let listEl;

  $: navItems = ($panelConfig.items || [])
    .map((id) => {
      if (CATALOG[id]) return CATALOG[id];
      const pItem = $pluginPanelItems.get(id);
      if (pItem) {
        return {
          ...pItem,
          name: pItem.title ?? pItem.name ?? id,
          isPlugin: true,
        };
      }
      return null;
    })
    .filter(Boolean);

  $: availableCatalogItems = [
    ...Object.values(CATALOG),
    ...Array.from($pluginPanelItems.values()),
  ].filter((item) => !navItems.some((n) => n.id === item.id));

  $: currentDefault = $panelConfig.defaultItem;
  $: activeNavId = $navigationState.activeId || "chats";
  $: allFolderId = ($foldersState.folders || [])[0]?.id ?? "all.chat.folder";
  $: unreadChatsCount = $foldersState.unreadMap?.get?.(allFolderId) || 0;

  $: userName = (() => {
    const first = $currentUserDetails?.names?.[0]?.firstName || "";
    const last = $currentUserDetails?.names?.[0]?.lastName || "";
    return [first, last].filter(Boolean).join(" ") || "Пользователь";
  })();

  $: userSubline = (() => {
    const nick = $currentUserDetails?.nick || ($currentUserDetails?.link ? String($currentUserDetails.link).replace(/^.*\/@?/, "").replace(/^@/, "") : "");
    if (nick) return `@${nick}`;
    if ($currentUserDetails?.phone) return `+${String($currentUserDetails.phone).replace(/^\+/, "")}`;
    return "";
  })();

  function handleSelectPage(item) {
    if (isEditing || isLongPressTriggered) return;
    selectNavigationPage(item.id);
    close?.();
  }

  function beginDrag(index, pt) {
    draggingIndex = index;
    dragOriginY = pt.clientY;
    dragOffsetY = 0;
  }

  function startLongPress(index, e) {
    if (e.button != null && e.button !== 0) return;
    if (e.target?.closest?.(".star-badge, .remove-badge")) return;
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

  function cancelLongPress() {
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
          cancelLongPress();
        }
      }
      return;
    }

    if (draggingIndex === null) return;
    if (e.type.startsWith("touch") && e.cancelable) {
      e.preventDefault();
    }

    const clientY = pt.clientY;
    dragOffsetY = clientY - dragOriginY;

    if (Date.now() - lastReorderTime < REORDER_COOLDOWN) return;

    const wrappers = Array.from(listEl?.querySelectorAll(".drawer-nav-item") || []);
    if (!wrappers.length || draggingIndex < 0 || draggingIndex >= wrappers.length) return;

    const currentWrapper = wrappers[draggingIndex];
    const currentTop = currentWrapper.offsetTop;
    const currentHeight = currentWrapper.offsetHeight;
    const draggedCenterY = currentTop + currentHeight / 2 + dragOffsetY;

    let hoverIndex = draggingIndex;
    for (let i = 0; i < wrappers.length; i++) {
      if (i === draggingIndex) continue;
      const w = wrappers[i];
      if (i < draggingIndex && draggedCenterY < w.offsetTop + w.offsetHeight * 0.55) {
        hoverIndex = i;
        break;
      }
      if (i > draggingIndex && draggedCenterY > w.offsetTop + w.offsetHeight * 0.45) {
        hoverIndex = i;
      }
    }

    if (hoverIndex !== draggingIndex && hoverIndex >= 0 && hoverIndex < navItems.length) {
      const targetWrapper = wrappers[hoverIndex];
      const slotShiftY = targetWrapper.offsetTop - currentTop;
      dragOriginY += slotShiftY;
      dragOffsetY = clientY - dragOriginY;

      const nextIds = navItems.map((p) => p.id);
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
    dragOffsetY = 0;
    setTimeout(() => {
      isLongPressTriggered = false;
    }, 100);
  }

  function exitEditing() {
    isEditing = false;
    draggingIndex = null;
    dragOffsetY = 0;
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

  function openSavedMessages() {
    selectNavigationPage("chats");
    openChat(0);
    close?.();
  }

  function openCreateFolder() {
    close?.();
    openFolderEdit({ isNew: true });
  }

  function openAppearanceSettings() {
    close?.();
    openSettingsPage("appearance");
  }

  function openColumnsDropout(e) {
    const rect = e.currentTarget?.getBoundingClientRect?.() || { right: 280, top: 240 };
    openDropout(
      LayoutQuickMenu,
      {},
      {
        coords: {
          x: Math.round(rect.right + 8),
          y: Math.round(rect.top - 40),
        },
      }
    );
  }
</script>

<svelte:window
  on:mouseup={handlePointerEnd}
  on:mousemove={handlePointerMove}
  on:touchend={handlePointerEnd}
  on:touchmove|nonpassive={handlePointerMove}
/>

<aside class="navigation-drawer" aria-label="Главное меню">
  <div class="drawer-header">
    <div class="drawer-header-top">
      <div class="drawer-avatar-wrap">
        <Avatar size={56} isSelf={true} contactId={$currentUserDetails?.id || $currentUser} />
      </div>

      <div class="drawer-header-actions">
        <button
          type="button"
          class="drawer-header-btn"
          title="QR-код профиля"
          aria-label="QR-код профиля"
          on:click={() => {
            close?.();
            openProfileQrSheet();
          }}
        >
          <span
            class="drawer-mask-icon"
            style="-webkit-mask-image: url('/icons/qr.svg'); mask-image: url('/icons/qr.svg');"
          ></span>
        </button>
        <button
          type="button"
          class="drawer-header-btn"
          title="Закрыть меню"
          aria-label="Закрыть меню"
          on:click={() => close?.()}
        >
          <span
            class="drawer-mask-icon"
            style="-webkit-mask-image: url('/icons/close.svg'); mask-image: url('/icons/close.svg');"
          ></span>
        </button>
      </div>
    </div>

    <div class="drawer-user-meta">
      <div class="drawer-user-name">{userName}</div>
      {#if userSubline}
        <div class="drawer-user-sub">{userSubline}</div>
      {/if}
    </div>
  </div>

  <div class="drawer-body">
    <div class="drawer-section-header">
      <span class="drawer-section-title">Разделы</span>
      <div class="drawer-section-actions">
        {#if isEditing}
          <button
            type="button"
            class="drawer-chip-btn"
            disabled={availableCatalogItems.length === 0}
            on:click|stopPropagation={openAddSheet}
          >
            <span
              class="drawer-chip-icon"
              style="-webkit-mask-image: url('/icons/plus.svg'); mask-image: url('/icons/plus.svg');"
            ></span>
            <span>Добавить</span>
          </button>
          <button
            type="button"
            class="drawer-chip-btn primary"
            on:click|stopPropagation={exitEditing}
          >
            <span>Готово</span>
          </button>
        {:else}
          <button
            type="button"
            class="drawer-chip-btn icon-only"
            title="Настроить меню"
            aria-label="Настроить меню"
            on:click|stopPropagation={() => {
              isEditing = true;
            }}
          >
            <span
              class="drawer-chip-icon"
              style="-webkit-mask-image: url('/icons/edit.svg'); mask-image: url('/icons/edit.svg');"
            ></span>
          </button>
        {/if}
      </div>
    </div>

    <div class="drawer-nav-list" class:editing={isEditing} bind:this={listEl} role="menu">
      {#each $pluginNavTop as item (item.id)}
        <div class="drawer-plugin-slot">
          <PluginMountSlot {item} context={{}} className="plugin-nav-wrapper plugin-nav-top" />
        </div>
      {/each}

      {#each navItems as item, index (item.id)}
        {@const isActive = activeNavId === item.id && !isEditing}
        {@const isDraggingItem = draggingIndex === index}
        <div
          animate:flip={{ duration: isDraggingItem ? 0 : 210, easing: quintOut }}
          class="drawer-nav-item"
          class:active={isActive}
          class:editing-item={isEditing}
          class:shaking={isEditing && draggingIndex !== index}
          class:dragging={isDraggingItem}
          data-no-drag={isEditing ? "true" : null}
          data-nav-id={item.id}
          role="menuitem"
          tabindex="0"
          style={isDraggingItem ? `transform: translate3d(0, ${dragOffsetY}px, 0) scale(1.02);` : ""}
          on:mousedown={(e) => startLongPress(index, e)}
          on:touchstart|passive={(e) => startLongPress(index, e)}
          on:click={() => handleSelectPage(item)}
          on:keydown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handleSelectPage(item);
            }
          }}
        >
          {#if isEditing}
            <span
              class="drawer-drag-grip"
              aria-hidden="true"
              style="-webkit-mask-image: url('/icons/reorder.svg'); mask-image: url('/icons/reorder.svg');"
            ></span>
          {/if}

          <span class="drawer-item-icon-wrap">
            {#if item.iconSvg}
              <span class="drawer-plugin-svg">{@html item.iconSvg}</span>
            {:else}
              <span
                class="drawer-item-icon"
                style="-webkit-mask-image: url('/icons/{item.icon}.svg'); mask-image: url('/icons/{item.icon}.svg');"
              ></span>
            {/if}
          </span>

          <span class="drawer-item-label">{item.name}</span>

          {#if isEditing}
            <div class="drawer-item-controls" data-no-drag="true">
              <button
                type="button"
                class="star-badge"
                class:is-default={currentDefault === item.id}
                title={currentDefault === item.id ? "Главная страница" : "Сделать главной"}
                aria-label={currentDefault === item.id ? "Главная страница" : "Сделать главной"}
                on:click|stopPropagation={(e) => handleSetDefault(e, item.id)}
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill={currentDefault === item.id ? "var(--status-warning)" : "none"}
                  stroke={currentDefault === item.id ? "var(--status-warning)" : "var(--text-muted)"}
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
                </svg>
              </button>

              {#if item.id !== "settings"}
                <button
                  type="button"
                  class="remove-badge"
                  title="Удалить из меню"
                  aria-label="Удалить из меню"
                  on:click|stopPropagation={(e) => handleRemove(e, item.id)}
                >
                  <span
                    class="drawer-badge-mask"
                    style="-webkit-mask-image: url('/icons/close.svg'); mask-image: url('/icons/close.svg');"
                  ></span>
                </button>
              {:else}
                <span class="lock-badge" title="Настройки нельзя удалить" aria-label="Настройки нельзя удалить">
                  <span
                    class="drawer-badge-mask"
                    style="-webkit-mask-image: url('/icons/lock.svg'); mask-image: url('/icons/lock.svg');"
                  ></span>
                </span>
              {/if}
            </div>
          {:else if item.id === "chats" && unreadChatsCount > 0}
            <span class="drawer-badge">{unreadChatsCount > 999 ? "999+" : unreadChatsCount}</span>
          {/if}
        </div>
      {/each}

      {#each $pluginNavItems as item (item.id)}
        <div class="drawer-plugin-slot">
          <PluginMountSlot {item} context={{}} className="plugin-nav-wrapper plugin-nav-item" />
        </div>
      {/each}

      {#each $pluginNavBottom as item (item.id)}
        <div class="drawer-plugin-slot">
          <PluginMountSlot {item} context={{}} className="plugin-nav-wrapper plugin-nav-bottom" />
        </div>
      {/each}
    </div>

    <div class="drawer-divider"></div>

    <div class="drawer-secondary-list">
      <button type="button" class="drawer-utility-btn" on:click={openSavedMessages}>
        <span class="drawer-item-icon-wrap">
          <span
            class="drawer-item-icon"
            style="-webkit-mask-image: url('/icons/bookmark.svg'); mask-image: url('/icons/bookmark.svg');"
          ></span>
        </span>
        <span class="drawer-item-label">Избранное</span>
      </button>

      <button type="button" class="drawer-utility-btn" on:click={openCreateFolder}>
        <span class="drawer-item-icon-wrap">
          <span
            class="drawer-item-icon"
            style="-webkit-mask-image: url('/icons/folder.svg'); mask-image: url('/icons/folder.svg');"
          ></span>
        </span>
        <span class="drawer-item-label">Создать папку</span>
      </button>

      {#if $adaptiveLayout.isSplitMode}
        <button type="button" class="drawer-utility-btn" on:click={openColumnsDropout}>
          <span class="drawer-item-icon-wrap">
            <span
              class="drawer-item-icon"
              style="-webkit-mask-image: url('/icons/params.svg'); mask-image: url('/icons/params.svg');"
            ></span>
          </span>
          <span class="drawer-item-label">Колонки и вид</span>
        </button>
      {/if}

      <button type="button" class="drawer-utility-btn" on:click={openAppearanceSettings}>
        <span class="drawer-item-icon-wrap">
          <span
            class="drawer-item-icon"
            style="-webkit-mask-image: url('/icons/settings.svg'); mask-image: url('/icons/settings.svg');"
          ></span>
        </span>
        <span class="drawer-item-label">Оформление</span>
      </button>

      <button type="button" class="drawer-utility-btn theme-row" on:click={toggleTheme}>
        <span class="drawer-item-icon-wrap">
          <span
            class="drawer-item-icon"
            style="-webkit-mask-image: url('/icons/eye.svg'); mask-image: url('/icons/eye.svg');"
          ></span>
        </span>
        <span class="drawer-item-label">Ночной режим</span>
        <span class="drawer-switch" class:on={$activeThemeId === "dark"} aria-hidden="true">
          <span class="drawer-switch-knob"></span>
        </span>
      </button>
    </div>

    {#if isEditing}
      <div class="drawer-edit-hint" transition:fade={{ duration: 120 }}>
        Тяните пункты вверх или вниз, выбирайте ★ для главного экрана
      </div>
    {/if}
  </div>
</aside>

<style>
  .navigation-drawer {
    width: 100%;
    height: 100%;
    background: var(--drawer-bg, var(--bg-panel));
    border-right: 1px solid var(--border-subtle);
    box-shadow: var(--drawer-shadow);
    display: flex;
    flex-direction: column;
    color: var(--text-primary);
    box-sizing: border-box;
    padding-top: var(--safe-top, 0px);
    padding-bottom: var(--safe-bottom, 0px);
    user-select: none;
    overflow: hidden;
  }

  .drawer-header {
    padding: 16px 16px 14px;
    background: var(--drawer-header-bg);
    border-bottom: 1px solid var(--drawer-divider, var(--border-subtle));
    flex-shrink: 0;
  }

  .drawer-header-top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .drawer-avatar-wrap {
    flex-shrink: 0;
  }

  .drawer-header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .drawer-header-btn {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: none;
    background: var(--bg-hover);
    color: var(--icon-secondary);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    transition: background-color 0.14s ease, color 0.14s ease;
  }

  .drawer-header-btn:hover {
    background: var(--bg-active);
    color: var(--text-primary);
  }

  .drawer-mask-icon {
    width: 18px;
    height: 18px;
    display: block;
    background-color: currentColor;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
  }

  .drawer-user-meta {
    margin-top: 10px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .drawer-user-name {
    font-size: var(--font-size-headline, 17px);
    font-weight: 600;
    line-height: 21px;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .drawer-user-sub {
    font-size: var(--font-size-subtitle, 13px);
    line-height: 17px;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .drawer-body {
    flex: 1 1 0;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 10px 8px 16px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .drawer-section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 8px 6px;
  }

  .drawer-section-title {
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
  }

  .drawer-section-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .drawer-chip-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 10px;
    border: 1px solid var(--border-subtle);
    border-radius: 999px;
    background: var(--bg-surface-secondary);
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
  }

  .drawer-chip-btn.icon-only {
    width: 26px;
    padding: 0;
    justify-content: center;
  }

  .drawer-chip-btn:hover:not(:disabled) {
    background: var(--bg-active);
  }

  .drawer-chip-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .drawer-chip-btn.primary {
    background: var(--accent-primary);
    border-color: var(--accent-primary);
    color: var(--accent-contrast);
    font-weight: 600;
  }

  .drawer-chip-btn.primary:hover {
    background: var(--accent-primary-hover);
  }

  .drawer-chip-icon {
    width: 13px;
    height: 13px;
    display: block;
    background-color: currentColor;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
  }

  .drawer-edit-hint {
    margin-top: auto;
    padding: 8px 10px 2px;
    font-size: 11px;
    line-height: 15px;
    color: var(--text-muted);
  }

  .drawer-nav-list,
  .drawer-secondary-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    position: relative;
  }

  .drawer-nav-item,
  .drawer-utility-btn {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 44px;
    padding: 8px 10px;
    border-radius: 12px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-primary);
    cursor: pointer;
    box-sizing: border-box;
    text-align: left;
    transition: background-color 0.14s ease, border-color 0.14s ease;
  }

  .drawer-nav-item:hover,
  .drawer-utility-btn:hover {
    background: var(--drawer-item-hover, var(--bg-hover));
  }

  .drawer-nav-item.active {
    background: var(--drawer-item-active, var(--accent-subtle));
    color: var(--rail-active-color, var(--accent-primary));
  }

  .drawer-nav-item.editing-item {
    background: var(--bg-surface-secondary);
    border-color: var(--border-subtle);
    margin: 2px 0;
    cursor: grab;
    touch-action: none;
  }

  .drawer-nav-item.dragging {
    z-index: var(--z-dropdown, 90);
    background: var(--bg-surface-elevated);
    border-color: var(--accent-primary);
    box-shadow: var(--shadow-elevated);
    cursor: grabbing;
  }

  @keyframes drawerShake {
    0% {
      transform: translate3d(-0.6px, 0, 0);
    }
    50% {
      transform: translate3d(0.6px, 0, 0);
    }
    100% {
      transform: translate3d(-0.6px, 0, 0);
    }
  }

  .drawer-nav-item.shaking {
    animation: drawerShake 0.48s infinite ease-in-out;
  }

  .drawer-drag-grip {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    display: block;
    background-color: currentColor;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
    color: var(--icon-muted);
  }

  .drawer-item-icon-wrap {
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .drawer-item-icon {
    width: 22px;
    height: 22px;
    display: block;
    background-color: currentColor;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
    color: var(--icon-secondary);
    transition: color 0.14s ease;
  }

  .drawer-nav-item.active .drawer-item-icon,
  .drawer-nav-item.active .drawer-plugin-svg {
    color: var(--rail-active-color, var(--accent-primary));
  }

  .drawer-plugin-svg {
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--icon-secondary);
  }

  .drawer-plugin-svg :global(svg) {
    width: 100%;
    height: 100%;
    display: block;
  }

  .drawer-item-label {
    flex: 1;
    min-width: 0;
    font-size: var(--font-size-body-compact, 15px);
    font-weight: 500;
    line-height: 20px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .drawer-badge {
    min-width: 22px;
    height: 20px;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--badge-unread);
    color: var(--accent-contrast);
    font-size: 11px;
    font-weight: 600;
    line-height: 20px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    flex-shrink: 0;
    font-feature-settings: "tnum";
  }

  .drawer-item-controls {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .star-badge,
  .remove-badge,
  .lock-badge {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    flex-shrink: 0;
  }

  .star-badge {
    background: var(--bg-surface-elevated);
    border: 1px solid var(--border-subtle);
    cursor: pointer;
  }

  .star-badge.is-default {
    background: var(--status-warning-subtle);
    border-color: var(--status-warning);
  }

  .remove-badge {
    background: var(--status-danger);
    color: var(--accent-contrast);
    border: 1px solid var(--status-danger);
    cursor: pointer;
  }

  .lock-badge {
    background: var(--bg-pill);
    color: var(--text-muted);
    border: 1px solid var(--border-subtle);
  }

  .drawer-badge-mask {
    width: 12px;
    height: 12px;
    display: block;
    background-color: currentColor;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
  }

  .drawer-divider {
    height: 1px;
    margin: 6px 8px;
    background: var(--drawer-divider, var(--border-subtle));
    flex-shrink: 0;
  }

  .drawer-switch {
    width: 36px;
    height: 20px;
    border-radius: 999px;
    background: var(--bg-pill);
    padding: 2px;
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    transition: background-color 0.16s ease;
    flex-shrink: 0;
  }

  .drawer-switch.on {
    background: var(--accent-primary);
  }

  .drawer-switch-knob {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--accent-contrast);
    transform: translate3d(0, 0, 0);
    transition: transform 0.16s ease;
  }

  .drawer-switch.on .drawer-switch-knob {
    transform: translate3d(16px, 0, 0);
  }

  .drawer-plugin-slot {
    width: 100%;
  }
</style>
