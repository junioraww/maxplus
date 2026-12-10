<script>
  import BottomSheet from "$components/main/BottomSheet.svelte";
  import { panelConfig, CATALOG, pluginPanelItems } from "$lib/stores/panel";

  export let close = null;
  export let setBackHandler = null;
  export let onAdd = null;

  $: currentItems = $panelConfig?.items || [];
  $: availableCatalogItems = [
    ...Object.values(CATALOG),
    ...Array.from($pluginPanelItems.values()),
  ].filter((item) => !currentItems.includes(item.id));

  function handleAdd(itemId) {
    if (typeof onAdd === "function") {
      onAdd(itemId);
    } else {
      panelConfig.addItem(itemId);
    }
    if (typeof close === "function") {
      close();
    }
  }
</script>

<BottomSheet title="Добавить в меню" showClose={true} {close} {setBackHandler}>
  <div class="catalog-list">
    {#each availableCatalogItems as item (item.id)}
      <button type="button" class="catalog-item" on:click={() => handleAdd(item.id)}>
        <div class="catalog-icon">
          {#if item.iconSvg}
            <span class="plugin-tab-svg">{@html item.iconSvg}</span>
          {:else}
            <span
              class="nav-icon catalog-nav-icon"
              role="img"
              aria-label={item.name}
              style="-webkit-mask-image: url('/icons/{item.icon}.svg'); mask-image: url('/icons/{item.icon}.svg');"
            ></span>
          {/if}
        </div>
        <div class="catalog-info">
          <span class="catalog-name">{item.name}</span>
        </div>
        <span class="add-action-btn" aria-hidden="true">
          <span class="add-plus-icon" style="-webkit-mask-image: url('/icons/plus.svg'); mask-image: url('/icons/plus.svg');"></span>
        </span>
      </button>
    {/each}
    {#if availableCatalogItems.length === 0}
      <div class="empty-hint">Все доступные пункты уже добавлены в меню</div>
    {/if}
  </div>
</BottomSheet>

<style>
  .catalog-list {
    padding: 8px 0 4px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .catalog-item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 10px 14px;
    background: var(--bg-surface-elevated);
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    cursor: pointer;
    text-align: left;
    transition: background 0.15s, border-color 0.15s;
  }

  .catalog-item:hover {
    background: var(--bg-active);
    border-color: var(--accent-primary);
  }

  .catalog-icon {
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: var(--bg-hover);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .catalog-nav-icon {
    width: 20px;
    height: 20px;
    display: block;
    background-color: currentColor;
    -webkit-mask-image: var(--icon-src);
    mask-image: var(--icon-src);
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
    color: var(--icon-secondary);
  }

  .plugin-tab-svg {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    color: var(--icon-secondary);
  }

  .plugin-tab-svg :global(svg) {
    width: 100%;
    height: 100%;
    display: block;
  }

  .catalog-info {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .catalog-name {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    color: var(--text-primary);
  }

  .add-action-btn {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--accent-primary);
    color: var(--accent-contrast);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .add-plus-icon {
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

  .empty-hint {
    padding: 24px;
    text-align: center;
    color: var(--text-muted);
    font-size: var(--font-size-subtitle-dynamic, 14px);
  }
</style>
