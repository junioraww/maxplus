<script>
  import { onMount, onDestroy, createEventDispatcher, tick } from "svelte";
  import { horizontalWheel } from "$lib/utils/horizontalWheel";
  import {
    sortedStoriesFeed,
    selfStoryPreview,
    openStoriesViewer,
    refreshStoriesFeed,
    loadMoreStoriesFeed,
    hasMoreStories,
    isFeedLoading,
    storiesFeedCursor,
    storiesFeedGeneration
  } from "$lib/stores/stories";
  import API, { currentUser } from "$lib/stores/api";
  import { openDropout } from "$lib/services/layerManager";
  import OwnStoryContextMenu from "./OwnStoryContextMenu.svelte";
  import StoryRing from "./StoryRing.svelte";
  import StoriesTrayItem from "./StoriesTrayItem.svelte";

  export let isExpanded = true;

  const TRAY_HEIGHT = 88;
  const MAX_OVERSCROLL = 36;

  let trayHeight = isExpanded ? TRAY_HEIGHT : 0;
  let velocity = 0;
  let springRaf = null;
  let isAnimating = false;
  let scrollRowEl = null;
  let lastFillAttemptKey = "";
  let fillRetryCount = 0;
  let fillRetryTimer = null;

  async function checkFillMore() {
    await tick();
    if (!scrollRowEl || !$hasMoreStories || $isFeedLoading || trayHeight <= 0.5) return;
    const key = `${$storiesFeedGeneration}:${$storiesFeedCursor}`;
    if (lastFillAttemptKey === key) return;
    if (scrollRowEl.scrollWidth <= scrollRowEl.clientWidth + 4) {
      lastFillAttemptKey = key;
      const ok = await loadMoreStoriesFeed($API);
      if (ok) {
        fillRetryCount = 0;
      } else if (fillRetryCount < 2) {
        fillRetryCount += 1;
        clearTimeout(fillRetryTimer);
        fillRetryTimer = setTimeout(() => {
          if (lastFillAttemptKey === key) {
            lastFillAttemptKey = "";
            checkFillMore();
          }
        }, 2000);
      }
    }
  }

  $: if ($sortedStoriesFeed && $hasMoreStories && !$isFeedLoading && trayHeight > 0.5) {
    checkFillMore();
  }

  const dispatch = createEventDispatcher();

  onMount(() => {
    refreshStoriesFeed($API);
  });

  onDestroy(() => {
    clearTimeout(fillRetryTimer);
    stopSpring();
  });

  function stopSpring() {
    if (springRaf != null) {
      cancelAnimationFrame(springRaf);
      springRaf = null;
    }
    isAnimating = false;
  }

  function animateTo(targetHeight, initialVelocityPxPerMs = 0) {
    stopSpring();
    isAnimating = true;
    velocity = initialVelocityPxPerMs * 16;
    isExpanded = targetHeight > 0;

    let lastTs = performance.now();
    const stiffness = 0.22;
    const damping = 0.72;

    const step = (now) => {
      const dtMs = Math.min(32, Math.max(4, now - lastTs));
      lastTs = now;
      const dt = dtMs / 16.6667;

      const force = (targetHeight - trayHeight) * stiffness;
      velocity = (velocity + force * dt) * Math.pow(damping, dt);
      trayHeight += velocity * dt;

      if (trayHeight < 0 && targetHeight === 0) {
        trayHeight = 0;
        velocity = 0;
      }

      const settled =
        Math.abs(targetHeight - trayHeight) < 0.35 && Math.abs(velocity) < 0.2;

      if (settled) {
        trayHeight = targetHeight;
        velocity = 0;
        springRaf = null;
        isAnimating = false;
        isExpanded = targetHeight > 0;
        return;
      }

      springRaf = requestAnimationFrame(step);
    };

    springRaf = requestAnimationFrame(step);
  }

  export function getHeight() {
    return trayHeight;
  }

  export function applyDragDelta(dy) {
    stopSpring();
    if (!Number.isFinite(dy) || dy === 0) return 0;
    const prev = trayHeight;
    let effectiveDy = dy;
    if (prev >= TRAY_HEIGHT && dy > 0) {
      const over = prev - TRAY_HEIGHT;
      const factor = Math.max(0.12, 0.38 * (1 - over / MAX_OVERSCROLL));
      effectiveDy = dy * factor;
    }
    const next = Math.max(0, Math.min(TRAY_HEIGHT + MAX_OVERSCROLL, prev + effectiveDy));
    trayHeight = next;
    isExpanded = next > 2;
    return next - prev;
  }

  export function settleWithVelocity(velocityPxPerMs = 0) {
    let target;
    if (trayHeight >= TRAY_HEIGHT) {
      target = TRAY_HEIGHT;
    } else if (velocityPxPerMs > 0.25) {
      target = TRAY_HEIGHT;
    } else if (velocityPxPerMs < -0.25) {
      target = 0;
    } else {
      target = trayHeight >= TRAY_HEIGHT * 0.45 ? TRAY_HEIGHT : 0;
    }
    animateTo(target, velocityPxPerMs);
  }

  $: myId = Number($currentUser);
  $: selfPreview = $selfStoryPreview;
  $: otherPreviews = $sortedStoriesFeed.filter(
    (p) => !(Number(p.owner?.type ?? 0) === 0 && Number(p.owner?.ownerId) === myId)
  );
  $: hasStories = otherPreviews.length > 0 || (selfPreview && (selfPreview.totalCount || 0) > 0);

  let selfLongPressTimer = null;
  let suppressNextSelfClick = false;
  let lastOwnMenuOpenAt = 0;

  function openOwnStoryMenu(rect) {
    const now = Date.now();
    if (now - lastOwnMenuOpenAt < 600) return;
    lastOwnMenuOpenAt = now;
    const coords = {
      x: Math.max(8, rect?.left ?? 16),
      y: (rect?.bottom ?? 120) + 6
    };
    openDropout(OwnStoryContextMenu, {}, { coords });
  }

  function handleSelfContextMenu(e) {
    const rect = e.currentTarget?.getBoundingClientRect?.();
    openOwnStoryMenu(rect);
  }

  function handleSelfTouchStart(e) {
    clearTimeout(selfLongPressTimer);
    suppressNextSelfClick = false;
    const targetEl = e.currentTarget;
    selfLongPressTimer = setTimeout(() => {
      suppressNextSelfClick = true;
      openOwnStoryMenu(targetEl?.getBoundingClientRect?.());
    }, 480);
  }

  function handleSelfTouchEnd() {
    clearTimeout(selfLongPressTimer);
    if (suppressNextSelfClick) {
      setTimeout(() => {
        suppressNextSelfClick = false;
      }, 350);
    }
  }

  function handleSelfClick() {
    if (suppressNextSelfClick) {
      suppressNextSelfClick = false;
      return;
    }
    if (selfPreview && (selfPreview.totalCount || 0) > 0) {
      openStoriesViewer(myId);
    } else {
      dispatch("compose");
    }
  }

  function handleAddClick(e) {
    e.stopPropagation();
    dispatch("compose");
  }

  function handleOwnerClick(preview) {
    if (preview?.owner?.ownerId) {
      openStoriesViewer(preview.owner.ownerId, null, preview.owner?.type ?? 0);
    }
  }

  function handleTrayScroll(e) {
    if (!$hasMoreStories) return;
    const el = e.currentTarget;
    if (el && el.scrollLeft + el.clientWidth >= el.scrollWidth - 160) {
      loadMoreStoriesFeed($API);
    }
  }

  export function collapse() {
    if (trayHeight > 0 || isExpanded) {
      animateTo(0, -0.35);
    }
  }

  export function expand() {
    if (trayHeight < TRAY_HEIGHT || !isExpanded) {
      animateTo(TRAY_HEIGHT, 0.35);
    }
  }

  export function toggle() {
    if (trayHeight > TRAY_HEIGHT * 0.5) {
      collapse();
    } else {
      expand();
    }
  }

  $: progress = Math.max(0, Math.min(1, trayHeight / TRAY_HEIGHT));
  $: contentOpacity = Math.max(0, Math.min(1, progress / 0.65));
  $: contentTranslateY = trayHeight > TRAY_HEIGHT
    ? (trayHeight - TRAY_HEIGHT) * 0.35
    : (trayHeight - TRAY_HEIGHT) * 0.35;
