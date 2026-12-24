<script>
  import {
    adaptiveLayout,
    toggleCompactLeft,
    setFoldersLayout,
    setChatListDensity,
    resetColumnSizes,
  } from "$lib/stores/adaptiveLayout";

  export let close = () => {};

  function chooseFolders(mode) {
    setFoldersLayout(mode);
    close();
  }

  function chooseDensity(density) {
    setChatListDensity(density);
    close();
  }
</script>

<div class="layout-quick-menu" role="menu">
  <div class="menu-section-title">Колонки</div>

  <button
    type="button"
    class="menu-item"
    on:click={() => {
      toggleCompactLeft();
      close();
    }}
  >
    <span class="menu-label">Компактный список чатов</span>
    <span class="menu-check" class:active={$adaptiveLayout.isCompactLeft}>
      {$adaptiveLayout.isCompactLeft ? "✓" : ""}
    </span>
  </button>

  <button
    type="button"
    class="menu-item"
    on:click={() => {
      resetColumnSizes();
      close();
    }}
  >
    <span class="menu-label">Сбросить ширину колонок</span>
  </button>

  <div class="menu-divider"></div>
  <div class="menu-section-title">Папки</div>

  <button type="button" class="menu-item" on:click={() => chooseFolders("auto")}>
    <span class="menu-label">Авто</span>
    <span class="menu-check" class:active={$adaptiveLayout.foldersLayout === "auto"}>
      {$adaptiveLayout.foldersLayout === "auto" ? "●" : ""}
    </span>
  </button>

  <button type="button" class="menu-item" on:click={() => chooseFolders("rail")}>
    <span class="menu-label">Боковая панель</span>
    <span class="menu-check" class:active={$adaptiveLayout.foldersLayout === "rail"}>
      {$adaptiveLayout.foldersLayout === "rail" ? "●" : ""}
    </span>
  </button>

  <button type="button" class="menu-item" on:click={() => chooseFolders("tabs")}>
    <span class="menu-label">Вкладки сверху</span>
    <span class="menu-check" class:active={$adaptiveLayout.foldersLayout === "tabs"}>
      {$adaptiveLayout.foldersLayout === "tabs" ? "●" : ""}
    </span>
  </button>

  <div class="menu-divider"></div>
  <div class="menu-section-title">Размер ChatItem</div>

  <button type="button" class="menu-item" on:click={() => chooseDensity("comfortable")}>
    <span class="menu-label">Обычный (74 px)</span>
    <span class="menu-check" class:active={$adaptiveLayout.chatListDensity === "comfortable"}>
      {$adaptiveLayout.chatListDensity === "comfortable" ? "●" : ""}
    </span>
  </button>

  <button type="button" class="menu-item" on:click={() => chooseDensity("compact")}>
    <span class="menu-label">Компактный (62 px)</span>
    <span class="menu-check" class:active={$adaptiveLayout.chatListDensity === "compact"}>
      {$adaptiveLayout.chatListDensity === "compact" ? "●" : ""}
    </span>
  </button>
</div>

<style>
  .layout-quick-menu {
    min-width: 224px;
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
    gap: 10px;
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

  .menu-check {
    width: 16px;
    text-align: center;
    font-size: 12px;
    color: var(--accent-primary);
    flex-shrink: 0;
  }

  .menu-divider {
    height: 1px;
    margin: 4px 10px;
    background: var(--border-subtle);
  }
</style>
