<script>
  import { currentFolders } from "$lib/stores/api";
  import { openSettingsPage, openFolderEdit } from "$lib/stores/session";
  import { openDropout } from "$lib/services/layerManager";
  import FolderTabContextMenu from "$components/chats/FolderTabContextMenu.svelte";
  import { openNavigationDrawer } from "$lib/services/navigationDrawer";
  import { navigationState } from "$lib/stores/navigationState";
  import {
    foldersState,
    triggerSelectFolder,
    triggerEditFolder,
    triggerReadFolder,
    triggerDeleteFolder,
  } from "$lib/stores/foldersState";

  export let railWidth = 72;

  let longPressTimer = null;
  let isLongPress = false;
  let touchStartX = 0;
  let touchStartY = 0;

  function isAllFolder(f) {
    if (!f) return false;
    if (f.id === 0 || f.id === "0" || f.id === "all.chat.folder" || f.id === "all") return true;
    const t = (f.title || "").trim().toLowerCase();
    return t === "все" || t === "все чаты" || t === "all" || t === "all chats";
  }

  $: rawSnapshotFolders = $foldersState.folders || [];
  $: fallbackFolders = (() => {
    const raw = $currentFolders || [];
    const allIdx = raw.findIndex(isAllFolder);
    const nonAll = raw.filter((f) => !isAllFolder(f));
    if (allIdx >= 0) {
      return [
        {
          ...raw[allIdx],
          id: "all.chat.folder",
          title: raw[allIdx].title || "Все",
        },
        ...nonAll,
      ];
    }
    return [{ id: "all.chat.folder", title: "Все", filters: null }, ...nonAll];
  })();

  $: displayFolders = rawSnapshotFolders.length > 0 ? rawSnapshotFolders : fallbackFolders;
  $: activeFolderId = $foldersState.activeFolderId ?? "all.chat.folder";
  $: isChatsSectionActive = ($navigationState.activeId || "chats") === "chats";
  $: unreadMap = $foldersState.unreadMap || new Map();

  $: isIconOnly = railWidth < 64;
  $: isRowMode = railWidth >= 112;

  function resolveFolderIcon(folder) {
    if (isAllFolder(folder)) return "/icons/chats.svg";
    const filters = Array.isArray(folder?.filters) ? folder.filters : [];
    if (filters.includes(3)) return "/icons/users.svg";
    if (filters.includes(2)) return "/icons/megaphone.svg";
    if (filters.includes(10)) return "/icons/bot.svg";
    if (filters.includes(8) || filters.includes(4)) return "/icons/user.svg";
    if (filters.includes(9)) return "/icons/user-crossed.svg";
    if (filters.includes(0) || filters.includes(12)) return "/icons/message-unread.svg";
    if (filters.includes(7)) return "/icons/mute.svg";

    const idStr = String(folder?.id || "").toLowerCase();
    const titleStr = String(folder?.title || "").toLowerCase();
    if (idStr === "dialogs" || titleStr.includes("личн") || titleStr.includes("контакт")) {
      return "/icons/user.svg";
    }
    if (idStr === "groups" || titleStr.includes("групп") || titleStr.includes("чат")) {
      return "/icons/users.svg";
    }
    if (idStr === "channels" || titleStr.includes("канал")) {
      return "/icons/megaphone.svg";
    }
    if (idStr === "bots" || titleStr.includes("бот")) {
      return "/icons/bot.svg";
    }
    return "/icons/folder.svg";
  }

  function handleFolderClick(folder) {
    if (isLongPress) return;
    triggerSelectFolder(folder);
  }

  function handleMenuAction(action, folder) {
    if (!folder) return;
    if (action === "edit") {
      if ($foldersState.folders.length > 0) {
        triggerEditFolder(folder);
      } else {
        openFolderEdit(folder);
      }
    } else if (action === "read") {
      triggerReadFolder(folder);
    } else if (action === "delete") {
      triggerDeleteFolder(folder);
    }
  }

  function openContextMenu(folder, targetOrEvent) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
    const el = targetOrEvent?.currentTarget || targetOrEvent?.target?.closest(".rail-folder-btn");
    const rect = el?.getBoundingClientRect?.() || { right: railWidth, top: 64 };
    openDropout(
      FolderTabContextMenu,
      {
        folder,
        onAction: (action) => handleMenuAction(action, folder),
      },
      {
        coords: {
          x: Math.round(rect.right + 6),
          y: Math.round(rect.top),
        },
      }
    );
  }

  function handleTouchStart(folder, e) {
    if (e.button != null && e.button !== 0) return;
    const pt = e.touches ? e.touches[0] : e;
    touchStartX = pt.clientX;
    touchStartY = pt.clientY;
    isLongPress = false;
    clearTimeout(longPressTimer);
    const el = e.currentTarget;
    longPressTimer = setTimeout(() => {
      isLongPress = true;
      openContextMenu(folder, { currentTarget: el });
    }, 420);
  }

  function handleTouchMove(e) {
    if (!longPressTimer) return;
    const pt = e.touches ? e.touches[0] : e;
    if (Math.abs(pt.clientX - touchStartX) > 14 || Math.abs(pt.clientY - touchStartY) > 14) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  function handleTouchEnd() {
    clearTimeout(longPressTimer);
    longPressTimer = null;
    if (isLongPress) {
      setTimeout(() => {
        isLongPress = false;
      }, 300);
    }
  }

  function openMainMenu() {
    openNavigationDrawer();
  }

  function handleEditFolders() {
    openSettingsPage("folders");
  }
</script>

<aside
  class="folders-rail"
  class:icon-only={isIconOnly}
  class:row-mode={isRowMode}
  aria-label="Папки чатов"
>
  <div class="rail-top">
    <button
      type="button"
      class="rail-menu-btn"
      on:click={openMainMenu}
      title="Главное меню"
      aria-label="Главное меню"
    >
      <span
        class="rail-icon"
        style="-webkit-mask-image: url('/icons/reorder.svg'); mask-image: url('/icons/reorder.svg');"
      ></span>
    </button>
  </div>

  <div class="rail-folders-scroll" role="tablist" aria-orientation="vertical">
    {#each displayFolders as folder (folder.id)}
      {@const unread = unreadMap.get(folder.id) || 0}
      {@const isActive = isChatsSectionActive && String(activeFolderId) === String(folder.id)}
      <button
        type="button"
        role="tab"
        aria-selected={isActive}
        title={folder.title}
        class="rail-folder-btn"
        class:active={isActive}
        on:click={() => handleFolderClick(folder)}
        on:contextmenu|preventDefault|stopPropagation={(e) => openContextMenu(folder, e)}
        on:touchstart|passive={(e) => handleTouchStart(folder, e)}
        on:touchmove|passive={handleTouchMove}
        on:touchend={handleTouchEnd}
        on:touchcancel={handleTouchEnd}
      >
        <div class="rail-icon-wrap">
          <span
            class="rail-icon"
            style="-webkit-mask-image: url('{resolveFolderIcon(folder)}'); mask-image: url('{resolveFolderIcon(folder)}');"
          ></span>
          {#if unread > 0 && !isRowMode}
            <span class="rail-badge">{unread > 999 ? "999+" : unread}</span>
          {/if}
        </div>
        {#if !isIconOnly}
          <span class="rail-label">{folder.title}</span>
        {/if}
        {#if unread > 0 && isRowMode}
          <span class="rail-badge-inline">{unread > 999 ? "999+" : unread}</span>
        {/if}
      </button>
    {/each}
  </div>

  <div class="rail-bottom">
    <button
      type="button"
      class="rail-folder-btn rail-edit-btn"
      on:click={handleEditFolders}
      title="Редактировать папки"
      aria-label="Редактировать папки"
    >
      <div class="rail-icon-wrap">
        <span
          class="rail-icon"
          style="-webkit-mask-image: url('/icons/edit.svg'); mask-image: url('/icons/edit.svg');"
        ></span>
      </div>
      {#if !isIconOnly}
        <span class="rail-label">Редакт.</span>
      {/if}
    </button>
  </div>
</aside>

<style>
  .folders-rail {
    width: var(--folders-rail-width, 72px);
    height: 100%;
    flex-shrink: 0;
    background: var(--bg-rail, var(--bg-app));
    border-right: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    align-items: stretch;
    padding-top: var(--safe-top, 0px);
    padding-bottom: var(--safe-bottom, 0px);
    box-sizing: border-box;
    user-select: none;
    overflow: hidden;
    z-index: var(--z-panel, 2);
  }

  .rail-top {
    height: 52px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    padding: 0 6px;
  }

  .folders-rail.row-mode .rail-top {
    justify-content: flex-start;
    padding: 0 12px;
  }

  .rail-menu-btn {
    width: 40px;
    height: 40px;
    border: none;
    border-radius: 12px;
    background: transparent;
    color: var(--rail-icon-inactive);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    transition: background-color 0.14s ease, color 0.14s ease;
  }

  .rail-menu-btn:hover {
    background: var(--rail-item-hover);
    color: var(--text-primary);
  }

  .rail-folders-scroll {
    flex: 1 1 0;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    scrollbar-width: none;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 4px 4px;
  }

  .rail-folders-scroll::-webkit-scrollbar {
    display: none;
  }

  .rail-folder-btn {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    width: 100%;
    min-height: 58px;
    padding: 7px 4px;
    border: none;
    border-radius: 12px;
    background: transparent;
    color: var(--rail-text-inactive);
    cursor: pointer;
    box-sizing: border-box;
    flex-shrink: 0;
    transition: background-color 0.14s ease, color 0.14s ease;
  }

  .folders-rail.icon-only .rail-folder-btn {
    min-height: 48px;
    padding: 6px 4px;
  }

  .folders-rail.row-mode .rail-folder-btn {
    flex-direction: row;
    justify-content: flex-start;
    min-height: 42px;
    padding: 8px 10px;
    gap: 10px;
  }

  .rail-folder-btn:hover {
    background: var(--rail-item-hover);
    color: var(--text-primary);
  }

  .rail-folder-btn.active {
    background: var(--rail-item-active);
    color: var(--rail-active-color);
  }

  .rail-icon-wrap {
    position: relative;
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .rail-icon {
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
    color: var(--rail-icon-inactive);
    transition: color 0.14s ease;
  }

  .rail-folder-btn:hover .rail-icon,
  .rail-menu-btn:hover .rail-icon {
    color: var(--text-primary);
  }

  .rail-folder-btn.active .rail-icon {
    color: var(--rail-active-color);
  }

  .rail-label {
    font-size: 11px;
    font-weight: 500;
    line-height: 13px;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: center;
  }

  .folders-rail.row-mode .rail-label {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    line-height: 16px;
    text-align: left;
  }

  .rail-badge {
    position: absolute;
    top: -5px;
    right: -10px;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--badge-unread);
    color: var(--accent-contrast);
    font-size: 10px;
    font-weight: 600;
    line-height: 16px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    border: 1.5px solid var(--bg-rail, var(--bg-app));
    font-feature-settings: "tnum";
  }

  .rail-badge-inline {
    min-width: 20px;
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

  .rail-bottom {
    flex-shrink: 0;
    padding: 4px 4px 8px;
    border-top: 1px solid var(--border-subtle);
  }
</style>
