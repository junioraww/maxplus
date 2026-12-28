<script>
  import API, { currentUser } from "$lib/stores/api";
  import { openChat, openProfile } from "$lib/stores/session";
  import { toggleHideStoryOwner, isStoryOwnerHidden, hiddenStoryOwners } from "$lib/stores/stories";
  import { contactsSyncVersion } from "$lib/stores/contacts";
  import { showAlert } from "$lib/utils/alert";

  export let ownerId = 0;
  export let ownerType = 0;
  export let close = () => {};

  $: isHidden = isStoryOwnerHidden(ownerId, ownerType, $hiddenStoryOwners, $contactsSyncVersion);

  function handleMessage() {
    close();
    if (!ownerId) return;
    if (Number(ownerType) === 0 && $currentUser) {
      try {
        const dmChatId = Number(BigInt(ownerId) ^ BigInt($currentUser));
        openChat(dmChatId);
        return;
      } catch (_) {}
    }
    openChat(Number(ownerId));
  }

  function handleProfile() {
    close();
    if (!ownerId) return;
    if (Number(ownerType) === 0) {
      openProfile({ userId: Number(ownerId) });
    } else {
      openProfile({ chatId: Number(ownerId) });
    }
  }

  async function handleHide() {
    close();
    if (!ownerId || Number(ownerType) !== 0) return;
    try {
      const hidden = await toggleHideStoryOwner(ownerId, ownerType, $API);
      showAlert(hidden ? "Истории автора скрыты" : "Истории автора снова видны");
    } catch (_) {
      showAlert("Не удалось обновить настройки историй");
    }
  }
</script>

<div class="peer-story-menu" role="menu">
  {#if Number(ownerType) === 0}
    <button type="button" class="menu-item" role="menuitem" on:click={handleMessage}>
      <span class="menu-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
        </svg>
      </span>
      <span class="menu-label">Написать сообщение</span>
    </button>
  {/if}

  <button type="button" class="menu-item" role="menuitem" on:click={handleProfile}>
    <span class="menu-icon" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="8" r="4"></circle>
        <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"></path>
      </svg>
    </span>
    <span class="menu-label">Перейти в профиль</span>
  </button>

  {#if Number(ownerType) === 0}
    <button type="button" class="menu-item danger" role="menuitem" on:click={handleHide}>
      <span class="menu-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"></path>
          <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"></path>
          <line x1="1" y1="1" x2="23" y2="23"></line>
        </svg>
      </span>
      <span class="menu-label">{isHidden ? "Не скрывать истории" : "Скрыть истории автора"}</span>
    </button>
  {/if}
</div>

<style>
  .peer-story-menu {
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
