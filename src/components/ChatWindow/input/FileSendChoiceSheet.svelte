<script>
  export let close = null;
  export let onFromGallery = null;
  export let onFromFileManager = null;

  function chooseGallery() {
    if (typeof close === "function") close();
    if (typeof onFromGallery === "function") onFromGallery();
  }

  function chooseFileManager() {
    if (typeof close === "function") close();
    if (typeof onFromFileManager === "function") onFromFileManager();
  }

  function cancel() {
    if (typeof close === "function") close();
  }
</script>

<div class="file-choice-sheet">
  <div class="choice-handle-wrap">
    <div class="choice-handle"></div>
  </div>

  <div class="choice-title">Отправка файлов</div>

  <div class="choice-actions">
    <button type="button" class="choice-btn" on:click={chooseGallery}>
      Из галереи
    </button>

    <button type="button" class="choice-btn" on:click={chooseFileManager}>
      Открыть файловый менеджер
    </button>

    <button type="button" class="choice-btn is-danger" on:click={cancel}>
      Отменить
    </button>
  </div>
</div>

<style>
  .file-choice-sheet {
    width: 100%;
    max-width: 540px;
    margin: 0 auto;
    background: var(--bg-sheet);
    border-top-left-radius: 20px;
    border-top-right-radius: 20px;
    padding: 0 calc(16px + var(--safe-right, 0px)) calc(18px + var(--safe-bottom, 0px)) calc(16px + var(--safe-left, 0px));
    box-sizing: border-box;
    border: 1px solid var(--border-subtle);
    border-bottom: none;
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  .choice-handle-wrap {
    width: 100%;
    padding: 10px 0 12px;
    display: flex;
    justify-content: center;
  }

  .choice-handle {
    width: 40px;
    height: 4px;
    border-radius: 2px;
    background: var(--text-subtle);
  }

  .choice-title {
    font-size: var(--font-size-title-2, 20px);
    font-weight: 700;
    color: var(--text-primary);
    text-align: center;
    margin: 8px 0 14px;
  }

  .choice-actions {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .choice-btn {
    width: 100%;
    padding: 14px 16px;
    border: none;
    border-radius: 12px;
    background: transparent;
    color: var(--text-primary);
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 500;
    text-align: center;
    cursor: pointer;
    transition: background 0.15s ease;
  }

  .choice-btn:hover,
  .choice-btn:active {
    background: var(--bg-hover);
  }

  .choice-btn.is-danger {
    color: var(--status-danger);
    margin-top: 4px;
  }
</style>
