<script>
  import { forwardDraft, clearForwardDraft } from "$lib/stores/forwardDraft";
  import { getContact } from "$lib/stores/contacts";
  import { currentUser, currentUserDetails } from "$lib/stores/api";
  import { getChat } from "$lib/stores/messages";

  $: draft = $forwardDraft;
  $: msgs = draft?.messages || [];
  $: firstMsg = msgs[0];
  $: isMe = Number(firstMsg?.sender) === Number($currentUser);
  $: cachedContact = firstMsg?.sender ? getContact(firstMsg.sender) : null;
  $: contact = $cachedContact;
  $: sourceChatStore = draft?.sourceChatId != null ? getChat(draft.sourceChatId).chatInfo : null;
  $: sourceChat = sourceChatStore ? $sourceChatStore : null;

  $: authorName = (() => {
    if (firstMsg?.link?.chatName) return firstMsg.link.chatName;
    if (sourceChat?.type === "CHANNEL" || (!firstMsg?.sender && sourceChat?.title)) {
      return sourceChat.title;
    }
    if (isMe) {
      if ($currentUserDetails?.names?.[0]?.firstName) {
        return `${$currentUserDetails.names[0].firstName} ${$currentUserDetails.names[0].lastName || ""}`.trim();
      }
      return $currentUserDetails?.name || "Вы";
    }
    if (contact?.names?.[0]?.firstName) {
      return `${contact.names[0].firstName} ${contact.names[0].lastName || ""}`.trim();
    }
    if (contact?.name) return contact.name;
    if (sourceChat?.title) return sourceChat.title;
    if (firstMsg?.sender) return String(firstMsg.sender);
    return "";
  })();
</script>

{#if msgs.length > 0}
  <div class="forward-preview">
    <div class="forward-line"></div>
    <div class="forward-icon">
      <svg viewBox="0 0 24 24" width="18" height="18" stroke="#a78bfa" stroke-width="2" fill="none">
        <polyline points="15 14 20 9 15 4"></polyline>
        <path d="M4 20v-7a4 4 0 0 1 4-4h12"></path>
      </svg>
    </div>
    <div class="forward-content">
      <div class="forward-header">
        {#if msgs.length === 1}
          Переслать от <b>{authorName || "сообщения"}</b>
        {:else}
          Переслать <b>{msgs.length}</b> сообщ.
        {/if}
      </div>
      <div class="forward-text">
        {firstMsg?.text || (firstMsg?.attaches?.length ? "Вложение" : "")}
      </div>
    </div>
    <button type="button" class="forward-close" on:click={clearForwardDraft} aria-label="Отменить">
      ✕
    </button>
  </div>
{/if}

<style>
  .forward-preview {
    display: flex;
    align-items: center;
    gap: 10px;
    background: #17191d;
    border-radius: 10px;
    padding: 8px 10px;
    margin: 0 8px 6px 8px;
    position: relative;
    box-sizing: border-box;
  }

  .forward-line {
    width: 3px;
    height: 100%;
    min-height: 28px;
    background: #a78bfa;
    border-radius: 2px;
    flex-shrink: 0;
  }

  .forward-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .forward-content {
    flex-grow: 1;
    overflow: hidden;
    padding: 2px 0;
    min-width: 0;
  }

  .forward-header {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: #a78bfa;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .forward-text {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: rgba(255, 255, 255, 0.7);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .forward-close {
    background: none;
    border: none;
    color: #888;
    cursor: pointer;
    font-size: var(--font-size-body-dynamic, 16px);
    padding: 4px 8px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .forward-close:hover {
    color: #fff;
    background: rgba(255, 255, 255, 0.1);
  }
</style>
