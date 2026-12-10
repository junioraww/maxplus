<script>
  import { get } from "svelte/store";
  import API, { currentRealChats, currentUser } from "$lib/stores/api";
  import { blockedContacts, toggleBlockContact } from "$lib/stores/privacySettings";
  import { getDialogPeerId as resolvePeerId, isChatBot, isServiceAccount } from "$lib/utils/chatMeta";
  import { getChat } from "$lib/stores/messages";
  import { getContact, getContactDirect, getContactDisplayName } from "$lib/stores/contacts";
  import Avatar from "$components/main/Avatar.svelte";

  export let close = () => {};
  export let setBackHandler = null;

  let mode = "list";
  let unblockingIds = new Set();
  let addSearchQuery = "";
  let addingBlockId = null;
  let candidateChats = [];

  $: if (setBackHandler) {
    setBackHandler(() => {
      if (mode === "add") {
        mode = "list";
        addSearchQuery = "";
        return false;
      }
      close();
      return false;
    });
  }

  function resolveContactName(c) {
    if (!c) return "Собеседник";
    const displayName = getContactDisplayName(c);
    if (displayName) return displayName;
    if (c.phone) return c.phone;
    return "Собеседник";
  }

  async function handleUnblock(contactId) {
    if (unblockingIds.has(contactId)) return;
    unblockingIds.add(contactId);
    unblockingIds = new Set(unblockingIds);
    try {
      const match = $blockedContacts.find(c => String(c.id || c.contactId) === String(contactId));
      if (match?.isBot) {
        if ($API?.suspendBot) {
          await $API.suspendBot(contactId, false);
        }
        blockedContacts.update(list => list.filter(c => String(c.id || c.contactId) !== String(contactId)));
      } else {
        await toggleBlockContact(contactId, false);
      }
    } catch (_) {
    } finally {
      unblockingIds.delete(contactId);
      unblockingIds = new Set(unblockingIds);
    }
  }

  async function loadCandidates(chatList, blockedList, myId) {
    const dialogs = (chatList || [])
      .map(id => getChat(id).getInfo())
      .filter(c => c && c.type === "DIALOG");

    const results = [];
    const missingContactIds = [];

    for (const chat of dialogs) {
      const peerId = resolvePeerId(chat, myId);
      if (!peerId || Number(peerId) === Number(myId)) continue;

      const isBlocked = blockedList.some(
        b => String(b.id || b.contactId) === String(peerId)
      );
      if (isBlocked) continue;

      const cached = get(getContact(peerId));
      if (!cached) {
        missingContactIds.push(peerId);
      }

      const isBot = isChatBot(chat, cached);
      if (isServiceAccount(chat, cached)) continue;

      const title = chat.title || resolveContactName(cached);
      results.push({ chatId: chat.id, peerId, isBot, title });
    }

    candidateChats = results;

    if (missingContactIds.length > 0) {
      Promise.all(missingContactIds.map(id => getContactDirect(id).catch(() => null))).then(contacts => {
        let changed = false;
        const updated = candidateChats.map(item => {
          const match = contacts.find(c => c && String(c.id) === String(item.peerId));
          if (match) {
            const isBot = isChatBot(null, match) || item.isBot;
            const newTitle = resolveContactName(match);
            if (newTitle !== item.title || isBot !== item.isBot) {
              changed = true;
              return { ...item, title: newTitle, isBot };
            }
          }
          return item;
        });
        if (changed) {
          candidateChats = updated;
        }
      });
    }
  }

  $: loadCandidates($currentRealChats, $blockedContacts, $currentUser);

  $: filteredAvailableChats = candidateChats.filter(item => {
    if (!addSearchQuery) return true;
    const q = addSearchQuery.toLowerCase();
    return (item.title || "").toLowerCase().includes(q);
  });

  async function handleBlockOrSuspend(item) {
    if (!item?.peerId || addingBlockId) return;
    addingBlockId = item.peerId;
    try {
      if (item.isBot) {
        if ($API?.suspendBot) {
          await $API.suspendBot(item.peerId, true);
        }
        blockedContacts.update(list => [
          { id: item.peerId, contactId: item.peerId, firstName: item.title, isBot: true },
          ...list.filter(c => String(c.id || c.contactId) !== String(item.peerId)),
        ]);
      } else {
        await toggleBlockContact(item.peerId, true);
      }
      mode = "list";
      addSearchQuery = "";
    } catch (_) {
    } finally {
      addingBlockId = null;
    }
  }
