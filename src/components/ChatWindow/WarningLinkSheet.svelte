<script>
  import { createEventDispatcher } from "svelte";

  export let url = "";
  export let blocked = false;
  export let close = null;
  export let onConfirm = null;

  const dispatch = createEventDispatcher();

  function formatDisplayUrl(rawUrl) {
    const str = String(rawUrl || "").trim();
    if (str.length <= 50) return str;
    return `${str.slice(0, 50)}…`;
  }

  $: displayUrl = formatDisplayUrl(url);
  $: titleText = blocked
    ? "Сработала защита MAX"
    : "Ссылка ведёт на сторонний сайт";
  $: descriptionText = blocked
    ? "Сайт может навредить вашему устройству"
    : "Убедитесь, что сайт вам знаком.\nБудьте внимательны, когда делитесь личной информацией";

  function handleDismiss() {
    if (typeof close === "function") {
      close(false);
    } else {
      dispatch("close", false);
    }
  }

  function handleAccept() {
    if (typeof close === "function") {
      close(true);
    } else {
      dispatch("close", true);
    }
    if (typeof onConfirm === "function") {
      onConfirm(url);
    }
  }
</script>

<div class="warning-link-sheet" role="dialog" aria-modal="true" aria-labelledby="warning-link-title">
  <div class="sheet-drag-handle" aria-hidden="true"></div>

  <h2 id="warning-link-title" class="warning-link-title">{titleText}</h2>

  <p class="warning-link-subtitle">
    {descriptionText}{#if displayUrl}<span class="warning-link-url">{displayUrl}</span>{/if}
  </p>

  <div class="warning-link-actions">
    <button
      type="button"
      class="warning-btn warning-btn-primary"
      on:click={handleDismiss}
    >
      {blocked ? "Понятно" : "Не переходить"}
    </button>

    {#if !blocked}
      <button
        type="button"
        class="warning-btn warning-btn-secondary"
        on:click={handleAccept}
      >
        Всё равно перейти
      </button>
    {/if}
  </div>
</div>

<style>
  .warning-link-sheet {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    padding: 10px 12px calc(15px + var(--safe-bottom, 0px));
    background: var(--bg-sheet);
    color: var(--text-primary);
    border-radius: var(--sheet-border-radius, 20px) var(--sheet-border-radius, 20px) 0 0;
    box-sizing: border-box;
    width: 100%;
  }

  .sheet-drag-handle {
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--text-subtle);
    margin: 0 auto;
    flex-shrink: 0;
  }

  .warning-link-title {
    margin: 16px 0 0;
    padding: 0 8px;
    font-size: var(--font-size-title-2, 20px);
    line-height: 24px;
    font-weight: var(--font-weight-title, 600);
    color: var(--text-primary);
    text-align: center;
  }

  .warning-link-subtitle {
    margin: 12px 0 0;
    padding: 0 12px;
    font-size: var(--font-size-subtitle, 13px);
    line-height: 16px;
    letter-spacing: 0.015em;
    font-weight: var(--font-weight-normal, 400);
    color: var(--text-secondary);
    text-align: center;
    white-space: pre-line;
    word-break: break-word;
    overflow-wrap: anywhere;
  }

  .warning-link-url {
    display: block;
    margin-top: 14px;
    color: var(--text-secondary);
    word-break: break-all;
  }

  .warning-link-actions {
    margin-top: 24px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .warning-btn {
    width: 100%;
    height: var(--btn-h-large, 60px);
    padding: 0 20px;
    border: none;
    border-radius: 16px;
    font-family: inherit;
    font-size: var(--font-size-headline, 17px);
    line-height: 20px;
    font-weight: var(--font-weight-medium, 500);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background-color 0.15s ease, transform 0.1s ease, opacity 0.15s ease;
    -webkit-tap-highlight-color: transparent;
  }

  .warning-btn:active {
    transform: scale(0.985);
  }

  .warning-btn-primary {
    background: var(--accent-primary);
    color: var(--accent-contrast);
  }

  .warning-btn-primary:hover {
    background: var(--accent-primary-hover);
  }

  .warning-btn-primary:active {
    opacity: 0.92;
  }

  .warning-btn-secondary {
    background: var(--bg-surface-2);
    color: var(--text-primary);
  }

  .warning-btn-secondary:hover {
    background: var(--bg-hover);
  }

  .warning-btn-secondary:active {
    background: var(--bg-active);
  }
</style>
