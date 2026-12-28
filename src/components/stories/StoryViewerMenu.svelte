<script>
  export let isMe = false;
  export let isHistoryMode = false;
  export let canSave = true;
  export let canDelete = false;
  export let canOpenProfile = false;
  export let canHideAuthor = false;
  export let isAuthorHidden = false;
  export let canReport = false;
  export let onSave = () => {};
  export let onDelete = () => {};
  export let onOpenProfile = () => {};
  export let onToggleHideAuthor = () => {};
  export let onReport = () => {};
  export let close = () => {};
</script>

<div class="story-viewer-menu" role="menu">
  {#if !isMe && canOpenProfile}
    <button type="button" class="menu-item" role="menuitem" on:click={() => { close(); onOpenProfile(); }}>
      <span class="menu-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="8" r="4"></circle>
          <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"></path>
        </svg>
      </span>
      <span class="menu-label">Перейти в профиль</span>
    </button>
  {/if}

  {#if !isMe && canHideAuthor}
    <button type="button" class="menu-item" class:danger={!isAuthorHidden} role="menuitem" on:click={() => { close(); onToggleHideAuthor(); }}>
      <span class="menu-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"></path>
          <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"></path>
          <line x1="1" y1="1" x2="23" y2="23"></line>
        </svg>
      </span>
      <span class="menu-label">{isAuthorHidden ? "Не скрывать истории" : "Скрыть истории автора"}</span>
    </button>
  {/if}

  {#if canSave}
    <button type="button" class="menu-item" role="menuitem" on:click={() => { close(); onSave(); }}>
      <span class="menu-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
      </span>
      <span class="menu-label">Сохранить в галерею</span>
    </button>
  {/if}

  {#if isMe && !isHistoryMode && canDelete}
    <button type="button" class="menu-item danger" role="menuitem" on:click={() => { close(); onDelete(); }}>
      <span class="menu-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
          <path d="M10 11v6"></path>
          <path d="M14 11v6"></path>
        </svg>
      </span>
      <span class="menu-label">Удалить</span>
    </button>
  {/if}

  {#if !isMe && canReport}
    <button type="button" class="menu-item danger" role="menuitem" on:click={() => { close(); onReport(); }}>
      <span class="menu-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <line x1="12" y1="8" x2="12" y2="12"></line>
          <line x1="12" y1="16" x2="12.01" y2="16"></line>
        </svg>
      </span>
      <span class="menu-label">Пожаловаться</span>
    </button>
  {/if}
</div>

<style>
  .story-viewer-menu {
    min-width: 220px;
    max-width: 270px;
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

  .menu-item.danger {
    color: var(--status-danger);
  }

  .menu-item.danger .menu-icon {
    color: var(--status-danger);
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
