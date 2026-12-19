<script>
  import { getContact, getContactDisplayName } from "$lib/stores/contacts";
  import { getChat } from "$lib/stores/messages";
  import StoryRing from "./StoryRing.svelte";

  export let preview;
  export let onOwnerClick;

  $: ownerId = preview?.owner?.ownerId;
  $: ownerType = Number(preview?.owner?.type ?? 0);
  $: contactStore = ownerId && ownerType === 0 ? getContact(ownerId) : null;
  $: contact = contactStore ? $contactStore : null;
  $: chatStore = ownerId && ownerType !== 0 ? getChat(ownerId)?.chatInfo : null;
  $: chatInfo = chatStore ? $chatStore : null;
  $: displayName = ownerType !== 0
    ? (chatInfo?.title || (ownerId ? `ID ${ownerId}` : ""))
    : (getContactDisplayName(contact) || contact?.name || (ownerId ? `ID ${ownerId}` : ""));
</script>

<div
  class="story-item-col"
  on:click={() => onOwnerClick(preview)}
  role="button"
  tabindex="0"
>
  <div class="ring-container">
    <StoryRing
      {preview}
      size={62}
      on:click={() => onOwnerClick(preview)}
    />
  </div>
  <span class="owner-name-label">
    {displayName}
  </span>
</div>

<style>
  .story-item-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 62px;
    height: 88px;
    cursor: pointer;
    flex-shrink: 0;
    box-sizing: border-box;
    justify-content: flex-start;
    padding-bottom: 6px;
  }

  .ring-container {
    position: relative;
    width: 62px;
    height: 62px;
    flex-shrink: 0;
  }

  .owner-name-label {
    margin-top: auto;
    font-size: var(--font-size-caption-dynamic, 12px);
    line-height: 16px;
    font-weight: 400;
    letter-spacing: 0.025em;
    color: var(--text-primary);
    max-width: 62px;
    text-align: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
