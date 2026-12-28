<script>
  import { serverConfig } from "$lib/stores/api";
  import { openStoryComposer, openStoriesHistory } from "$lib/stores/stories";

  export let close = () => {};

  function handleAddStory() {
    close();
    openStoryComposer();
  }

  function handleOpenHistory() {
    close();
    openStoriesHistory();
  }
</script>

<div class="own-story-menu" role="menu">
  <button type="button" class="menu-item" role="menuitem" on:click={handleAddStory}>
    <span class="menu-icon" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="9"></circle>
        <line x1="12" y1="8" x2="12" y2="16"></line>
        <line x1="8" y1="12" x2="16" y2="12"></line>
      </svg>
    </span>
    <span class="menu-label">Добавить историю</span>
  </button>

  {#if $serverConfig?.["stories-history"] === true}
    <button type="button" class="menu-item" role="menuitem" on:click={handleOpenHistory}>
      <span class="menu-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8"></path>
          <polyline points="3 3 3 8 8 8"></polyline>
          <polyline points="12 7 12 12 15 14"></polyline>
        </svg>
      </span>
      <span class="menu-label">Открыть мои истории</span>
    </button>
  {/if}
</div>

<style>
  .own-story-menu {
    min-width: 210px;
    max-width: 260px;
    background: var(--dropout-bg);
    border: 1px solid var(--border-subtle);
    border-radius: var(--dropout-radius, 14px);
    box-shadow: var(--dropout-shadow);
    padding: 6px 0;
    display: flex;
    flex-direction: column;
    color: var(--dropout-text);
    user-select: none;
    overflow: hidden;
  }

  .menu-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 10px 14px;
    border: none;
    background: transparent;
    color: var(--dropout-text);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    cursor: pointer;
    text-align: left;
    transition: background-color 0.14s ease;
  }

  .menu-item:hover {
    background: var(--dropout-item-hover);
  }

  .menu-item:active {
    background: var(--dropout-item-active);
  }

  .menu-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .menu-label {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
