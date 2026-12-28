<script>
  import { getContact, getContactDisplayName } from "$lib/stores/contacts";
  import { reactionAnimojiIds, getEmojiForAnimojiId } from "$lib/stores/reactions";
  import Avatar from "$components/main/Avatar.svelte";

  export let item;

  $: contactStore = item?.userId ? getContact(item.userId) : null;
  $: contact = contactStore ? $contactStore : null;
  $: displayName = getContactDisplayName(contact) || contact?.name || `Пользователь ${item?.userId}`;

  function formatReaction(reaction, animojiMap) {
    if (!reaction) return "";
    if (Number(reaction.reactionType ?? 0) === 1) {
      return getEmojiForAnimojiId(reaction.id, animojiMap) || "✨";
    }
    return reaction.id || "❤️";
  }
</script>

<div class="stats-user-row">
  <Avatar size={36} contactId={item.userId} userId={item.userId} />
  <span class="stats-user-name">{displayName}</span>
  {#if item.reaction}
    <span class="stats-reaction-icon">
      {formatReaction(item.reaction, $reactionAnimojiIds)}
    </span>
  {/if}
</div>

<style>
  .stats-user-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 0;
  }

  .stats-user-name {
    color: var(--settings-text-primary);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .stats-reaction-icon {
    font-size: var(--font-size-toolbar, 18px);
  }
</style>
