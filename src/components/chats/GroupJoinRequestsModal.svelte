<script>
  import { fade } from "svelte/transition";
  import { onMount } from "svelte";
  import API from "$lib/stores/api";
  import Avatar from "$components/main/Avatar.svelte";

  export let chat = null;
  export let chatId = null;
  export let close = () => {};
  export let setBackHandler = null;
  export let onUpdated = null;

  $: if (setBackHandler) {
    setBackHandler(() => {
      close();
      return false;
    });
  }

  let requests = [];
  let isLoading = true;
  let processingIds = new Set();
  let statusMessage = "";

  $: targetChatId = chat?.id || chatId;

  onMount(() => {
    loadRequests();
  });

  async function loadRequests() {
    if (!targetChatId) { isLoading = false; return; }
    isLoading = true;
    try {
      const res = await $API.fetchJoinRequests(targetChatId);
      requests = Array.isArray(res) ? res : (res?.members || []);
    } catch (e) {
      requests = [];
    } finally {
      isLoading = false;
    }
  }

  async function handleAccept(userId) {
    if (processingIds.has(userId) || !targetChatId) return;
    processingIds.add(userId);
    processingIds = new Set(processingIds);
    try {
      await $API.confirmJoinRequests(targetChatId, [userId]);
      requests = requests.filter(r => (r.contact?.id || r.id) !== userId);
      if (typeof onUpdated === "function") onUpdated({ detail: { userId, accepted: true } });
    } catch (e) {
      statusMessage = "Ошибка при подтверждении";
    } finally {
      processingIds.delete(userId);
      processingIds = new Set(processingIds);
    }
  }

  async function handleDecline(userId) {
    if (processingIds.has(userId) || !targetChatId) return;
    processingIds.add(userId);
    processingIds = new Set(processingIds);
    try {
      await $API.declineJoinRequests(targetChatId, [userId]);
      requests = requests.filter(r => (r.contact?.id || r.id) !== userId);
      if (typeof onUpdated === "function") onUpdated({ detail: { userId, accepted: false } });
    } catch (e) {
      statusMessage = "Ошибка при отклонении";
    } finally {
      processingIds.delete(userId);
      processingIds = new Set(processingIds);
    }
  }

  async function acceptAll() {
    const allIds = requests.map(r => r.contact?.id || r.id).filter(Boolean);
    if (!allIds.length || !targetChatId) return;
    isLoading = true;
    try {
      await $API.confirmJoinRequests(targetChatId, allIds);
      requests = [];
      if (typeof onUpdated === "function") onUpdated({ detail: { all: true, accepted: true } });
    } catch (e) {
      statusMessage = "Ошибка при принятии всех";
    } finally {
      isLoading = false;
    }
  }
</script>

<!-- svelte-ignore a11y-click-events-have-key-events -->
<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="modal-card" on:click|stopPropagation>
    <div class="modal-head">
      <div class="title-wrap">
        <h3>Заявки на вступление</h3>
        <span class="sub-label">{requests.length} ожидает подтверждения</span>
      </div>
      <button type="button" class="btn-close" on:click={() => close()} aria-label="Закрыть">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      </button>
    </div>

    {#if requests.length > 1}
      <div class="bulk-bar">
        <button type="button" class="btn-bulk" on:click={acceptAll} disabled={isLoading}>
          Принять всех
        </button>
      </div>
    {/if}

    <div class="requests-scroll">
      {#if isLoading}
        <div class="state-msg">Загрузка заявок...</div>
      {:else if requests.length === 0}
        <div class="state-msg">Нет активных заявок</div>
      {:else}
        {#each requests as req ((req.contact?.id || req.id))}
          {@const uid = req.contact?.id || req.id}
          {@const name = req.contact?.displayName || req.contact?.names?.[0]?.name || "Пользователь"}
          <div class="request-row">
            <Avatar
              contactId={uid}
              size={40}
              src={req.contact?.baseUrl || req.contact?.baseRawUrl}
              title={name}
            />
            <div class="user-meta">
              <span class="user-title">{name}</span>
              <span class="user-sub">ID: {uid}</span>
            </div>
            <div class="action-buttons">
              <button
                type="button"
                class="btn-icon accept"
                title="Принять"
                disabled={processingIds.has(uid)}
                on:click={() => handleAccept(uid)}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
              </button>
              <button
                type="button"
                class="btn-icon decline"
                title="Отклонить"
                disabled={processingIds.has(uid)}
                on:click={() => handleDecline(uid)}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </button>
            </div>
          </div>
        {/each}
      {/if}
    </div>

    {#if statusMessage}
      <div class="status-banner" transition:fade={{ duration: 150 }}>
        {statusMessage}
      </div>
    {/if}

    <div class="modal-foot">
      <button type="button" class="btn btn-secondary" on:click={() => close()}>Закрыть</button>
    </div>
</div>

<style>

  .modal-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 18px;
    width: 100%;
    max-width: 440px;
    display: flex;
    flex-direction: column;
    max-height: 80vh;
    overflow: hidden;
    color: var(--text-primary);
  }

  .modal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--border-subtle);
  }

  .title-wrap h3 {
    margin: 0;
    font-size: var(--font-size-headline, 17px);
    font-weight: 600;
    color: var(--text-primary);
  }

  .sub-label {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-muted);
  }

  .btn-close {
    background: none;
    border: none;
    color: var(--icon-muted);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    transition: 0.15s;
  }

  .btn-close:hover {
    color: var(--text-primary);
    background: var(--bg-hover);
  }

  .bulk-bar {
    padding: 8px 16px;
    background: var(--bg-surface-secondary);
    display: flex;
    justify-content: flex-end;
    border-bottom: 1px solid var(--border-subtle);
  }

  .btn-bulk {
    background: var(--accent-subtle);
    color: var(--accent-primary);
    border: none;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    padding: 6px 12px;
    border-radius: 7px;
    cursor: pointer;
    transition: 0.15s;
  }

  .btn-bulk:hover:not(:disabled) {
    background: var(--accent-subtle-hover);
  }

  .requests-scroll {
    overflow-y: auto;
    padding: 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: 120px;
  }

  .state-msg {
    padding: 36px 16px;
    text-align: center;
    color: var(--text-muted);
    font-size: var(--font-size-subtitle-dynamic, 14px);
  }

  .request-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
    background: var(--bg-surface-secondary);
    border: 1px solid var(--border-card);
    border-radius: 12px;
  }

  .user-meta {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .user-title {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .user-sub {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-muted);
  }

  .action-buttons {
    display: flex;
    gap: 6px;
  }

  .btn-icon {
    width: 34px;
    height: 34px;
    border-radius: 9px;
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: 0.15s;
  }

  .btn-icon.accept {
    background: var(--status-success-subtle);
    color: var(--status-success);
  }

  .btn-icon.accept:hover:not(:disabled) {
    opacity: 0.85;
  }

  .btn-icon.decline {
    background: var(--status-danger-subtle);
    color: var(--status-danger);
  }

  .btn-icon.decline:hover:not(:disabled) {
    opacity: 0.85;
  }

  .btn-icon:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .status-banner {
    margin: 4px 16px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--status-danger);
    text-align: center;
  }

  .modal-foot {
    display: flex;
    justify-content: flex-end;
    padding: 12px 16px;
    background: var(--bg-surface-secondary);
    border-top: 1px solid var(--border-subtle);
  }

  .btn {
    padding: 8px 16px;
    border-radius: 8px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    border: none;
    cursor: pointer;
    transition: 0.15s;
  }

  .btn-secondary {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .btn-secondary:hover {
    background: var(--bg-active);
  }
</style>
