<script>
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import API from "$lib/stores/api";
  import { getContact, updateContact } from "$lib/stores/contacts";
  import StoryStatsRow from "./StoryStatsRow.svelte";

  export let storyId = 0;
  export let initialTab = 0;
  export let viewsCount = 0;
  export let reactionsCount = 0;
  export let close = () => {};

  let statsTab = initialTab;
  let scrollEl = null;
  let tabState = {
    0: { list: [], marker: 0, loaded: false, loading: false, loadingMore: false, error: false },
    1: { list: [], marker: 0, loaded: false, loading: false, loadingMore: false, error: false }
  };

  $: showTabs = Number(reactionsCount || 0) > 0;
  $: sheetTitle = showTabs ? "Реакции и просмотры" : "Просмотры";
  $: activeState = tabState[statsTab];

  onMount(() => {
    loadPage(statsTab, 0, false);
  });

  async function loadPage(tab, markerVal = 0, append = false) {
    if (!storyId) return;
    tabState = {
      ...tabState,
      [tab]: {
        ...tabState[tab],
        loading: !append,
        loadingMore: append,
        error: false,
        ...(append ? {} : { list: [], marker: 0 })
      }
    };
    try {
      const resp = await $API.getStoryDetailedStats(storyId, tab, markerVal);
      const batch = resp?.storyDetailedStats || [];
      const curList = tabState[tab].list;
      let nextList;
      if (append) {
        const seen = new Set(curList.map((u) => Number(u.userId)));
        nextList = [...curList, ...batch.filter((u) => u?.userId != null && !seen.has(Number(u.userId)))];
      } else {
        const seen = new Set();
        nextList = batch.filter((u) => {
          const uid = Number(u?.userId);
          if (!uid || seen.has(uid)) return false;
          seen.add(uid);
          return true;
        });
      }
      tabState = {
        ...tabState,
        [tab]: {
          list: nextList,
          marker: Number(resp?.marker ?? 0),
          loaded: true,
          loading: false,
          loadingMore: false,
          error: false
        }
      };
      fetchMissingContacts(batch).catch(() => {});
    } catch (_) {
      tabState = {
        ...tabState,
        [tab]: {
          ...tabState[tab],
          loaded: true,
          loading: false,
          loadingMore: false,
          error: !append
        }
      };
    }
  }

  async function fetchMissingContacts(batch) {
    if (!Array.isArray(batch) || batch.length === 0 || typeof $API?.fetchContacts !== "function") return;
    const missing = [];
    for (const item of batch) {
      const uid = Number(item?.userId);
      if (!uid) continue;
      const existing = get(getContact(uid));
      if (!existing || (!existing.names?.length && !existing.firstName && !existing.name)) {
        missing.push(uid);
      }
    }
    if (missing.length === 0) return;
    const res = await $API.fetchContacts(missing);
    const list = res?.contacts || res?.users || (Array.isArray(res) ? res : []);
    for (const c of list) {
      if (c && c.id != null) {
        await updateContact(c).catch(() => {});
      }
    }
  }

  function switchTab(tab) {
    if (statsTab === tab) return;
    statsTab = tab;
    if (!tabState[tab].loaded && !tabState[tab].loading) {
      loadPage(tab, 0, false);
    }
  }

  function loadMore() {
    const st = tabState[statsTab];
    if (st.loadingMore || !st.marker) return;
    loadPage(statsTab, st.marker, true);
  }

  function handleListScroll() {
    if (!scrollEl) return;
    const remaining = scrollEl.scrollHeight - (scrollEl.scrollTop + scrollEl.clientHeight);
    if (remaining < 120) {
      loadMore();
    }
  }
</script>

<div class="story-stats-sheet">
  <div class="sheet-drag-handle" aria-hidden="true"></div>
  <h3 class="stats-sheet-title">{sheetTitle}</h3>

  {#if showTabs}
    <div class="stats-header">
      <div class="stats-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={statsTab === 0}
          class="stats-tab-btn"
          class:active={statsTab === 0}
          on:click={() => switchTab(0)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
            <circle cx="12" cy="12" r="3"></circle>
          </svg>
          <span>Просмотры</span>
          {#if viewsCount > 0}
            <span class="stats-tab-count">{viewsCount}</span>
          {/if}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={statsTab === 1}
          class="stats-tab-btn"
          class:active={statsTab === 1}
          on:click={() => switchTab(1)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>
          </svg>
          <span>Реакции</span>
          {#if reactionsCount > 0}
            <span class="stats-tab-count">{reactionsCount}</span>
          {/if}
        </button>
      </div>
    </div>
  {/if}

  {#if activeState.loading}
    <div class="stats-empty">Загрузка...</div>
  {:else if activeState.error}
    <div class="stats-empty">
      <div>Не удалось загрузить список</div>
      <button type="button" class="stats-more-btn" on:click={() => loadPage(statsTab, 0, false)}>
        Повторить
      </button>
    </div>
  {:else if activeState.list.length === 0}
    <div class="stats-empty">{statsTab === 1 ? "Пока нет реакций" : "Пока нет просмотров"}</div>
  {:else}
    <div class="stats-list-scroll" bind:this={scrollEl} on:scroll={handleListScroll}>
      {#each activeState.list as item (item.userId)}
        <StoryStatsRow {item} />
      {/each}
      {#if activeState.loadingMore}
        <div class="stats-empty">Загрузка...</div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .story-stats-sheet {
    width: 100%;
    max-height: 58dvh;
    background: var(--settings-surface);
    color: var(--settings-text-primary);
    border-top-left-radius: 20px;
    border-top-right-radius: 20px;
    padding: 10px 16px calc(16px + var(--safe-area-bottom, var(--safe-bottom, 0px))) 16px;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
  }

  .sheet-drag-handle {
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--settings-separator);
    margin: 0 auto 12px;
    flex-shrink: 0;
  }

  .stats-sheet-title {
    margin: 0 0 14px;
    color: var(--settings-text-primary);
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 600;
    text-align: center;
  }

  .stats-header {
    display: flex;
    justify-content: center;
    align-items: center;
    margin-bottom: 12px;
  }

  .stats-tabs {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .stats-tab-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 14px;
    border-radius: 999px;
    border: none;
    background: transparent;
    color: var(--settings-text-muted);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }

  .stats-tab-btn.active {
    background: var(--settings-card-bg);
    color: var(--settings-text-primary);
  }

  .stats-tab-count {
    font-size: var(--font-size-caption-dynamic, 12px);
    opacity: 0.85;
  }

  .stats-list-scroll {
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .stats-more-btn {
    margin-top: 8px;
    padding: 8px 14px;
    border-radius: 12px;
    border: 1px solid var(--settings-separator);
    background: var(--settings-card-bg);
    color: var(--settings-text-primary);
    font-size: var(--font-size-caption-dynamic, 13px);
    font-weight: 500;
    cursor: pointer;
    align-self: center;
  }

  .stats-empty {
    text-align: center;
    padding: 24px 0;
    color: var(--settings-text-muted);
    font-size: var(--font-size-subtitle-dynamic, 14px);
  }
</style>
