<script>
  import { onDestroy, onMount } from "svelte";
  import { appCacheDir, join } from "@tauri-apps/api/path";
  import { invoke, Channel } from "@tauri-apps/api/core";
  import { page } from "$app/stores";
  import SettingsPageWrapper from "$components/settings/SettingsPageWrapper.svelte";
  import { pickFileText } from "$lib/utils/filePicker";
  import { makeDictionary, previewDictionary, dict } from "$lib/crypto/text-codec";

  const fallbackUrl = "https://github.com/me0wkie/text-codec/raw/refs/heads/main/in.txt";

  let initialLoading = true;
  let downloading = false;
  let status = { total: 0, perc: 0 };
  let urlInput = fallbackUrl;
  let summary = null;
  let customText = "";
  let showPasteBox = false;
  let showSources = false;
  let previewInput = "Привет! Это тестовое сообщение.";
  let previewOutput = "";
  let previewError = "";
  let previewLoading = false;
  let previewDebounceTimer = null;
  let copiedHash = false;

  function schedulePreview() {
    if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
    previewDebounceTimer = setTimeout(() => {
      refreshPreview();
    }, 300);
  }

  $: isLoaded = Boolean(summary?.vocab_len > 0);
  $: if (!initialLoading && !isLoaded) {
    showSources = true;
  }
  export let onClose = null;
  $: from = $page.url.searchParams.get("from") || "/?card=settings";

  onDestroy(() => {
    if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
  });

  onMount(async () => {
    try {
      summary = await dict.getSummary().catch(() => null);
      if (summary?.url) urlInput = summary.url;
      if (summary?.vocab_len > 0) {
        await refreshPreview();
      }
    } finally {
      initialLoading = false;
    }
  });

  async function refreshPreview() {
    if (!summary?.vocab_len) {
      previewOutput = "";
      previewError = "";
      return;
    }
    previewLoading = true;
    previewError = "";
    try {
      previewOutput = await previewDictionary(previewInput);
    } catch (e) {
      previewError = String(e || "Не удалось сгенерировать превью");
    } finally {
      previewLoading = false;
    }
  }

  async function applyCorpusText(text) {
    await makeDictionary(text);
    summary = await dict.getSummary();
    await refreshPreview();
  }

  async function downloadFromUrl() {
    const targetUrl = urlInput.trim();
    if (!targetUrl) return;

    downloading = true;
    status.total = 0;
    status.perc = 0;

    try {
      const cacheDir = await appCacheDir();
      const filePath = await join(cacheDir, "corpus.txt");
      const onProgress = new Channel();
      onProgress.onmessage = ({ progress, total }) => {
        status.total = progress;
        status.perc = total > 0 ? Math.round((progress / total) * 100) : 0;
      };

      await invoke("download_to_path", {
        url: targetUrl,
        path: filePath,
        onProgress,
      });

      const text = await invoke("read_file", { path: filePath });
      await applyCorpusText(text);
      await dict.setUrl(targetUrl);
    } catch (e) {
      alert(e);
    } finally {
      downloading = false;
      status.total = 0;
      status.perc = 0;
    }
  }

  async function pickLocalFile() {
    try {
      downloading = true;
      const picked = await pickFileText({
        type: "FILE",
        multiple: false,
      });
      if (!picked?.text) return;
      await applyCorpusText(picked.text);
    } catch (e) {
      alert(e);
    } finally {
      downloading = false;
    }
  }

  async function applyPastedText() {
    if (!customText.trim()) return;
    downloading = true;
    try {
      await applyCorpusText(customText);
      showPasteBox = false;
    } catch (e) {
      alert(e);
    } finally {
      downloading = false;
    }
  }

  async function copyFingerprint() {
    const hash = summary?.model_sha256;
    if (!hash) return;
    try {
      await navigator.clipboard?.writeText(hash.slice(0, 12));
      copiedHash = true;
      setTimeout(() => {
        copiedHash = false;
      }, 1500);
    } catch {}
  }
</script>

