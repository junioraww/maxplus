<script>
  export let mode = "settings";
  export let app = null;
  export let onClearStorage = null;
  export let onDownloadShortcut = null;
  export let onCopyLink = null;
  export let close = () => {};
  export let setBackHandler = null;

  let reportReason = "spam";
  let reportDetails = "";
  let customPhoneInput = "";

  $: if (setBackHandler) {
    setBackHandler(() => {
      close();
      return false;
    });
  }

  function handleClear() {
    if (onClearStorage) onClearStorage();
    close();
  }

  function handleDownload() {
    if (onDownloadShortcut) onDownloadShortcut();
    close();
  }

  function handleCopy() {
    if (onCopyLink) onCopyLink();
    close();
  }

  function handleSubmitReport() {
    close();
    alert("Жалоба отправлена на рассмотрение модераторам");
  }

  function handleConfirmPhone() {
    close({ confirmed: true, customPhone: customPhoneInput.trim() });
  }
</script>

<!-- svelte-ignore a11y-click-events-have-key-events -->
<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="modal-card" on:click|stopPropagation role="dialog">
  {#if mode === "settings"}
    <h4>Настройки приложения</h4>
    <p class="modal-subtext">ID бота: {app?.botId}</p>
    <div class="modal-actions-col">
      <button class="modal-btn danger" type="button" on:click={handleClear}>
        Очистить память приложения
      </button>
      <button class="modal-btn" type="button" on:click={() => close()}>
        Закрыть
      </button>
    </div>
  {:else if mode === "shortcut"}
    <h4>Добавить ярлык</h4>
    <p class="modal-subtext">{app?.title}</p>
    <div class="modal-actions-col">
      <button class="modal-btn primary" type="button" on:click={handleDownload}>
        Скачать файл ярлыка (.desktop)
      </button>
      <button class="modal-btn" type="button" on:click={handleCopy}>
        Скопировать ссылку
      </button>
      <button class="modal-btn" type="button" on:click={() => close()}>
        Отмена
      </button>
    </div>
  {:else if mode === "report"}
    <h4>Пожаловаться на приложение</h4>
    <p class="modal-subtext">Выберите причину жалобы:</p>
    <div class="report-reasons">
      <label class="reason-label">
        <input type="radio" bind:group={reportReason} value="spam" />
        <span>Спам и реклама</span>
      </label>
      <label class="reason-label">
        <input type="radio" bind:group={reportReason} value="fraud" />
        <span>Мошенничество или вредоносный код</span>
      </label>
      <label class="reason-label">
        <input type="radio" bind:group={reportReason} value="content" />
        <span>Неприемлемый или опасный контент</span>
      </label>
      <label class="reason-label">
        <input type="radio" bind:group={reportReason} value="copyright" />
        <span>Нарушение авторских прав</span>
      </label>
      <label class="reason-label">
        <input type="radio" bind:group={reportReason} value="other" />
        <span>Другое</span>
      </label>
    </div>

    <textarea
      class="report-textarea"
      bind:value={reportDetails}
      placeholder="Опишите подробнее (необязательно)"
      rows="3"
    ></textarea>

    <div class="modal-actions-row">
      <button class="modal-btn" type="button" on:click={() => close()}>
        Отмена
      </button>
      <button class="modal-btn danger-filled" type="button" on:click={handleSubmitReport}>
        Пожаловаться
      </button>
    </div>
  {:else if mode === "phone"}
    <h4>Передать номер телефона?</h4>
    <p class="modal-subtext">
      Мини-приложение запрашивает ваш номер телефона для авторизации. Оставьте поле пустым, чтобы отправить номер аккаунта.
    </p>
    <input
      type="tel"
      class="phone-confirm-input"
      bind:value={customPhoneInput}
      placeholder="Свой номер (опционально, +7...)"
      autocomplete="tel"
      on:keydown={(e) => e.key === "Enter" && handleConfirmPhone()}
    />
    <div class="modal-actions-row">
      <button class="modal-btn" type="button" on:click={() => close(null)}>
        Отклонить
      </button>
      <button class="modal-btn primary" type="button" on:click={handleConfirmPhone}>
        Поделиться
      </button>
    </div>
  {/if}
</div>

<style>
  .modal-card {
    width: 100%;
    max-width: 380px;
    background: var(--bg-sheet);
    border-radius: 14px;
    padding: 20px;
    color: var(--text-primary);
    border: 1px solid var(--border-subtle);
  }

  .modal-card h4 {
    margin: 0 0 6px 0;
    font-size: var(--font-size-body-dynamic, 16px);
  }

  .modal-subtext {
    color: var(--text-muted);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    margin: 0 0 16px 0;
  }

  .modal-actions-col {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .modal-actions-row {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
    margin-top: 16px;
  }

  .modal-btn {
    padding: 10px 16px;
    background: var(--bg-hover);
    color: var(--text-primary);
    border: none;
    border-radius: 8px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    cursor: pointer;
    transition: background 0.15s ease;
  }

  .modal-btn:hover {
    background: var(--bg-active);
  }

  .modal-btn.primary {
    background: var(--accent-primary);
    color: var(--accent-contrast, #ffffff);
  }

  .modal-btn.primary:hover {
    background: var(--accent-primary-hover);
  }

  .modal-btn.danger {
    background: var(--status-danger-subtle);
    color: var(--status-danger);
  }

  .modal-btn.danger:hover {
    opacity: 0.85;
  }

  .modal-btn.danger-filled {
    background: var(--status-danger);
    color: var(--accent-contrast, #ffffff);
  }

  .modal-btn.danger-filled:hover {
    opacity: 0.9;
  }

  .report-reasons {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 12px;
  }

  .reason-label {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--text-secondary);
    cursor: pointer;
    padding: 4px 0;
  }

  .report-textarea {
    width: 100%;
    background: var(--bg-input);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 8px 10px;
    color: var(--text-primary);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    resize: none;
    box-sizing: border-box;
    outline: none;
  }

  .report-textarea:focus {
    border-color: var(--accent-primary);
  }

  .phone-confirm-input {
    width: 100%;
    height: 42px;
    box-sizing: border-box;
    margin-top: 4px;
    padding: 0 14px;
    border-radius: 12px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-input);
    color: var(--text-primary);
    font-size: var(--font-size-body-dynamic, 16px);
    text-align: center;
    outline: none;
    transition: border-color 0.15s ease;
  }

  .phone-confirm-input:focus {
    border-color: var(--accent-primary);
  }
</style>
