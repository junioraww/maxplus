<script>
  import { saveCamouflageSettings } from "$lib/camouflage/store";
  import { keyboardOpen, keyboardHeight } from "$lib/stores/keyboard";
  import { showAlert } from "$lib/utils/alert";

  export let close = () => {};
  export let setBackHandler = null;

  let newPin = "";
  let pinError = "";

  $: if (setBackHandler) {
    setBackHandler(() => {
      close();
      return false;
    });
  }

  async function savePin() {
    if (!/^\d{4}$/.test(newPin)) {
      pinError = "PIN должен содержать ровно 4 цифры";
      return;
    }
    await saveCamouflageSettings({ pin: newPin, enabled: true });
    close(newPin);
    showAlert("PIN сохранен: " + newPin);
  }
</script>

<!-- svelte-ignore a11y-click-events-have-key-events -->
<!-- svelte-ignore a11y-no-static-element-interactions -->
<div
  class="pin-sheet"
  class:has-keyboard={$keyboardOpen}
  style={$keyboardOpen && $keyboardHeight > 0 ? `margin-bottom: ${$keyboardHeight}px;` : ""}
  on:click|stopPropagation
  role="dialog"
>
  <div class="bottom-sheet-handle"></div>
  <h2>Секретный PIN-код</h2>
  <p>Введите 4 цифры для разблокировки приложения из режима маскировки:</p>
  <input
    type="password"
    maxlength="4"
    inputmode="numeric"
    pattern="[0-9]*"
    bind:value={newPin}
    placeholder="••••"
    autofocus
    on:keydown={(e) => {
      if (e.key === "Enter" && newPin.length === 4) savePin();
    }}
    on:input={() => {
      if (newPin.length === 4) pinError = "";
    }}
  />
  {#if pinError}
    <div class="modal-error">{pinError}</div>
  {/if}
  <div class="modal-actions">
    <button type="button" class="modal-cancel-btn" on:click={() => close()}>
      Отмена
    </button>
    <button type="button" class="modal-save-btn" on:click={savePin}>
      Сохранить
    </button>
  </div>
</div>

<style>
  .pin-sheet {
    background: var(--bg-sheet);
    border-top: 1px solid var(--border-subtle);
    border-radius: 20px 20px 0 0;
    padding: 14px 20px calc(16px + max(var(--safe-bottom, 0px) - var(--keyboard-inset, 0px), 0px));
    width: 100%;
    max-width: 480px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    box-sizing: border-box;
    color: var(--text-primary);
    transition: margin-bottom 0.18s cubic-bezier(0.1, 0.9, 0.2, 1);
  }

  .pin-sheet.has-keyboard {
    padding-bottom: 16px;
  }

  .bottom-sheet-handle {
    width: 40px;
    height: 4px;
    border-radius: 2px;
    background: var(--text-subtle);
    margin: 0 auto 6px;
    flex-shrink: 0;
  }

  .pin-sheet h2 {
    margin: 0;
    font-size: var(--font-size-toolbar, 18px);
    text-align: center;
    color: var(--text-primary);
  }

  .pin-sheet p {
    margin: 0;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    color: var(--text-secondary);
    line-height: 1.4;
    text-align: center;
  }

  .pin-sheet input {
    background: var(--bg-input);
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    color: var(--text-primary);
    font-size: 1.6rem;
    letter-spacing: 12px;
    text-align: center;
    padding: 12px;
    outline: none;
  }

  .modal-error {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--status-danger);
    text-align: center;
  }

  .modal-actions {
    display: flex;
    gap: 10px;
    margin-top: 6px;
  }

  .modal-cancel-btn,
  .modal-save-btn {
    flex: 1;
    height: 44px;
    border: none;
    border-radius: 22px;
    cursor: pointer;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 0.15s;
  }

  .modal-cancel-btn {
    background: var(--bg-pill);
    color: var(--text-primary);
  }

  .modal-cancel-btn:hover {
    background: var(--bg-active);
  }

  .modal-save-btn {
    background: var(--accent-primary);
    color: var(--accent-contrast, #ffffff);
  }

  .modal-save-btn:hover {
    background: var(--accent-primary-hover);
  }
</style>
