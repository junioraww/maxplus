<script>
  export let title = "";
  export let description = "";
  export let options = [];
  export let selected = "";
  export let close = () => {};
  export let setBackHandler = null;

  $: if (setBackHandler) {
    setBackHandler(() => {
      close(null);
      return false;
    });
  }
</script>

<!-- svelte-ignore a11y-click-events-have-key-events -->
<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="sheet-card" on:click|stopPropagation role="dialog">
  <div class="bottom-sheet-handle"></div>
  <h3 class="sheet-title">{title}</h3>
  {#if description}
    <p class="sheet-desc">{description}</p>
  {/if}
  <div class="sheet-options">
    {#each options as opt (opt.value)}
      <div
        class="sheet-option"
        class:selected={selected === opt.value}
        on:click={() => close(opt.value)}
      >
        <span class="option-label">{opt.label}</span>
        <div class="radio-circle" class:checked={selected === opt.value}>
          {#if selected === opt.value}
            <div class="radio-inner"></div>
          {/if}
        </div>
      </div>
    {/each}
  </div>
  <button class="sheet-cancel-btn" on:click={() => close(null)} type="button">Отмена</button>
</div>

<style>
  .sheet-card {
    background: var(--settings-card-bg, var(--bg-sheet));
    border-top: 1px solid var(--settings-separator);
    border-radius: 20px 20px 0 0;
    padding: 12px 20px calc(20px + var(--safe-bottom, 0px));
    width: 100%;
    max-width: 480px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
    box-sizing: border-box;
  }

  .bottom-sheet-handle {
    width: 40px;
    height: 4px;
    border-radius: 2px;
    background: var(--settings-text-muted);
    opacity: 0.45;
    margin: 0 auto 4px;
    flex-shrink: 0;
  }

  .sheet-title {
    margin: 0;
    font-family: var(--settings-font-title, var(--font-family-title));
    font-size: var(--font-size-toolbar, 18px);
    font-weight: 600;
    color: var(--settings-text-primary);
  }

  .sheet-desc {
    margin: 0;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    color: var(--settings-text-muted);
    line-height: 1.4;
  }

  .sheet-options {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .sheet-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 14px;
    background: var(--bg-hover);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }

  .sheet-option:hover {
    background: var(--bg-active);
  }

  .sheet-option.selected {
    border-color: var(--accent-primary);
    background: var(--accent-subtle);
  }

  .option-label {
    font-size: var(--font-size-compact-dynamic, 15px);
    color: var(--text-primary);
  }

  .radio-circle {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: 2px solid var(--icon-muted);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .radio-circle.checked {
    border-color: var(--accent-primary);
  }

  .radio-inner {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--accent-primary);
  }

  .sheet-cancel-btn {
    height: 44px;
    border: none;
    background: var(--bg-pill);
    color: var(--text-primary);
    cursor: pointer;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    border-radius: 22px;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 0.15s;
  }

  .sheet-cancel-btn:hover {
    background: var(--bg-active);
  }
</style>