<SettingsPageWrapper title="Словарь шифрования" {from} {onClose}>
  <div class="content">
    <div class="description-card">
      Модель Маркова для текстовой стеганографии. Превращает зашифрованные байты в последовательности слов из выбранной книги или текста. Оба собеседника должны использовать один и тот же текст.
    </div>

    <div class="info-card">
      {#if downloading || initialLoading}
        <span class="spinner" aria-hidden="true"></span>
      {:else}
        <img
          src="/icons/crypto.svg"
          class="icon theme-icon"
          alt="icon"
        />
      {/if}
      <div class="info-meta">
        <div class="info-header-row">
          <div class="info-text">
            {#if initialLoading}
              Загрузка словаря...
            {:else}
              Слов в модели: <b>{summary?.vocab_len || 0}</b>
            {/if}
          </div>
          {#if !initialLoading}
            <span class="status-badge" class:loaded={isLoaded}>
              {isLoaded ? "Загружен" : "Не загружен"}
            </span>
          {/if}
        </div>
        {#if summary?.model_sha256}
          <button type="button" class="hash-chip" on:click={copyFingerprint}>
            ID: {summary.model_sha256.slice(0, 12)}
            <span>{copiedHash ? "Скопировано" : "Копировать"}</span>
          </button>
          <div class="hash-hint">
            Сверьте этот ID с собеседником — он должен совпадать.
          </div>
        {/if}
      </div>
    </div>

    {#if isLoaded}
      <button
        type="button"
        class="secondary-btn"
        on:click={() => (showSources = !showSources)}
      >
        {showSources ? "Скрыть загрузку словаря" : "Загрузить другой словарь"}
      </button>
    {/if}

    {#if showSources}
      <div class="source-actions">
        <button type="button" class="secondary-btn" disabled={downloading} on:click={pickLocalFile}>
          Выбрать .txt файл
        </button>
        <button
          type="button"
          class="secondary-btn"
          disabled={downloading}
          on:click={() => (showPasteBox = !showPasteBox)}
        >
          {showPasteBox ? "Скрыть ввод" : "Вставить текст"}
        </button>
      </div>

      {#if showPasteBox}
        <div class="input-card">
          <label for="corpus-paste">Текст корпуса (минимум 32 слова)</label>
          <textarea
            id="corpus-paste"
            rows="5"
            bind:value={customText}
            placeholder="Вставьте отрывок книги или любого текста..."
          ></textarea>
          <button
            type="button"
            class="secondary-btn accent"
            disabled={downloading || !customText.trim()}
            on:click={applyPastedText}
          >
            Построить модель из текста
          </button>
        </div>
      {/if}

      <div class="input-card">
        <label for="corpus-url">Ссылка на текстовый файл (.txt)</label>
        <input
          id="corpus-url"
          bind:value={urlInput}
          placeholder="https://example.com/book.txt"
        />
      </div>
    {/if}

    {#if summary?.vocab_len > 0}
      <div class="preview-card">
        <div class="preview-header">
          <label for="preview-input">Превью кодирования</label>
          <span class="preview-stats">
            До: {previewInput.length} симв.
            {#if previewOutput}
              · После: {previewOutput.length} / 4000 симв. ({previewOutput.trim().split(/\s+/).filter(Boolean).length} слов)
            {/if}
          </span>
        </div>
        <input
          id="preview-input"
          bind:value={previewInput}
          on:input={schedulePreview}
          placeholder="Введите текст для превью"
        />
        {#if previewError}
          <div class="preview-error">{previewError}</div>
        {:else if previewLoading}
          <div class="preview-output preview-loading">
            <span class="spinner spinner-sm" aria-hidden="true"></span>
            <span>Генерация превью...</span>
          </div>
        {:else if previewOutput}
          <div class="preview-output">{previewOutput}</div>
        {/if}
      </div>
    {/if}
  </div>

  <svelte:fragment slot="footer">
    {#if showSources}
      <div class="actions-panel">
        <button
          class="download-btn"
          class:secondary-footer={isLoaded}
          disabled={downloading || !urlInput.trim()}
          on:click={downloadFromUrl}
          style="--progress: {status.perc}%;"
        >
          {#if downloading}
            Загрузка {status.perc}%
          {:else if isLoaded}
            Обновить по ссылке
          {:else}
            Загрузить по ссылке
          {/if}
        </button>
      </div>
    {/if}
  </svelte:fragment>
</SettingsPageWrapper>

<style>
  .content {
    flex: 1;
    overflow-y: auto;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    box-sizing: border-box;
  }

  .description-card,
  .info-card,
  .preview-card {
    background: var(--settings-card-bg, var(--bg-surface));
    border: 1px solid var(--border-card);
    border-radius: 14px;
    padding: 14px 16px;
  }

  .description-card {
    color: var(--settings-text-secondary, var(--text-secondary));
    font-size: var(--font-size-compact-dynamic, 15px);
    line-height: 1.5;
  }

  .info-card {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .info-meta {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }

  .info-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .status-badge {
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
    padding: 3px 8px;
    border-radius: 999px;
    background: var(--settings-input-bg, var(--bg-input));
    color: var(--settings-text-muted, var(--text-muted));
    border: 1px solid var(--border-subtle);
    flex-shrink: 0;
  }

  .status-badge.loaded {
    background: var(--settings-accent-subtle, var(--accent-subtle));
    color: var(--settings-accent, var(--accent-primary));
    border-color: var(--settings-accent, var(--accent-primary));
  }

  .icon {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    display: block;
  }

  .spinner {
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border-radius: 50%;
    border: 2.5px solid var(--border-subtle);
    border-top-color: var(--settings-accent, var(--accent-primary));
    box-sizing: border-box;
    animation: spin 0.8s linear infinite;
  }

  .info-text {
    font-size: var(--font-size-compact-dynamic, 15px);
    color: var(--settings-text-secondary, var(--text-secondary));
  }

  .info-text b {
    color: var(--settings-text-primary, var(--text-primary));
  }

  .hash-chip {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    align-self: flex-start;
    padding: 4px 10px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    background: var(--settings-input-bg, var(--bg-input));
    color: var(--settings-text-secondary, var(--text-secondary));
    font-size: var(--font-size-caption-dynamic, 12px);
    font-family: monospace;
    cursor: pointer;
  }

  .hash-chip span {
    font-family: inherit;
    color: var(--settings-accent, var(--accent-primary));
  }

  .hash-hint {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--settings-text-muted, var(--text-muted));
  }

  .spinner-sm {
    width: 16px;
    height: 16px;
    border-width: 2px;
  }

  .preview-loading {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--settings-text-muted, var(--text-muted));
  }

  .source-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .secondary-btn {
    padding: 12px 14px;
    border-radius: 12px;
    border: 1px solid var(--border-card);
    background: var(--settings-card-bg, var(--bg-surface));
    color: var(--settings-text-primary, var(--text-primary));
    font-size: var(--font-size-compact-dynamic, 14px);
    font-weight: 500;
    cursor: pointer;
    transition: background 0.15s, opacity 0.15s;
  }

  .secondary-btn.accent {
    background: var(--settings-accent-subtle, var(--accent-subtle));
    color: var(--settings-accent, var(--accent-primary));
    border-color: var(--settings-accent, var(--accent-primary));
  }

  .secondary-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .input-card,
  .preview-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  label {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--settings-text-muted, var(--text-muted));
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }

  input,
  textarea {
    width: 100%;
    background: var(--settings-input-bg, var(--bg-input));
    border: 1px solid var(--settings-input-border, var(--border-subtle));
    border-radius: 12px;
    color: var(--settings-text-primary, var(--text-primary));
    padding: 12px 14px;
    box-sizing: border-box;
    font-size: var(--font-size-compact-dynamic, 15px);
    font-family: inherit;
    outline: none;
    transition: border-color 0.15s, background 0.15s;
  }

  textarea {
    resize: vertical;
  }

  input:focus,
  textarea:focus {
    border-color: var(--settings-accent, var(--accent-primary));
    background: var(--settings-input-bg, var(--bg-input));
  }

  .preview-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }

  .preview-stats {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--settings-text-muted, var(--text-muted));
    font-variant-numeric: tabular-nums;
  }

  .preview-output {
    padding: 12px;
    border-radius: 10px;
    background: var(--settings-input-bg, var(--bg-input));
    border: 1px solid var(--border-subtle);
    color: var(--settings-text-primary, var(--text-primary));
    font-size: var(--font-size-compact-dynamic, 14px);
    line-height: 1.5;
    word-break: break-word;
  }

  .preview-error {
    color: var(--danger, var(--settings-text-secondary));
    font-size: var(--font-size-caption-dynamic, 13px);
  }

  .actions-panel {
    flex-shrink: 0;
    padding: 12px 12px max(16px, calc(16px + var(--safe-bottom, 0px)));
    background: var(--settings-bg, var(--bg-primary));
    border-top: 1px solid var(--settings-separator);
  }

  .download-btn {
    width: 100%;
    height: 52px;
    border: none;
    border-radius: 14px;
    font-family: var(--settings-font-title, var(--font-family-title));
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 600;
    cursor: pointer;
    color: var(--accent-contrast);
    background: linear-gradient(
      90deg,
      var(--accent-primary-hover) 0%,
      var(--accent-primary-hover) var(--progress, 0%),
      var(--accent-primary) var(--progress, 0%),
      var(--accent-primary) 100%
    );
    transition: transform 0.12s, opacity 0.15s;
  }

  .download-btn.secondary-footer {
    background: var(--settings-card-bg, var(--bg-surface));
    color: var(--settings-text-primary, var(--text-primary));
    border: 1px solid var(--border-card);
  }

  .download-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .download-btn:active:not(:disabled) {
    transform: scale(0.98);
  }

  @keyframes spin {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }
</style>
