<script>
  import { onMount } from "svelte";
  import SettingsPageWrapper from "$components/settings/SettingsPageWrapper.svelte";
  import API, { currentUser, currentUserDetails } from "$lib/stores/api";
  import { isInvokeError } from "$lib/utils/invoke";
  import {
    closeStoriesHistory,
    openStoriesViewer,
    openStoryComposer
  } from "$lib/stores/stories";
  import { getProxiedMediaUrl, previewDataToBlobUrl } from "$lib/utils/images";

  const PAGE_SIZE = 30;

  let items = [];
  let marker = 0;
  let hasMore = false;
  let initialLoading = true;
  let initialError = false;
  let unsupportedError = false;
  let loadingMore = false;
  let loadMoreError = false;
  let scrollEl = null;

  function isUnsupportedOpcodeError(err) {
    const raw = String(err?.error || err?.text || err?.message || err || "");
    return raw.includes("proto.opcode") || raw.includes("Unknown opcode") || raw.includes("Неизвестный opcode");
  }

  $: myId = Number($currentUserDetails?.id || $currentUser || 0);

  onMount(() => {
    loadInitial();
  });

  async function loadInitial() {
    initialLoading = true;
    initialError = false;
    unsupportedError = false;
    loadMoreError = false;
    marker = 0;
    try {
      const res = await $API.getStoriesHistory(PAGE_SIZE, 0);
      if (isInvokeError(res)) {
        throw res;
      }
      const list = Array.isArray(res?.stories) ? res.stories : [];
      items = list;
      const nextMarker = Number(res?.marker ?? 0);
      marker = nextMarker;
      hasMore = nextMarker !== 0 && list.length > 0;
    } catch (err) {
      console.warn("[StoriesHistoryModal] loadInitial failed:", err);
      if (isUnsupportedOpcodeError(err)) {
        unsupportedError = true;
      } else {
        initialError = true;
      }
    } finally {
      initialLoading = false;
    }
  }

  let loadMorePromise = null;

  async function loadMore() {
    if (loadMorePromise) return loadMorePromise;
    if (loadingMore || !hasMore || !marker) return null;
    loadingMore = true;
    loadMoreError = false;
    loadMorePromise = (async () => {
      try {
        const res = await $API.getStoriesHistory(PAGE_SIZE, marker);
        if (isInvokeError(res)) {
          throw res;
        }
        const list = Array.isArray(res?.stories) ? res.stories : [];
        const seen = new Set(items.map((s) => Number(s.id)));
        const nextItems = list.filter((s) => !seen.has(Number(s.id)));
        items = [...items, ...nextItems];
        const nextMarker = Number(res?.marker ?? 0);
        marker = nextMarker;
        hasMore = nextMarker !== 0 && list.length > 0;
        return { stories: items, hasMore };
      } catch (err) {
        console.warn("[StoriesHistoryModal] loadMore failed:", err);
        loadMoreError = true;
        return { stories: items, hasMore };
      } finally {
        loadingMore = false;
        loadMorePromise = null;
      }
    })();
    return loadMorePromise;
  }

  function handleScroll() {
    if (!scrollEl || loadingMore || loadMoreError || !hasMore) return;
    const remaining = scrollEl.scrollHeight - (scrollEl.scrollTop + scrollEl.clientHeight);
    if (remaining < 320) {
      loadMore();
    }
  }

  function getThumbnailUrl(story) {
    const m = story?.media;
    if (!m) return "";
    const isVideo = m._type === "VIDEO" || m.mediaType === "VIDEO";
    const raw = isVideo
      ? (m.thumbnailUrl || m.previewUrl || m.thumbnail || "")
      : (m.photoUrl || m.baseUrl || m.url || m.thumbnailUrl || m.previewUrl || m.thumbnail || "");
    if (raw) return getProxiedMediaUrl(raw);
    if (m.previewData) {
      const blobUrl = previewDataToBlobUrl(m.previewData);
      if (blobUrl) return blobUrl;
      if (typeof m.previewData === "string") {
        return m.previewData.startsWith("data:") ? m.previewData : `data:image/jpeg;base64,${m.previewData}`;
      }
    }
    return "";
  }

  function isVideoStory(story) {
    const m = story?.media;
    return m?._type === "VIDEO" || m?.mediaType === "VIDEO";
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.round(Number(ms || 0) / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${String(sec).padStart(2, "0")}`;
  }

  async function loadMoreForViewer() {
    await loadMore();
    return { stories: items, hasMore };
  }

  function handleOpenStory(story) {
    if (!story?.id || !myId) return;
    openStoriesViewer(myId, story.id, 0, {
      mode: "history",
      stories: items,
      onLoadMoreHistory: hasMore ? loadMoreForViewer : null
    });
  }

  function handleCreateStory() {
    closeStoriesHistory();
    openStoryComposer();
  }
</script>

<SettingsPageWrapper title="Мои истории" onClose={closeStoriesHistory}>
  <div class="history-root" bind:this={scrollEl} on:scroll={handleScroll}>
    {#if initialLoading}
      <div class="history-center-state">
        <div class="history-spinner" aria-label="Загрузка"></div>
      </div>
    {:else if unsupportedError}
      <div class="history-center-state">
        <div class="state-icon-circle" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"></circle>
            <line x1="12" y1="8" x2="12" y2="12"></line>
            <line x1="12" y1="16" x2="12.01" y2="16"></line>
          </svg>
        </div>
        <h3 class="state-title">Архив историй недоступен</h3>
        <p class="state-subtitle">Сервер пока не поддерживает просмотр архива историй</p>
      </div>
    {:else if initialError}
      <div class="history-center-state">
        <div class="state-icon-circle" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"></circle>
            <line x1="12" y1="8" x2="12" y2="12"></line>
            <line x1="12" y1="16" x2="12.01" y2="16"></line>
          </svg>
        </div>
        <h3 class="state-title">Техническая заминка</h3>
        <p class="state-subtitle">Подождите и попробуйте ещё раз</p>
        <button type="button" class="state-cta-btn" on:click={loadInitial}>
          Повторить
        </button>
      </div>
    {:else if items.length === 0}
      <div class="history-center-state">
        <div class="state-icon-circle" aria-hidden="true">
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8"></path>
            <polyline points="3 3 3 8 8 8"></polyline>
            <polyline points="12 7 12 12 15 14"></polyline>
          </svg>
        </div>
        <h3 class="state-title">Место для воспоминаний</h3>
        <p class="state-subtitle">Здесь можно будет пересмотреть истории и вспомнить, как всё было</p>
        <button type="button" class="state-cta-btn" on:click={handleCreateStory}>
          Создать историю
        </button>
      </div>
    {:else}
      <div class="history-grid-container">
        <div class="history-grid">
          {#each items as story (story.id)}
            {@const thumb = getThumbnailUrl(story)}
            {@const isVid = isVideoStory(story)}
            <button
              type="button"
              class="history-tile"
              on:click={() => handleOpenStory(story)}
              aria-label="Открыть историю"
            >
              {#if thumb}
                <img src={thumb} alt="" loading="lazy" class="history-tile-img" />
              {:else}
                <div class="history-tile-fallback" aria-hidden="true">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="3" y="3" width="18" height="18" rx="3"></rect>
                    <circle cx="8.5" cy="8.5" r="1.5"></circle>
                    <polyline points="21 15 16 10 5 21"></polyline>
                  </svg>
                </div>
              {/if}

              {#if isVid}
                <span class="history-video-badge">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <polygon points="6 4 20 12 6 20 6 4"></polygon>
                  </svg>
                  {#if story.media?.duration}
                    <span>{formatDuration(story.media.duration)}</span>
                  {/if}
                </span>
              {/if}
            </button>
          {/each}

          {#if loadingMore}
            <div class="history-footer-span">
              <div class="history-spinner small" aria-label="Загрузка"></div>
            </div>
          {:else if loadMoreError}
            <div class="history-footer-span">
              <button type="button" class="footer-retry-btn" on:click={loadMore}>
                Повторить загрузку
              </button>
            </div>
          {/if}
        </div>
      </div>
    {/if}
  </div>
</SettingsPageWrapper>

<style>
  .history-root {
    width: 100%;
    height: 100%;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    background: var(--settings-bg, var(--bg-app));
    color: var(--settings-text-primary, var(--text-primary));
    padding-bottom: calc(16px + var(--safe-area-bottom, var(--safe-bottom, 0px)));
    box-sizing: border-box;
  }

  .history-center-state {
    min-height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 32px 24px;
    box-sizing: border-box;
    gap: 10px;
  }

  .state-icon-circle {
    width: 64px;
    height: 64px;
    border-radius: 50%;
    background: var(--settings-card-bg, var(--bg-secondary));
    color: var(--settings-text-secondary, var(--text-secondary));
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 6px;
  }

  .state-title {
    margin: 0;
    font-size: var(--font-size-title-3, 18px);
    font-weight: 600;
    color: var(--settings-text-primary, var(--text-primary));
  }

  .state-subtitle {
    margin: 0;
    max-width: 300px;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    line-height: 1.4;
    color: var(--settings-text-muted, var(--text-muted));
  }

  .state-cta-btn {
    margin-top: 10px;
    padding: 10px 22px;
    border-radius: 999px;
    border: none;
    background: var(--accent-primary);
    color: var(--accent-contrast, var(--viewer-text));
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, transform 0.12s ease;
  }

  .state-cta-btn:hover {
    background: var(--accent-primary-hover, var(--accent-primary));
  }

  .state-cta-btn:active {
    transform: scale(0.97);
  }

  .history-grid-container {
    width: 100%;
    max-width: 760px;
    margin: 0 auto;
    box-sizing: border-box;
  }

  .history-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 2px;
  }

  @media (min-width: 640px) {
    .history-grid-container {
      padding: 8px 16px 0;
    }

    .history-grid {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 4px;
    }
  }

  .history-tile {
    position: relative;
    width: 100%;
    aspect-ratio: 9 / 16;
    padding: 0;
    margin: 0;
    border: none;
    background: var(--settings-card-bg, var(--bg-secondary));
    overflow: hidden;
    cursor: pointer;
    display: block;
  }

  @media (min-width: 640px) {
    .history-tile {
      border-radius: 8px;
    }
  }

  .history-tile-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    transition: transform 0.18s ease;
  }

  .history-tile:hover .history-tile-img {
    transform: scale(1.03);
  }

  .history-tile:active .history-tile-img {
    transform: scale(0.98);
  }

  .history-tile-fallback {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--settings-text-muted, var(--text-muted));
  }

  .history-video-badge {
    position: absolute;
    right: 6px;
    bottom: 6px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 6px;
    border-radius: 999px;
    background: var(--viewer-pill-bg);
    color: var(--viewer-text);
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 600;
    line-height: 1.2;
    pointer-events: none;
  }

  .history-footer-span {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 18px 0;
  }

  .footer-retry-btn {
    padding: 8px 18px;
    border-radius: 999px;
    border: 1px solid var(--settings-separator, var(--border-subtle));
    background: var(--settings-card-bg, var(--bg-secondary));
    color: var(--settings-text-primary, var(--text-primary));
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    cursor: pointer;
  }

  .history-spinner {
    width: 34px;
    height: 34px;
    border: 3px solid var(--settings-separator, var(--border-subtle));
    border-top-color: var(--accent-primary);
    border-radius: 50%;
    animation: historySpin 0.8s linear infinite;
  }

  .history-spinner.small {
    width: 24px;
    height: 24px;
    border-width: 2.5px;
  }

  @keyframes historySpin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
