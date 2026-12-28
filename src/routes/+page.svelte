<script>
  import { onDestroy, onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { invoke } from "@tauri-apps/api/core";
  import Chats from "./chats/+page.svelte";
  import DigitalId from "./digital_id/+page.svelte";
  import Calls from "./calls/+page.svelte";
  import Settings from "./settings/+page.svelte";
  import Contacts from "./contacts/+page.svelte";
  import SferumTab from "$components/main/SferumTab.svelte";
  import Logs from "./settings/logs/+page.svelte";
  import Notifications from "./settings/notifications/+page.svelte";
  import Panel from "$components/Panel.svelte";
  import Card from "$components/main/Card.svelte";
  import ChatWindow from "$components/ChatWindow.svelte";
  import FoldersRail from "$components/chats/FoldersRail.svelte";
  import EmptyChatSlot from "$components/chat/EmptyChatSlot.svelte";
  import WebAppManager from "$components/webapp/WebAppManager.svelte";
  import { panelConfig, CATALOG, pluginPanelItems } from "$lib/stores/panel";
  import PluginPortalContent from "$components/plugins/PluginPortalContent.svelte";
  import { setPanelNavigation } from "$lib/utils/backButton";
  import { panelSlider } from "$lib/utils/panelSlider";
  import {
    adaptiveLayout,
    layoutPrefs,
    initAdaptiveLayout,
    setViewportWidth,
    resolveLeftDragState,
    resolveRailDragWidth,
    commitLeftColumnResize,
    commitFoldersRailResize,
    updateLayoutPrefs,
    DEFAULT_FOLDERS_RAIL_WIDTH,
    MIN_LEFT_COL_WIDTH,
    COMPACT_LEFT_COL_WIDTH,
  } from "$lib/stores/adaptiveLayout";
  import { registerChatsTabSwitcher } from "$lib/stores/foldersState";
  import { registerNavigationHandlers, updateNavigationState } from "$lib/stores/navigationState";
  import { openNavigationDrawer } from "$lib/services/navigationDrawer";

  import * as Caching from "$lib/utils/caching";
  import Session, { openChat, openContactsImport } from "$lib/stores/session";
  import { currentUser } from "$lib/stores/api";
  import {
    hasPromptedAddressBook,
    isMobileAddressBookSupported,
    markAddressBookPrompted,
  } from "$lib/services/addressBook";
  import { getCurrentAccount, getAccounts, setCurrentAccount } from "$lib/stores/accounts";
  import { openLockScreen } from "$lib/stores/lockScreen";
  import { page } from "$app/stores";

  const COMPONENT_MAP = {
    digital_id: DigitalId,
    calls: Calls,
    chats: Chats,
    settings: Settings,
    contacts: Contacts,
    sferum: SferumTab,
    logs: Logs,
    notifications: Notifications,
  };



  $: pages = ($panelConfig.items || [])
    .map((id) => {
      if (CATALOG[id] && COMPONENT_MAP[id]) {
        return { ...CATALOG[id], component: COMPONENT_MAP[id] };
      }
      const pItem = $pluginPanelItems.get(id);
      if (pItem) {
        return {
          ...pItem,
          component: PluginPortalContent,
          pluginProps: {
            mode: "tab",
            title: pItem.title ?? pItem.name,
            showHeader: pItem.showHeader ?? true,
            html: pItem.html || "",
            onMountCallback: pItem.onMount || null,
          },
        };
      }
      return null;
    })
    .filter(Boolean);

  let activeId = null;
  let active = 0;
  let mountedCards = new Set();

  let dragOffset = 0;
  let isDragging = false;
  let isSnapping = false;

  function ensureNeighborCardsMounted(idx) {
    let changed = false;
    const targets = [idx - 1, idx, idx + 1];
    for (const t of targets) {
      if (t >= 0 && t < pages.length) {
        const id = pages[t]?.id;
        if (id && !mountedCards.has(id)) {
          mountedCards.add(id);
          changed = true;
        }
      }
    }
    if (changed) {
      mountedCards = new Set(mountedCards);
    }
  }

  $: {
    if (pages.length > 0) {
      if (activeId) {
        const found = pages.findIndex((p) => p.id === activeId);
        if (found !== -1) {
          active = found;
        } else {
          const defIndex = pages.findIndex((p) => p.id === $panelConfig.defaultItem);
          active = defIndex !== -1 ? defIndex : 0;
          activeId = pages[active]?.id;
        }
      } else {
        const cardParam = $page.url.searchParams.get("card");
        let initialId = null;
        if (cardParam) {
          if (CATALOG[cardParam]) {
            initialId = cardParam;
          } else if (cardParam === "3" && pages.some((p) => p.id === "settings")) {
            initialId = "settings";
          } else if (!isNaN(+cardParam) && pages[+cardParam]) {
            initialId = pages[+cardParam].id;
          }
        }
        if (!initialId) {
          initialId = $panelConfig.defaultItem || "chats";
        }
        const initialIndex = pages.findIndex((p) => p.id === initialId);
        active = initialIndex !== -1 ? initialIndex : 0;
        activeId = pages[active]?.id;
      }

      ensureNeighborCardsMounted(active);
    }
  }

  $: updateNavigationState({ activeId, activeIndex: active, pages });

  function activatePageIndex(targetIndex) {
    if (targetIndex < 0 || targetIndex >= pages.length) return;
    active = targetIndex;
    activeId = pages[targetIndex]?.id || activeId;
    dragOffset = 0;
    isDragging = false;
    ensureNeighborCardsMounted(targetIndex);
    if ($adaptiveLayout.isSplitMode) {
      isSnapping = false;
      return;
    }
    isSnapping = true;
    setTimeout(() => {
      isSnapping = false;
    }, 280);
  }

  const openCard = ({ detail }) => {
    activatePageIndex(detail.index);
  };

  function goToDefaultPanel() {
    const defId = $panelConfig.defaultItem || "chats";
    const defIndex = pages.findIndex((p) => p.id === defId);
    activatePageIndex(defIndex !== -1 ? defIndex : 0);
  }

  function handleDragStart() {
    isDragging = true;
    isSnapping = false;
  }

  function handleDragMove(offset) {
    dragOffset = offset;
  }

  function handleDragEnd(targetIndex, finalOffset, containerWidth) {
    const oldActive = active;
    isDragging = false;

    if (targetIndex === oldActive) {
      if (finalOffset === 0) {
        dragOffset = 0;
        return;
      }
      isSnapping = true;
      dragOffset = 0;
      setTimeout(() => {
        isSnapping = false;
      }, 280);
      return;
    }

    const offsetDelta = (targetIndex - oldActive) * containerWidth;
    const initialSnapOffset = finalOffset + offsetDelta;

    active = targetIndex;
    activeId = pages[targetIndex]?.id;
    ensureNeighborCardsMounted(targetIndex);

    dragOffset = initialSnapOffset;
    isSnapping = false;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        isSnapping = true;
        dragOffset = 0;
        setTimeout(() => {
          isSnapping = false;
        }, 280);
      });
    });
  }

  $: visibleIndices = (() => {
    const set = new Set([active]);
    if ((isDragging || isSnapping) && dragOffset !== 0) {
      if (dragOffset < 0) set.add(active + 1);
      if (dragOffset > 0) set.add(active - 1);
    }
    return set;
  })();

  /** @type {number | string | null} */
  let checkedAddressBookForUser = null;
  onDestroy(() => {
    checkedAddressBookForUser = null;
  });

  $: if ($currentUser && checkedAddressBookForUser !== $currentUser) {
    checkedAddressBookForUser = $currentUser;
    maybePromptAddressBook($currentUser);
  }

  /** @param {number | string} accountId */
  async function maybePromptAddressBook(accountId) {
    const isCurrent = () => checkedAddressBookForUser === accountId && $currentUser === accountId;
    try {
      const supported = await isMobileAddressBookSupported();
      if (!supported) return;
      const alreadyPrompted = await hasPromptedAddressBook(accountId);
      if (alreadyPrompted || !isCurrent()) return;
      await markAddressBookPrompted(accountId);
      if (!isCurrent()) return;
      await openContactsImport();
    } catch {}
  }

  let containerEl;
  let isResizingColumns = false;
  let activeResizeTarget = null;
  let dragLeftWidthPx = null;
  let dragRailWidthPx = null;
  let resizeRafId = null;
  let viewportRafId = null;
  let activeDragCancel = null;

  $: hasChatsTab = pages.some((p) => p.id === "chats");
  $: showRail = $adaptiveLayout.showFoldersRail && hasChatsTab;
  $: effectiveRailWidth = showRail
    ? (dragRailWidthPx != null ? dragRailWidthPx : $adaptiveLayout.foldersRailWidth)
    : 0;
  $: effectiveLeftWidth =
    dragLeftWidthPx != null ? dragLeftWidthPx : $adaptiveLayout.leftColumnWidth;

  function scheduleViewportSync() {
    if (viewportRafId != null || typeof requestAnimationFrame !== "function") {
      if (typeof window !== "undefined" && typeof requestAnimationFrame !== "function") {
        setViewportWidth(window.innerWidth);
      }
      return;
    }
    viewportRafId = requestAnimationFrame(() => {
      viewportRafId = null;
      if (typeof window !== "undefined") {
        setViewportWidth(window.innerWidth);
      }
    });
  }

  function attachWindowResizeDrag(target, { onMove, onFrame, onCommit }) {
    activeDragCancel?.();
    isResizingColumns = true;
    activeResizeTarget = target;

    if (typeof document !== "undefined") {
      document.body.style.userSelect = "none";
      document.body.style.cursor = "ew-resize";
    }

    const applyFrame = () => {
      resizeRafId = null;
      onFrame();
    };

    const handlePointerMove = (ev) => {
      onMove(ev);
      if (resizeRafId == null) {
        resizeRafId = requestAnimationFrame(applyFrame);
      }
    };

    let finished = false;
    const cleanup = (shouldCommit) => {
      if (finished) return;
      finished = true;
      activeDragCancel = null;
      if (resizeRafId != null) {
        cancelAnimationFrame(resizeRafId);
        resizeRafId = null;
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerUp);
      }
      if (typeof document !== "undefined") {
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
      }
      isResizingColumns = false;
      activeResizeTarget = null;
      dragLeftWidthPx = null;
      dragRailWidthPx = null;
      if (shouldCommit) onCommit();
    };

    const handlePointerUp = () => cleanup(true);
    activeDragCancel = () => cleanup(false);

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
  }

  function startLeftResize(e) {
    if (e.button != null && e.button !== 0) return;
    if (!$adaptiveLayout.isSplitMode) return;
    e.preventDefault();

    const startX = e.clientX;
    const startWidth = $adaptiveLayout.leftColumnWidth;
    let currentCompact = $adaptiveLayout.isCompactLeft;
    let latestWidth = startWidth;
    const bodyWidth = $adaptiveLayout.bodyWidth;

    dragLeftWidthPx = startWidth;
    attachWindowResizeDrag("left", {
      onFrame: () => {
        if (containerEl) {
          containerEl.style.setProperty("--split-left-width", `${latestWidth}px`);
        }
        dragLeftWidthPx = latestWidth;
      },
      onMove: (ev) => {
        const next = resolveLeftDragState(startWidth + (ev.clientX - startX), bodyWidth, currentCompact);
        latestWidth = next.width;
        if (next.isCompact !== currentCompact) {
          currentCompact = next.isCompact;
          layoutPrefs.update((cur) => ({ ...cur, isCompactLeft: currentCompact }));
        }
      },
      onCommit: () => commitLeftColumnResize(latestWidth, currentCompact),
    });
  }

  function startRailResize(e) {
    if (e.button != null && e.button !== 0) return;
    if (!showRail) return;
    e.preventDefault();

    const startX = e.clientX;
    const startWidth = $adaptiveLayout.foldersRailWidth;
    let latestWidth = startWidth;
    const vw = $adaptiveLayout.viewportWidth;

    dragRailWidthPx = startWidth;
    attachWindowResizeDrag("rail", {
      onFrame: () => {
        if (containerEl) {
          containerEl.style.setProperty("--folders-rail-width", `${latestWidth}px`);
        }
        dragRailWidthPx = latestWidth;
      },
      onMove: (ev) => {
        latestWidth = resolveRailDragWidth(startWidth + (ev.clientX - startX), vw);
      },
      onCommit: () => commitFoldersRailResize(latestWidth),
    });
  }

  function handleLeftResizerKeyDown(e) {
    if (!$adaptiveLayout.isSplitMode) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      if ($adaptiveLayout.isCompactLeft) {
        if (e.key === "ArrowRight") {
          commitLeftColumnResize(MIN_LEFT_COL_WIDTH, false);
        }
        return;
      }
      if (e.key === "ArrowLeft" && $adaptiveLayout.leftColumnWidth <= MIN_LEFT_COL_WIDTH) {
        commitLeftColumnResize(COMPACT_LEFT_COL_WIDTH, true);
        return;
      }
      const delta = e.key === "ArrowRight" ? 16 : -16;
      const next = resolveLeftDragState(
        $adaptiveLayout.leftColumnWidth + delta,
        $adaptiveLayout.bodyWidth,
        false
      );
      commitLeftColumnResize(next.width, next.isCompact);
    } else if (e.key === "Enter" || e.key === "Home") {
      e.preventDefault();
      updateLayoutPrefs({ leftRatio: null, isCompactLeft: false });
    }
  }

  function handleRailResizerKeyDown(e) {
    if (!showRail) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const delta = e.key === "ArrowRight" ? 8 : -8;
      const next = resolveRailDragWidth(
        $adaptiveLayout.foldersRailWidth + delta,
        $adaptiveLayout.viewportWidth
      );
      commitFoldersRailResize(next);
    } else if (e.key === "Enter" || e.key === "Home") {
      e.preventDefault();
      updateLayoutPrefs({ foldersRailWidth: DEFAULT_FOLDERS_RAIL_WIDTH });
    }
  }

  onMount(() => {
    initAdaptiveLayout();
    if (typeof window !== "undefined") {
      setViewportWidth(window.innerWidth);
      window.addEventListener("resize", scheduleViewportSync, { passive: true });
    }
    registerChatsTabSwitcher(() => {
      const idx = pages.findIndex((p) => p.id === "chats");
      if (idx !== -1) {
        activatePageIndex(idx);
      }
    });
    registerNavigationHandlers({
      selectPageById: (id) => {
        const idx = pages.findIndex((p) => p.id === id);
        if (idx !== -1) {
          activatePageIndex(idx);
        }
      },
      selectPageByIndex: (idx) => {
        activatePageIndex(idx);
      },
    });
    const cleanupNav = setPanelNavigation({
      isMain: () => {
        const defId = $panelConfig.defaultItem || "chats";
        return !activeId || activeId === defId;
      },
      goToMain: () => {
        goToDefaultPanel();
      },
    });

    const handleOpenChatTarget = async (payload) => {
      if (!payload) return;
      const cid = typeof payload === "object" ? payload.chatId : payload;
      const targetAcc = typeof payload === "object" ? payload.accountId : 0;
      if (cid == null || cid === 0) return;

      if (targetAcc && targetAcc !== 0) {
        const cur = await getCurrentAccount().catch(() => null);
        if (cur?.id && Number(cur.id) !== Number(targetAcc)) {
          const accs = await getAccounts().catch(() => []);
          const target = accs.find((a) => Number(a.id) === Number(targetAcc));
          if (target) {
            if (target.encryption) {
              openLockScreen({
                mode: "decrypt",
                account: target,
                onSuccess: async () => {
                  await setCurrentAccount(Number(targetAcc));
                  openChat(Number(cid));
                },
              });
              return;
            } else {
              await setCurrentAccount(Number(targetAcc));
            }
          }
        }
      }
      openChat(Number(cid));
    };

    let unlisten;
    (async () => {
      try {
        unlisten = await listen("open_chat", (event) => {
          handleOpenChatTarget(event.payload);
        });
      } catch (_) {}

      try {
        const pending = await invoke("check_pending_open_chat");
        if (pending != null && pending !== 0) handleOpenChatTarget(pending);
      } catch (_) {}
    })();

    const handleVisibility = async () => {
      if (document.visibilityState === "visible") {
        try {
          const pending = await invoke("check_pending_open_chat");
          if (pending != null && pending !== 0) handleOpenChatTarget(pending);
        } catch (_) {}
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    (async () => {
      try {
        const { pluginStore } = await import("$lib/stores/plugins");
        const { initPluginSystem } = await import("$lib/plugins/runtime");
        await pluginStore.load();
        await initPluginSystem();
      } catch (e) {
        console.error("[plugins] init error:", e);
      }
    })();

    return () => {
      cleanupNav();
      activeDragCancel?.();
      if (unlisten) unlisten();
      document.removeEventListener("visibilitychange", handleVisibility);
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", scheduleViewportSync);
      }
      if (viewportRafId != null) cancelAnimationFrame(viewportRafId);
      if (resizeRafId != null) cancelAnimationFrame(resizeRafId);
    };
  });
</script>

{#if $currentUser}
<div
  bind:this={containerEl}
  class="container"
  class:split-mode={$adaptiveLayout.isSplitMode}
  class:tablet-mode={$adaptiveLayout.deviceTier === "tablet"}
  class:desktop-mode={$adaptiveLayout.deviceTier === "desktop"}
  class:compact-left={$adaptiveLayout.isCompactLeft && $adaptiveLayout.isSplitMode}
  class:resizing={isResizingColumns}
  class:has-chat={$Session.openedChats.length > 0}
  style="--folders-rail-width: {effectiveRailWidth}px; --split-left-width: {effectiveLeftWidth}px;"
>
  {#if showRail}
    <FoldersRail railWidth={effectiveRailWidth} />
    <div
      class="column-resizer rail-resizer"
      class:active={activeResizeTarget === "rail"}
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      aria-label="Изменить ширину панели папок"
      aria-valuenow={effectiveRailWidth}
      on:pointerdown={startRailResize}
      on:dblclick={() => updateLayoutPrefs({ foldersRailWidth: DEFAULT_FOLDERS_RAIL_WIDTH })}
      on:keydown={handleRailResizerKeyDown}
    ></div>
  {/if}

  <div class="left-column">
    {#if $adaptiveLayout.isSplitMode && !showRail && activeId !== "chats"}
      <div class="split-subpage-bar" class:compact={$adaptiveLayout.isCompactLeft}>
        <button
          type="button"
          class="split-nav-btn"
          on:click={openNavigationDrawer}
          title="Главное меню"
          aria-label="Главное меню"
        >
          <span
            class="split-nav-icon"
            style="-webkit-mask-image: url('/icons/reorder.svg'); mask-image: url('/icons/reorder.svg');"
          ></span>
        </button>
        {#if !$adaptiveLayout.isCompactLeft}
          <span class="split-subpage-title">{pages[active]?.name || ""}</span>
          <button
            type="button"
            class="split-chats-back"
            on:click={() => {
              const idx = pages.findIndex((p) => p.id === "chats");
              if (idx !== -1) activatePageIndex(idx);
            }}
          >
            Чаты
          </button>
        {/if}
      </div>
    {/if}
    <div
      class="panels-slider"
      use:panelSlider={{
        getPagesCount: () => pages.length,
        getActive: () => active,
        canDrag: () => !$adaptiveLayout.isSplitMode && pages.length > 1 && $Session.openedChats.length === 0,
        ignoreSelector: ".no-panel-drag, [data-no-panel-drag]",
        onPrepare: () => ensureNeighborCardsMounted(active),
        onDragStart: handleDragStart,
        onDragMove: handleDragMove,
        onDragEnd: handleDragEnd,
      }}
    >
      <div
        class="panels-track"
        class:dragging={!$adaptiveLayout.isSplitMode && isDragging}
        class:snapping={!$adaptiveLayout.isSplitMode && isSnapping}
        style="transform: translate3d(calc({-active * 100}% + {$adaptiveLayout.isSplitMode ? 0 : dragOffset}px), 0, 0);"
      >
        {#each pages as pageItem, index (pageItem.id)}
          <Card
            {index}
            {active}
            isVisibleOnScreen={visibleIndices.has(index)}
          >
            {#if mountedCards.has(pageItem.id)}
              <svelte:component
                this={pageItem.component}
                {...(pageItem.pluginProps || {})}
                {...(pageItem.id === "calls" ? { isActive: activeId === "calls" } : {})}
                {...(pageItem.id === "logs" || pageItem.id === "notifications" ? { isTab: true } : {})}
              />
            {/if}
          </Card>
        {/each}
      </div>
    </div>

    {#if !$adaptiveLayout.isSplitMode}
      <Panel
        on:open={openCard}
        {pages}
        {active}
        isSplitMode={$adaptiveLayout.isSplitMode}
        isCompact={$adaptiveLayout.isCompactLeft}
      />
    {/if}
  </div>

  {#if $adaptiveLayout.isSplitMode}
    <div
      class="column-resizer left-resizer"
      class:active={activeResizeTarget === "left"}
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      aria-label="Изменить ширину списка чатов"
      aria-valuenow={effectiveLeftWidth}
      on:pointerdown={startLeftResize}
      on:dblclick={() => updateLayoutPrefs({ leftRatio: null, isCompactLeft: false })}
      on:keydown={handleLeftResizerKeyDown}
    ></div>
  {/if}

  <div class="chat-slot" class:has-chat={$Session.openedChats.length > 0}>
    {#if $Session.openedChats.length > 0}
      {#each $Session.openedChats as chatId (chatId)}
        <ChatWindow {chatId} isSplitMode={$adaptiveLayout.isSplitMode} />
      {/each}
    {:else if $adaptiveLayout.isSplitMode}
      <EmptyChatSlot />
    {/if}
  </div>
</div>

<WebAppManager />
{/if}

<style>
  .container {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  .container.split-mode {
    display: flex;
    flex-direction: row;
    align-items: stretch;
  }

  .container.resizing :global(iframe) {
    pointer-events: none;
  }

  .left-column {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  .container.split-mode .left-column {
    width: var(--split-left-width, 320px);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--border-subtle);
    box-sizing: border-box;
    background: var(--bg-panel);
  }

  .container.has-chat:not(.split-mode) {
    z-index: var(--z-chat, 3);
  }

  .panels-slider {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: calc(100% - var(--panel-height, 68px) - var(--safe-bottom, 0px));
    overflow: hidden;
    touch-action: pan-y;
  }

  .container.split-mode .panels-slider {
    position: relative;
    top: auto;
    left: auto;
    flex: 1 1 0;
    min-height: 0;
    height: auto;
  }

  .panels-track {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    will-change: transform;
    transition: transform 0.28s cubic-bezier(0.25, 1, 0.5, 1);
  }

  .panels-track.dragging {
    transition: none;
  }

  .panels-track.snapping {
    transition: transform 0.28s cubic-bezier(0.25, 1, 0.5, 1);
  }

  .container.split-mode .panels-track {
    transition: none !important;
  }

  .split-subpage-bar {
    height: 44px;
    padding: 0 12px;
    display: flex;
    align-items: center;
    gap: 10px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-panel);
    flex-shrink: 0;
  }

  .split-subpage-bar.compact {
    justify-content: center;
    padding: 0 6px;
  }

  .split-nav-btn {
    width: 32px;
    height: 32px;
    border: none;
    border-radius: 10px;
    background: var(--bg-surface-secondary);
    color: var(--text-primary);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    flex-shrink: 0;
  }

  .split-nav-icon {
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

  .split-subpage-title {
    flex: 1;
    min-width: 0;
    font-size: 14px;
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .split-chats-back {
    border: none;
    border-radius: 999px;
    padding: 4px 10px;
    background: var(--accent-subtle);
    color: var(--accent-primary);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
  }

  .column-resizer {
    position: relative;
    width: 6px;
    margin-left: -3px;
    margin-right: -3px;
    flex-shrink: 0;
    cursor: ew-resize;
    z-index: var(--z-resizer, 5);
    touch-action: none;
    background: transparent;
  }

  .column-resizer::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 2px;
    width: 2px;
    background: transparent;
    transition: background-color 0.14s ease;
  }

  .column-resizer:hover::after,
  .column-resizer:focus-visible::after {
    background: var(--resizer-hover-bg);
  }

  .column-resizer.active::after {
    background: var(--resizer-active-bg);
  }

  .chat-slot {
    display: none;
  }

  .chat-slot.has-chat {
    display: block;
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    z-index: var(--z-chat, 3);
    overflow: hidden;
  }

  .container.split-mode .chat-slot {
    display: block;
    position: relative;
    inset: auto;
    flex: 1 1 0;
    min-width: 0;
    width: auto;
    height: 100%;
    z-index: var(--z-base, 1);
    overflow: hidden;
  }

</style>
