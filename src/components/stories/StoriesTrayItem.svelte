<script>
  import { onDestroy } from "svelte";
  import { getContact, getContactDisplayName } from "$lib/stores/contacts";
  import { getChat } from "$lib/stores/messages";
  import { openDropout } from "$lib/services/layerManager";
  import PeerStoryContextMenu from "./PeerStoryContextMenu.svelte";
  import StoryRing from "./StoryRing.svelte";

  export let preview;
  export let onOwnerClick;

  let longPressTimer = null;
  let suppressNextClick = false;
  let lastMenuOpenAt = 0;

  function openPeerMenu(rect) {
    if (!ownerId) return;
    const now = Date.now();
    if (now - lastMenuOpenAt < 600) return;
    lastMenuOpenAt = now;
    openDropout(
      PeerStoryContextMenu,
      { ownerId, ownerType },
      {
        coords: {
          x: Math.max(8, rect?.left ?? 16),
          y: (rect?.bottom ?? 120) + 6
        }
      }
    );
  }

  function handleContextMenu(e) {
    openPeerMenu(e.currentTarget?.getBoundingClientRect?.());
  }

  function handleTouchStart(e) {
    clearTimeout(longPressTimer);
    suppressNextClick = false;
    const el = e.currentTarget;
    longPressTimer = setTimeout(() => {
      suppressNextClick = true;
      openPeerMenu(el?.getBoundingClientRect?.());
    }, 480);
  }

  function handleTouchEnd() {
    clearTimeout(longPressTimer);
    if (suppressNextClick) {
      setTimeout(() => {
        suppressNextClick = false;
      }, 350);
    }
  }

  onDestroy(() => {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  });

  function handleClick() {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    onOwnerClick(preview);
  }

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
  on:click={handleClick}
  on:contextmenu|preventDefault={handleContextMenu}
  on:touchstart|passive={handleTouchStart}
  on:touchend={handleTouchEnd}
  on:touchcancel={handleTouchEnd}
  on:touchmove={handleTouchEnd}
  role="button"
  tabindex="0"
>
  <div class="ring-container">
    <StoryRing
      {preview}
      size={62}
      on:click={handleClick}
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
