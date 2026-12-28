<script>
  import { createEventDispatcher, getContext, onMount } from "svelte";
  import { fly, fade } from "svelte/transition";
  import API from "$lib/stores/api";
  import { isInvokeError } from "$lib/utils/invoke";

  import { complaintReasons, complaintReasonsByType, preloadComplaintReasons } from "$lib/stores/complaints";

  export let messageId;
  export let chatId;
  export let typeId = 2;
  export let subtitle = "Выберите причину жалобы на сообщение";
  export let close = null;
  export let setBackHandler = null;
  export let onSuccess = null;
  export let onError = null;

  const dispatch = createEventDispatcher();
  const inPortal = Boolean(setBackHandler || getContext("appPortalHost"));

  $: if (setBackHandler) {
    setBackHandler(() => {
      handleClose();
      return false;
    });
  }

  function handleClose() {
    dispatch("close");
    if (typeof close === "function") close();
  }

  let submitting = false;

  $: reasons = $complaintReasonsByType?.[String(typeId)] || $complaintReasons;

  onMount(() => {
    preloadComplaintReasons().catch(() => {});
  });

  async function submitComplaint(reason) {
    if (submitting) return;
    submitting = true;
    try {
      const res = await $API.sendComplaint(reason.id, typeId, [String(messageId)], chatId);
      if (isInvokeError(res)) {
        throw res;
      }
      if (typeof onSuccess === "function") onSuccess({ reason });
      dispatch("success", { reason });
      if (typeof close === "function") close({ reason });
    } catch (err) {
      console.error("Complaint submission error:", err);
      if (typeof onError === "function") onError({ err });
      dispatch("error", { err });
    } finally {
      submitting = false;
    }
  }

  function handleKeyDown(e) {
    if (e.key === "Escape") {
      handleClose();
    }
  }
</script>

<svelte:window on:keydown={handleKeyDown} />

<div class="modal-backdrop" class:is-portal-child={inPortal} on:click={handleClose} transition:fade={{ duration: inPortal ? 0 : 150 }}>
  <div
    class="modal-sheet"
    on:click|stopPropagation
    transition:fly={{ y: 80, duration: inPortal ? 0 : 200 }}
  >
    <div class="sheet-header">
      <div class="header-icon">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
          <path d="M14.4 6L14 4H5v17h2v-7h5.6l.4 2h7V6h-5.6z" />
        </svg>
      </div>
      <div class="header-text">
        <h3 class="sheet-title">Пожаловаться</h3>
        <p class="sheet-subtitle">{subtitle}</p>
      </div>
      <button type="button" class="btn-close" on:click={handleClose}>✕</button>
    </div>

    <div class="reasons-list">
      {#each reasons as reason (reason.id)}
        <button
          type="button"
          class="reason-row"
          disabled={submitting}
          on:click={() => submitComplaint(reason)}
        >
          <span class="reason-title">{reason.title}</span>
          <svg viewBox="0 0 24 24" class="arrow-icon">
            <path d="M8.59 16.59L13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41z" fill="currentColor"/>
          </svg>
        </button>
      {/each}
    </div>
  </div>
</div>

<style>
  .modal-backdrop {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: var(--z-modal, 7);
    background: rgba(0, 0, 0, 0.72);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: calc(16px + var(--safe-top, 0px)) calc(16px + var(--safe-right, 0px)) calc(16px + var(--safe-bottom, 0px)) calc(16px + var(--safe-left, 0px));
    box-sizing: border-box;
  }

  .modal-backdrop.is-portal-child {
    position: relative;
    inset: auto;
    background: transparent;
    z-index: auto;
    padding: 0;
  }

  .modal-sheet {
    background: var(--bg-surface, #1c1d29);
    color: var(--text-primary, #ffffff);
    border-radius: 18px;
    width: 100%;
    max-width: 400px;
    max-height: calc(85dvh - var(--safe-top, 0px) - var(--safe-bottom, 0px));
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .sheet-header {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 16px 20px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }

  .header-icon {
    width: 38px;
    height: 38px;
    border-radius: 50%;
    background: rgba(239, 68, 68, 0.14);
    color: #f87171;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .header-text {
    flex: 1;
    min-width: 0;
  }

  .sheet-title {
    margin: 0;
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 600;
    color: var(--text-primary);
  }

  .sheet-subtitle {
    margin: 2px 0 0 0;
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-muted);
  }

  .btn-close {
    background: var(--bg-hover);
    border: none;
    color: var(--text-secondary);
    width: 28px;
    height: 28px;
    border-radius: 50%;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: var(--font-size-subtitle-dynamic, 13px);
  }

  .btn-close:hover {
    background: var(--bg-active);
    color: var(--text-primary);
  }

  .reasons-list {
    display: flex;
    flex-direction: column;
    padding: 8px 12px 14px 12px;
    max-height: 360px;
    overflow-y: auto;
  }

  .reason-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 12px 14px;
    background: transparent;
    border: none;
    border-radius: 10px;
    color: var(--text-primary);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    cursor: pointer;
    transition: background 0.15s ease;
    text-align: left;
  }

  .reason-row:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
  }

  .reason-row:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .arrow-icon {
    width: 18px;
    height: 18px;
    color: rgba(255, 255, 255, 0.4);
  }

</style>
