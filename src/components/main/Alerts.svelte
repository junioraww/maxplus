<script>
  import { alerts, removeAlert } from '$lib/utils/alert';
  import { fly, fade } from 'svelte/transition';
  import { flip } from 'svelte/animate';

  function handleAlertClick(alert) {
    if (alert.onClick) {
      alert.onClick();
    }
    removeAlert(alert.id);
  }

  $: latestSnackbarText = [...$alerts].reverse().find((a) => a.variant === "snackbar")?.data || "";
</script>

<div class="sr-live-region" role="status" aria-live="polite" aria-atomic="true">
  {latestSnackbarText}
</div>

<div class="alerts-container">
  {#each $alerts as alert (alert.id)}
    <!-- svelte-ignore a11y-click-events-have-key-events -->
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div
      class="alert"
      class:is-snackbar={alert.variant === "snackbar"}
      class:clickable={!!alert.onClick}
      in:fly={{ y: 30, duration: 300 }}
      out:fade={{ duration: 200 }}
      animate:flip={{ duration: 300 }}
      on:click={() => handleAlertClick(alert)}
    >
      {#if alert.variant === "snackbar"}
        <div class="snackbar-row">
          {#if alert.icon}
            <span
              class="snackbar-icon"
              style="-webkit-mask-image: url('{alert.icon}'); mask-image: url('{alert.icon}');"
              aria-hidden="true"
            ></span>
          {/if}
          <span class="snackbar-text">{alert.data}</span>
        </div>
      {:else}
        <div class="text">{alert.data}</div>
      {/if}

      {#if alert.calledAt}
        {@const text = String(alert.calledAt)}
        {@const cutIndex = Math.max(0, text.length - 22)}
        {@const startStr = text.slice(0, cutIndex)}
        {@const endStr = text.slice(cutIndex)}

        <div class="caller-info" title={text}>
          <span class="start">{startStr}</span>
          <span class="end">{endStr}</span>
        </div>
      {/if}

      {#if alert.description}
        <div class="description">{alert.description}</div>
      {/if}
    </div>
  {/each}
</div>

<style>
  .sr-live-region {
    position: fixed;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .alerts-container {
    position: fixed;
    bottom: calc(24px + var(--safe-bottom, 0px));
    left: calc(16px + var(--safe-left, 0px));
    right: calc(16px + var(--safe-right, 0px));
    z-index: var(--z-toast, 10);

    display: flex;
    flex-direction: column;
    gap: 12px;
    pointer-events: none;
  }

  @media (min-width: 480px) {
    .alerts-container {
      left: auto;
      width: 340px;
    }
  }

  .alert {
    pointer-events: auto;
    background-color: var(--bg-surface-elevated);
    color: var(--text-primary);
    border: 1px solid var(--border-subtle);
    box-shadow: var(--shadow-elevated);
    padding: 14px 18px;
    border-radius: 14px;

    display: flex;
    flex-direction: column;
    gap: 4px;

    width: 100%;
    box-sizing: border-box;
    overflow: hidden;
  }

  .alert.clickable {
    cursor: pointer;
    transition: transform 0.1s ease, background-color 0.2s ease;
  }

  .alert.clickable:active {
    transform: scale(0.97);
    background-color: var(--bg-surface-secondary);
  }

  .text {
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 600;
    line-height: 1.3;
    word-break: break-word;
    overflow-wrap: anywhere;
  }

  .description {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--text-secondary);
    line-height: 1.4;
    word-break: break-word;
    overflow-wrap: anywhere;
  }

  .caller-info {
    display: flex;
    font-size: var(--font-size-caption-dynamic, 11px);
    color: var(--text-muted);
    font-family: var(--font-family-mono);
    line-height: 1.2;
    margin-bottom: 2px;
    width: 100%;
  }

  .caller-info .start {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 1;
    min-width: 0;
  }

  .caller-info .end {
    white-space: nowrap;
    flex-shrink: 0;
  }

  .alert.is-snackbar {
    background-color: var(--snackbar-bg, rgba(92, 92, 96, 0.96));
    color: var(--snackbar-text, #ffffff);
    border: none;
    border-radius: var(--snackbar-radius, 16px);
    min-height: 56px;
    padding: 12px 16px;
    justify-content: center;
  }

  .snackbar-row {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .snackbar-icon {
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    background-color: currentColor;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
    -webkit-mask-size: contain;
    mask-size: contain;
  }

  .snackbar-text {
    font-size: var(--font-size-body, 16px);
    font-weight: var(--font-weight-normal, 400);
    line-height: 20px;
    word-break: break-word;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
</style>
