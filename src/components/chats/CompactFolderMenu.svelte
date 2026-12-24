<script>
  export let folders = [];
  export let activeFolder = "all.chat.folder";
  export let unreadCounts = new Map();
  export let onSelect = () => {};
  export let close = () => {};
</script>

<div class="compact-folder-menu" role="menu">
  <div class="menu-section-title">Папки</div>
  {#each folders as folder (folder.id)}
    {@const count = unreadCounts?.get?.(folder.id) || 0}
    {@const isActive = folder.id === activeFolder}
    <button
      type="button"
      class="menu-item"
      class:active={isActive}
      on:click={() => {
        onSelect(folder);
        close();
      }}
    >
      <span class="menu-label">{folder.title || "Все чаты"}</span>
      {#if count > 0}
        <span class="menu-badge">{count > 99 ? "99+" : count}</span>
      {/if}
      <span class="menu-check" class:active={isActive}>{isActive ? "●" : ""}</span>
    </button>
  {/each}
</div>

<style>
  .compact-folder-menu {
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

  .menu-section-title {
    padding: 6px 14px 4px;
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 600;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .menu-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 8px 14px;
    border: none;
    background: transparent;
    color: var(--dropout-text);
    font-size: var(--font-size-subtitle-dynamic, 13px);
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

  .menu-label {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .menu-badge {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 9px;
    background: var(--accent-primary);
    color: var(--text-on-accent, #ffffff);
    font-size: 11px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .menu-check {
    width: 14px;
    text-align: center;
    font-size: 11px;
    color: var(--accent-primary);
    flex-shrink: 0;
  }
</style>
