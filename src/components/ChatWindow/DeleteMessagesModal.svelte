<script>
  import ConfirmModal from "$components/main/ConfirmModal.svelte";

  export let count = 1;
  export let canDeleteForEveryone = false;
  export let close = () => {};
  export let setBackHandler = null;

  let deleteForEveryone = false;
</script>

<ConfirmModal
  title="Удалить {count > 1 ? `${count} сообщений` : 'сообщение'}?"
  message="Вы уверены?"
  confirmText="Удалить"
  isDangerous={true}
  {setBackHandler}
  on:cancel={() => close(null)}
  on:confirm={() => close({ confirmed: true, deleteForEveryone })}
>
  {#if canDeleteForEveryone}
    <label class="delete-everyone-label">
      <input type="checkbox" bind:checked={deleteForEveryone} />
      <span>Удалить для всех</span>
    </label>
  {/if}
</ConfirmModal>

<style>
  .delete-everyone-label {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    color: var(--text-primary);
    cursor: pointer;
    user-select: none;
  }

  .delete-everyone-label input[type="checkbox"] {
    accent-color: var(--accent-primary);
    width: 16px;
    height: 16px;
    cursor: pointer;
  }
</style>
