<script>
  import { createEventDispatcher, onMount, onDestroy } from "svelte";
  import ChatItem from "./ChatItem.svelte";
  import { isSplitMode, isCompactLeft } from "$lib/stores/adaptiveLayout";

  export let chats = [];
  export let isSelectionMode = false;
  export let selectedChats = new Set();
  export let loading = false;
  export let getTrayHeight = () => 0;
  export let onTrayDrag = null;
  export let onTrayRelease = null;
  export let onTrayWheel = null;

  const dispatch = createEventDispatcher();

  const CHUNK_SIZE = 25;
  let visibleCount = CHUNK_SIZE;

  let listEl;
  let sentinelEl;
  let observer;

  function loadMore() {
    if (visibleCount < chats.length) {
      visibleCount = Math.min(visibleCount + CHUNK_SIZE, chats.length);
    }
    dispatch("loadMore");
  }

  function handleIntersect(entries) {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        loadMore();
      }
    }
  }

  function handleListScroll(e) {
    const el = e.currentTarget;
    dispatch("scroll", { scrollTop: el.scrollTop });
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 400) {
      loadMore();
    }
  }

  function handleWheel(e) {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const rawDeltaY = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    const dy = -rawDeltaY;
    const trayH = getTrayHeight ? getTrayHeight() : 0;
    const atTop = !listEl || listEl.scrollTop <= 1;

    if (onTrayWheel && ((trayH > 0 && dy < 0 && atTop) || (atTop && dy > 0))) {
      e.preventDefault();
      onTrayWheel(dy * 0.75);
      return;
    }

    if (atTop && rawDeltaY < -15) {
      dispatch("wheelUp");
    } else if (rawDeltaY > 15) {
      dispatch("wheelDown");
    }
  }

  let touchStartX = 0;
  let touchStartY = 0;
  let touchLastY = 0;
  let touchLastTime = 0;
  let touchVelocityY = 0;
  let touchLock = null;
  let isDraggingTray = false;

  function handleTouchStart(e) {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    touchStartX = t.clientX;
    touchStartY = t.clientY;
    touchLastY = t.clientY;
    touchLastTime = performance.now();
    touchVelocityY = 0;
    touchLock = null;
    isDraggingTray = false;
  }

  function handleTouchMove(e) {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartX;
    const totalDy = t.clientY - touchStartY;

    if (touchLock === null) {
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(totalDy)) {
        touchLock = "h";
        return;
      }
      if (Math.abs(totalDy) > 6 && Math.abs(totalDy) >= Math.abs(dx)) {
        touchLock = "v";
      } else {
        return;
      }
    }

    if (touchLock !== "v") return;

    const now = performance.now();
    const dt = Math.max(1, now - touchLastTime);
    const stepDy = t.clientY - touchLastY;
    touchLastY = t.clientY;
    touchLastTime = now;
    touchVelocityY = touchVelocityY * 0.55 + (stepDy / dt) * 0.45;

    const trayH = getTrayHeight ? getTrayHeight() : 0;
    const atTop = !listEl || listEl.scrollTop <= 1;

    if (onTrayDrag && ((trayH > 0.5 && stepDy < 0 && atTop) || (atTop && stepDy > 0) || (isDraggingTray && trayH > 0.5))) {
      e.preventDefault();
      isDraggingTray = true;
      onTrayDrag(stepDy);
    } else if (isDraggingTray) {
      isDraggingTray = false;
      onTrayRelease?.(touchVelocityY);
    }
  }

  function handleTouchEnd() {
    if (isDraggingTray) {
      isDraggingTray = false;
      onTrayRelease?.(touchVelocityY);
    }
    touchLock = null;
  }

  let mouseActive = false;
  let mouseStartX = 0;
  let mouseStartY = 0;
  let mouseLastY = 0;
  let mouseLastTime = 0;
  let mouseVelocityY = 0;
  let mouseLock = null;
  let isMouseDraggingTray = false;
  let suppressClickUntil = 0;

  function handleDocumentMouseLeave(e) {
    if (!e.relatedTarget) {
      handleMouseUp();
    }
  }

  function handleMouseDown(e) {
    if (e.button !== 0) return;
    cleanupMouseListeners();
    mouseActive = true;
    mouseStartX = e.clientX;
    mouseStartY = e.clientY;
    mouseLastY = e.clientY;
    mouseLastTime = performance.now();
    mouseVelocityY = 0;
    mouseLock = null;
    isMouseDraggingTray = false;
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    window.addEventListener("blur", handleMouseUp);
    document.addEventListener("mouseleave", handleDocumentMouseLeave);
  }

  function handleMouseMove(e) {
    if (!mouseActive) return;
    if ((e.buttons & 1) === 0) {
      handleMouseUp();
      return;
    }
    const dx = e.clientX - mouseStartX;
    const totalDy = e.clientY - mouseStartY;

    if (mouseLock === null) {
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(totalDy)) {
        mouseLock = "h";
        cleanupMouseListeners();
        return;
      }
      if (Math.abs(totalDy) > 6 && Math.abs(totalDy) >= Math.abs(dx)) {
        mouseLock = "v";
      } else {
        return;
      }
    }

    if (mouseLock !== "v") return;
    e.preventDefault();

    const now = performance.now();
    const dt = Math.max(1, now - mouseLastTime);
    const stepDy = e.clientY - mouseLastY;
    mouseLastY = e.clientY;
    mouseLastTime = now;
    const instV = Math.max(-2.0, Math.min(2.0, stepDy / dt));
    mouseVelocityY = mouseVelocityY * 0.55 + instV * 0.45;

    const trayH = getTrayHeight ? getTrayHeight() : 0;
    const atTop = !listEl || listEl.scrollTop <= 1;

    if (onTrayDrag && ((trayH > 0.5 && stepDy < 0 && atTop) || (atTop && stepDy > 0) || (isMouseDraggingTray && trayH > 0.5))) {
      isMouseDraggingTray = true;
      onTrayDrag(stepDy);
    } else {
      if (isMouseDraggingTray) {
        isMouseDraggingTray = false;
        onTrayRelease?.(mouseVelocityY);
      }
      if (listEl) {
        listEl.scrollTop -= stepDy;
      }
    }
  }

  function cleanupMouseListeners() {
    mouseActive = false;
    window.removeEventListener("mousemove", handleMouseMove);
    window.removeEventListener("mouseup", handleMouseUp);
    window.removeEventListener("blur", handleMouseUp);
    document.removeEventListener("mouseleave", handleDocumentMouseLeave);
  }

  function handleMouseUp() {
    if (mouseLock === "v") {
      suppressClickUntil = performance.now() + 180;
    }
    if (isMouseDraggingTray) {
      isMouseDraggingTray = false;
      onTrayRelease?.(mouseVelocityY);
    }
    mouseLock = null;
    cleanupMouseListeners();
  }

  function handleClickCapture(e) {
    if (performance.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  onMount(() => {
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(handleIntersect, {
        root: listEl,
        rootMargin: "300px",
      });
      if (sentinelEl) {
        observer.observe(sentinelEl);
      }
    }
    if (listEl) {
      listEl.addEventListener("wheel", handleWheel, { passive: false });
      listEl.addEventListener("touchstart", handleTouchStart, { passive: true });
      listEl.addEventListener("touchmove", handleTouchMove, { passive: false });
      listEl.addEventListener("touchend", handleTouchEnd, { passive: true });
      listEl.addEventListener("touchcancel", handleTouchEnd, { passive: true });
      listEl.addEventListener("mousedown", handleMouseDown);
      listEl.addEventListener("click", handleClickCapture, true);
    }
  });

  onDestroy(() => {
    cleanupMouseListeners();
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (listEl) {
      listEl.removeEventListener("wheel", handleWheel);
      listEl.removeEventListener("touchstart", handleTouchStart);
      listEl.removeEventListener("touchmove", handleTouchMove);
      listEl.removeEventListener("touchend", handleTouchEnd);
      listEl.removeEventListener("touchcancel", handleTouchEnd);
      listEl.removeEventListener("mousedown", handleMouseDown);
      listEl.removeEventListener("click", handleClickCapture, true);
    }
  });

  $: if (sentinelEl && observer) {
    observer.disconnect();
    if (visibleCount < chats.length) {
      observer.observe(sentinelEl);
    }
  }

  $: visibleChats = chats.slice(0, visibleCount);
</script>

<div
  bind:this={listEl}
  class="chat-list-inner"
  on:scroll={handleListScroll}
>
  {#if loading}
    <div class="state">Загрузка...</div>
  {:else if chats.length === 0}
    <div class="empty-folder-state">
      <div class="empty-icon-wrap">
        <img src="/icons/folder.svg" class="empty-folder-icon" alt="" />
      </div>
      <h3 class="empty-title font-title">В этой папке пусто</h3>
      <p class="empty-subtitle">Чаты появятся здесь автоматически или добавьте их вручную</p>
    </div>
  {:else}
    {#each visibleChats as chat (chat.id)}
      <ChatItem
        {chat}
        compact={$isCompactLeft && $isSplitMode}
        selectionMode={isSelectionMode}
        isSelected={selectedChats.has(chat.id)}
        isPinned={chat.isPinned}
        on:open
        on:longpress
        on:toggle
      />
    {/each}

    {#if visibleCount < chats.length}
      <div bind:this={sentinelEl} class="scroll-sentinel"></div>
    {/if}

    {#if !($isCompactLeft && $isSplitMode)}
      <div class="chat-list-bottom-actions">
        <button class="bottom-action-item" on:click={() => dispatch("findContact")}>
          <div class="action-icon-wrap">
            <img src="/icons/phone.svg" width="24" height="24" alt="" class="theme-icon" />
          </div>
          <span class="action-label">Найти по номеру телефона</span>
        </button>
        <button class="bottom-action-item" on:click={() => dispatch("inviteLink")}>
          <div class="action-icon-wrap">
            <img src="/icons/link.svg" width="24" height="24" alt="" class="theme-icon" />
          </div>
          <span class="action-label">Пригласить по ссылке</span>
        </button>
      </div>
    {/if}
  {/if}
</div>

<style>
  .chat-list-inner {
    flex: 1;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    margin: 0;
    display: flex;
    flex-direction: column;
    contain: layout;
    -webkit-overflow-scrolling: touch;
  }

  .state {
    text-align: center;
    color: var(--text-muted, #8b929e);
    font-size: var(--font-size-body-dynamic, 16px);
    margin-top: 60px;
  }

  .empty-folder-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 80px 24px 40px;
    text-align: center;
    user-select: none;
    margin: auto 0;
  }

  .empty-icon-wrap {
    width: 72px;
    height: 72px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.04);
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 16px;
  }

  .empty-folder-icon {
    width: 36px;
    height: 36px;
    opacity: 0.45;
    filter: brightness(0) invert(var(--icon-invert, 1));
  }

  .empty-title {
    font-size: var(--font-size-headline, 17px);
    font-weight: var(--font-weight-title, 600);
    line-height: 22px;
    color: var(--text-primary);
    margin: 0 0 8px;
  }

  .empty-subtitle {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: var(--font-weight-normal, 400);
    line-height: 18px;
    color: var(--text-muted, #8b929e);
    margin: 0;
    max-width: 260px;
  }

  .scroll-sentinel {
    height: 1px;
    width: 100%;
    pointer-events: none;
    opacity: 0;
  }

  .chat-list-bottom-actions {
    display: flex;
    flex-direction: column;
    padding: 8px 0 24px;
    margin-top: 4px;
  }

  .bottom-action-item {
    display: flex;
    align-items: center;
    height: 56px;
    padding: 0 12px 0 18px;
    border: none;
    background: transparent;
    cursor: pointer;
    text-align: left;
    transition: background-color 0.15s ease;
    width: 100%;
    box-sizing: border-box;
  }

  .bottom-action-item:hover {
    background-color: var(--bg-surface-subtle, rgba(255, 255, 255, 0.05));
  }

  .action-icon-wrap {
    width: 24px;
    height: 24px;
    margin-right: 18px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .action-icon-wrap img {
    width: 24px;
    height: 24px;
    opacity: 0.9;
  }

  .action-label {
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 500;
    color: var(--text-primary, #ffffff);
    line-height: 20px;
  }
</style>