</script>

<!-- svelte-ignore a11y-click-events-have-key-events -->
<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="blacklist-card" on:click|stopPropagation role="dialog">
  <div class="bottom-sheet-handle"></div>
  {#if mode === "list"}
    <div class="blacklist-header">
      <div class="blacklist-header-left">
        <h3 class="modal-title">Чёрный список</h3>
        <span class="blacklist-count">({$blockedContacts.length})</span>
      </div>
      <div class="blacklist-header-actions">
        <button
          class="add-contact-icon-btn"
          title="Добавить в ЧС"
          on:click={() => (mode = "add")}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>
        </button>
        <button class="close-icon-btn" on:click={() => close()}>✕</button>
      </div>
    </div>
    <div class="blacklist-scroll">
      {#if $blockedContacts.length === 0}
        <div class="empty-blacklist">
          <span>В чёрном списке пока никого нет</span>
        </div>
      {:else}
        {#each $blockedContacts as contact (contact.id || contact.contactId)}
          <div class="blacklist-item">
            <Avatar size={42} contactId={contact.id || contact.contactId} />
            <div class="blacklist-info">
              <span class="blacklist-name">{resolveContactName(contact)}</span>
              {#if contact.phone}
                <span class="blacklist-sub">{contact.phone}</span>
              {/if}
            </div>
            <button
              class="unblock-btn"
              disabled={unblockingIds.has(contact.id || contact.contactId)}
              on:click={() => handleUnblock(contact.id || contact.contactId)}
            >
              {unblockingIds.has(contact.id || contact.contactId) ? "..." : "Разблокировать"}
            </button>
          </div>
        {/each}
      {/if}
    </div>
  {:else}
    <div class="blacklist-header">
      <div class="blacklist-header-left">
        <button
          class="back-icon-btn"
          title="Назад"
          on:click={() => {
            mode = "list";
            addSearchQuery = "";
          }}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="19" y1="12" x2="5" y2="12"></line>
            <polyline points="12 19 5 12 12 5"></polyline>
          </svg>
        </button>
        <h3 class="modal-title">Добавить в ЧС</h3>
      </div>
      <button class="close-icon-btn" on:click={() => close()}>✕</button>
    </div>
    <div class="search-input-wrapper">
      <input
        type="text"
        class="custom-search-input"
        bind:value={addSearchQuery}
        placeholder="Поиск по диалогам и ботам..."
      />
    </div>
    <div class="blacklist-scroll">
      {#if filteredAvailableChats.length === 0}
        <div class="empty-blacklist">
          <span>Нет доступных собеседников или ботов</span>
        </div>
      {:else}
        {#each filteredAvailableChats as item (item.chatId)}
          <div class="blacklist-item select-block-item" on:click={() => handleBlockOrSuspend(item)}>
            <Avatar size={42} contactId={item.peerId} />
            <div class="blacklist-info">
              <div class="blacklist-title-row">
                <span class="blacklist-name">{item.title}</span>
                {#if item.isBot}
                  <span class="bot-badge">БОТ</span>
                {/if}
              </div>
            </div>
            <button
              class="block-icon-btn"
              title={item.isBot ? "Остановить бота" : "Заблокировать"}
              disabled={addingBlockId === item.peerId}
            >
              <img src="icons/block.svg" alt="Заблокировать" />
            </button>
          </div>
        {/each}
      {/if}
    </div>
  {/if}
</div>

<style>
  .blacklist-card {
    background: var(--settings-card-bg, var(--bg-sheet));
    border-top: 1px solid var(--settings-separator);
    border-radius: 20px 20px 0 0;
    padding: 12px 20px calc(20px + var(--safe-bottom, 0px));
    width: 100%;
    max-width: 480px;
    height: 75vh;
    max-height: calc(100vh - var(--safe-top, 0px) - 20px);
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

  .modal-title {
    margin: 0;
    font-family: var(--settings-font-title, var(--font-family-title));
    font-size: var(--font-size-toolbar, 18px);
    font-weight: 600;
    color: var(--settings-text-primary);
  }

  .blacklist-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .blacklist-header-left {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .blacklist-count {
    color: var(--settings-text-muted);
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 500;
  }

  .blacklist-header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .add-contact-icon-btn,
  .back-icon-btn {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: transparent;
    color: var(--icon-primary);
    border: none;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: opacity 0.15s, transform 0.12s;
  }

  .back-icon-btn {
    margin-right: 2px;
  }

  .add-contact-icon-btn:hover,
  .back-icon-btn:hover {
    opacity: 0.8;
    transform: scale(1.08);
  }

  .blacklist-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .bot-badge {
    font-size: var(--font-size-meta-dynamic, 10px);
    font-weight: 600;
    color: var(--accent-primary);
    background: var(--accent-subtle);
    border: 1px solid var(--accent-subtle-hover);
    padding: 1px 5px;
    border-radius: 4px;
    letter-spacing: 0.04em;
    flex-shrink: 0;
    line-height: 1.4;
  }

  .close-icon-btn {
    background: transparent;
    border: none;
    color: var(--icon-muted);
    font-size: var(--font-size-title-2, 20px);
    cursor: pointer;
    padding: 4px 8px;
  }

  .close-icon-btn:hover {
    color: var(--icon-primary);
  }

  .search-input-wrapper {
    width: 100%;
    display: flex;
  }

  .custom-search-input {
    width: 100%;
    height: 36px;
    background-color: var(--settings-input-bg);
    border: 1px solid var(--settings-input-border);
    border-radius: 8px;
    padding: 0 12px;
    color: var(--settings-text-primary);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    outline: none;
    box-sizing: border-box;
    transition: border-color 0.15s;
  }

  .custom-search-input:focus {
    border-color: var(--accent-primary);
  }

  .blacklist-scroll {
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex: 1;
    min-height: 0;
  }

  .empty-blacklist {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    min-height: 200px;
    color: var(--text-muted);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    text-align: center;
  }

  .blacklist-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 10px;
    background: var(--bg-hover);
    border-radius: 8px;
  }

  .select-block-item {
    cursor: pointer;
    transition: background 0.15s;
  }

  .select-block-item:hover {
    background: var(--bg-active);
  }

  .blacklist-info {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .blacklist-name {
    font-size: var(--font-size-compact-dynamic, 15px);
    color: var(--text-primary);
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .blacklist-sub {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-muted);
  }

  .unblock-btn {
    background: var(--status-danger-subtle);
    color: var(--status-danger);
    border: 1px solid var(--status-danger-subtle);
    padding: 6px 12px;
    border-radius: 6px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    cursor: pointer;
    transition: background 0.15s;
  }

  .unblock-btn:hover:not(:disabled) {
    background: var(--status-danger-subtle);
    opacity: 0.85;
  }

  .block-icon-btn {
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--status-danger-subtle);
    border: 1px solid var(--status-danger);
    border-radius: 8px;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.15s, transform 0.1s;
  }

  .block-icon-btn img {
    width: 18px;
    height: 18px;
    display: block;
    filter: invert(41%) sepia(87%) saturate(2330%) hue-rotate(334deg) brightness(101%) contrast(101%);
  }

  .block-icon-btn:hover:not(:disabled) {
    opacity: 0.85;
    transform: scale(1.05);
  }
</style>