</script>

<div
  class="stories-drawer-root"
  class:is-animating={isAnimating}
  class:is-collapsed={trayHeight <= 0.5}
  style="height: {Math.max(0, trayHeight)}px;"
  aria-hidden={trayHeight <= 0.5}
  inert={trayHeight <= 0.5}
>
  <div
    class="stories-tray-content"
    style="opacity: {contentOpacity}; transform: translate3d(0, {contentTranslateY}px, 0);"
  >
    <div class="stories-scroll-row" bind:this={scrollRowEl} use:horizontalWheel on:scroll={handleTrayScroll}>
      <div
        class="story-item-col"
        on:click={handleSelfClick}
        on:contextmenu|preventDefault={handleSelfContextMenu}
        on:touchstart|passive={handleSelfTouchStart}
        on:touchend={handleSelfTouchEnd}
        on:touchcancel={handleSelfTouchEnd}
        on:touchmove={handleSelfTouchEnd}
        role="button"
        tabindex="0"
      >
        <div class="ring-container self-ring-wrap">
          <StoryRing
            preview={selfPreview}
            size={62}
            isSelf={true}
            on:click={handleSelfClick}
          />
          <button
            type="button"
            class="add-badge-btn"
            on:click={handleAddClick}
            aria-label="Добавить историю"
          >
            <img src="/icons/stories/plus.svg" alt="" width="14" height="14" />
          </button>
        </div>
        <span class="owner-name-label">Вы</span>
      </div>

      {#each otherPreviews as preview (`${Number(preview.owner?.type ?? 0)}:${Number(preview.owner?.ownerId)}`)}
        <StoriesTrayItem {preview} onOwnerClick={handleOwnerClick} />
      {/each}
    </div>
  </div>
</div>

<style>
  .stories-drawer-root {
    width: 100%;
    flex-shrink: 0;
    user-select: none;
    background: transparent;
    z-index: var(--z-header, 4);
    overflow: hidden;
  }

  .stories-drawer-root.is-animating {
    will-change: height;
  }

  .stories-drawer-root.is-collapsed {
    pointer-events: none;
  }

  .stories-tray-content {
    width: 100%;
    height: 88px;
    background: transparent;
    box-sizing: border-box;
  }

  .stories-scroll-row {
    display: flex;
    align-items: center;
    height: 88px;
    gap: 12px;
    padding: 0 16px;
    box-sizing: border-box;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }

  .stories-scroll-row::-webkit-scrollbar {
    display: none;
  }

  .story-item-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 62px;
    height: 88px;
    cursor: pointer;
    flex-shrink: 0;
    box-sizing: border-box;
    outline: none;
    justify-content: flex-start;
    padding-bottom: 6px;
  }

  .ring-container {
    position: relative;
    width: 62px;
    height: 62px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .self-ring-wrap {
    position: relative;
  }

  .add-badge-btn {
    position: absolute;
    bottom: -2px;
    right: -2px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--accent-primary, #007aff);
    color: var(--accent-contrast, #ffffff);
    border: 2px solid var(--bg-panel, #ffffff);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    transition: transform 0.15s;
    z-index: var(--z-panel, 2);
  }

  .add-badge-btn:hover {
    transform: scale(1.12);
  }

  .owner-name-label {
    margin-top: auto;
    font-size: var(--font-size-caption-dynamic, 12px);
    line-height: 16px;
    font-weight: 400;
    letter-spacing: 0.025em;
    color: var(--text-primary);
    max-width: 62px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: center;
  }
</style>
