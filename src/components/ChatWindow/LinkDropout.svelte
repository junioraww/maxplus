<script>
  import { createEventDispatcher } from "svelte";
  import { openLinkWithPolicy, copyLinkWithFeedback } from "$lib/utils/linkHandler";

  export let url = "";
  export let checkResult = 0;
  export let close = null;

  const dispatch = createEventDispatcher();

  function dismiss(result = false) {
    if (typeof close === "function") {
      close(result);
    } else {
      dispatch("close", result);
    }
  }

  async function handleOpen() {
    dismiss(true);
    if (!url) return;
    await openLinkWithPolicy(url, { checkResult });
  }

  async function handleCopy() {
    dismiss(true);
    if (!url) return;
    await copyLinkWithFeedback(url);
  }
</script>

<div
  class="link-dropout-card"
  role="menu"
  on:click|stopPropagation
  on:contextmenu|preventDefault|stopPropagation
>
  <div class="url-header" title={url}>
    <span class="url-text">{url}</span>
  </div>

  <div class="actions-container">
    <button type="button" class="action-btn" role="menuitem" on:click={handleOpen}>
      <span
        class="btn-icon"
        style="-webkit-mask-image: url('/icons/external-link.svg'); mask-image: url('/icons/external-link.svg');"
        aria-hidden="true"
      ></span>
      <span class="btn-label">Перейти по ссылке</span>
    </button>

    <button type="button" class="action-btn" role="menuitem" on:click={handleCopy}>
      <span
        class="btn-icon"
        style="-webkit-mask-image: url('/icons/copy.svg'); mask-image: url('/icons/copy.svg');"
        aria-hidden="true"
      ></span>
      <span class="btn-label">Скопировать ссылку</span>
    </button>
  </div>
</div>

<style>
  .link-dropout-card {
    min-width: 240px;
    max-width: min(320px, calc(100vw - 24px));
    background: var(--dropout-card-bg);
    border: 1px solid var(--dropout-border);
    border-radius: var(--dropout-radius, 18px);
    box-shadow: var(--dropout-shadow);
    padding: 4px 0 6px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .url-header {
    padding: 12px 16px 8px;
    overflow: hidden;
  }

  .url-text {
    display: block;
    font-size: var(--font-size-body-compact, 15px);
    line-height: 20px;
    font-weight: var(--font-weight-normal, 400);
    color: var(--text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    user-select: text;
  }

  .actions-container {
    display: flex;
    flex-direction: column;
  }

  .action-btn {
    display: flex;
    align-items: center;
    gap: 14px;
    width: 100%;
    padding: 12px 16px;
    border: none;
    background: transparent;
    color: var(--dropout-text);
    font-family: inherit;
    font-size: var(--font-size-body, 16px);
    line-height: 20px;
    font-weight: var(--font-weight-normal, 400);
    cursor: pointer;
    text-align: left;
    transition: background-color 0.12s ease;
    -webkit-tap-highlight-color: transparent;
  }

  .action-btn:hover {
    background: var(--dropout-item-hover);
  }

  .action-btn:active {
    background: var(--dropout-item-active);
  }

  .btn-icon {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    background-color: var(--dropout-icon);
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
    -webkit-mask-size: contain;
    mask-size: contain;
  }

  .btn-label {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
