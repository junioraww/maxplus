<script>
  import { switchEnc } from "$components/ChatWindow/e2e";
  import { fade, fly } from "svelte/transition";
  import { dict } from '$lib/crypto/text-codec';
  import API from "$lib/stores/api";
  import { isChatMuted } from "$lib/utils/notifications";
  import { autoDownloadEncryptedMedia } from "$lib/stores/clientSettings";
  import { openSettingsPage } from "$lib/stores/session";
  import Switch from "$components/common/Switch.svelte";

  export let chat;
  export let messages;
  export let chatSettings;
  export let close = () => {};
  export let setBackHandler = null;

  $: if (setBackHandler) {
    setBackHandler(() => {
      close();
      return false;
    });
  }

  $: muted = chat ? isChatMuted(chat) : false;

  async function toggleMute() {
    if (!chat) return;
    const nextDDU = muted ? 0 : -1;
    await $API.setChatMute(chat.id, nextDDU);
    showToast(muted ? "Уведомления включены" : "Уведомления отключены");
  }

  let saveTimeout;
  let showPassword = false;
  let hasDictionary = (async() => !!(await dict.getDictionary()))();

  let toastMessage = "";
  let toastTimer;

  function showToast(text) {
    toastMessage = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMessage = "";
    }, 2200);
  }

  function onPasswordInput(event) {
    const password = event.target.value;

    if (password.length) {
      if (!$chatSettings.obfuscation) setObfuscation("ru");
    } else {
      const hasActiveSession = Boolean($chatSettings?.session?.shared_secret || $chatSettings?.session?.fingerprint);
      if ($chatSettings.obfuscation && !hasActiveSession) setObfuscation(null);
    }

    clearTimeout(saveTimeout);

    saveTimeout = setTimeout(() => {
      $chatSettings.password = password;
      showToast("Пароль сохранен");
    }, 500);
  }

  $: isE2eActive = Boolean(
    $chatSettings?.session?.shared_secret ||
    $chatSettings?.session?.fingerprint ||
    $chatSettings?.keys?.current ||
    $chatSettings?.password
  );
  $: activeObf = $chatSettings?.obfuscation ?? $chatSettings?.obfs ?? (isE2eActive ? "ru" : "none");

  async function setObfuscation(type) {
    if (type === "words") {
      const d = await dict.getDictionary().catch(() => null);
      hasDictionary = Boolean(d?.dict8?.length);
      if (!hasDictionary) {
        showToast("Словарь не установлен. Загрузите словарь в настройках.");
        openSettingsPage("dictionary");
        return;
      }
    }
    $chatSettings.obfuscation = type;
    $chatSettings.obfs = type;
    showToast(type === "ru" ? "Маскировка: Русский" : type === "words" ? "Маскировка: Книжные слова" : "Маскировка отключена");
  }

  async function swapReader() {
    $chatSettings.reader = !$chatSettings.reader;
    showToast($chatSettings.reader ? "Отчеты о прочтении включены" : "Отчеты о прочтении выключены");
  }

  function toggleAutoDownload() {
    autoDownloadEncryptedMedia.toggle();
    showToast($autoDownloadEncryptedMedia ? "Автозагрузка включена" : "Автозагрузка отключена");
  }

  let switchingEnc = false;

  async function handleSwitchEnc() {
    if (!chat || !chatSettings || switchingEnc) return;
    const wasEnc = Boolean(
      $chatSettings?.session?.shared_secret ||
        $chatSettings?.session?.fingerprint ||
        $chatSettings?.keys?.current
    );
    switchingEnc = true;
    try {
      const ok = await switchEnc(chat, chatSettings, messages);
      if (ok) {
        showToast(wasEnc ? "Шифрование отключено" : "Запрос на шифрование отправлен");
      }
    } finally {
      switchingEnc = false;
    }
  }

  function copyFingerprint() {
    if ($chatSettings?.session?.fingerprint) {
      navigator.clipboard.writeText($chatSettings.session.fingerprint);
      showToast("Ключ сессии скопирован");
    }
  }

  function handleClose() {
    close();
  }
</script>

<div class="tg-modal" on:click|stopPropagation role="dialog">
    <div class="tg-grabber"></div>

    <div class="tg-header">
      <div class="tg-header-info">
        <h2 class="tg-title">Настройки чата</h2>
        {#if chat?.title}
          <div class="tg-chat-name">{chat.title}</div>
        {/if}
      </div>
      <button class="tg-close-btn" on:click={handleClose} aria-label="Закрыть">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      </button>
    </div>

    <div class="tg-body">
      {#if chat?.type !== "CHAT"}
        <div class="tg-section-header">Сквозное шифрование (асимметричное)</div>
        <div class="tg-card">
          <div class="tg-row">
            <div class="tg-row-icon tg-icon-shield">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
              </svg>
            </div>
            <div class="tg-row-main">
              <div class="tg-row-title">Сквозное шифрование</div>
              <div class="tg-row-subtitle">
                {#if $chatSettings?.session?.shared_secret || $chatSettings?.session?.fingerprint || $chatSettings?.keys?.current}
                  <span class="tg-badge tg-badge-success">Активно</span>
                {:else if $chatSettings?.pending}
                  <span class="tg-badge tg-badge-warning">Запрос отправлен</span>
                {:else}
                  <span class="tg-badge tg-badge-muted">Отключено</span>
                {/if}
              </div>
            </div>
            <button
              class="tg-btn-action"
              class:danger={$chatSettings?.session?.shared_secret || $chatSettings?.session?.fingerprint || $chatSettings?.keys?.current}
              disabled={switchingEnc}
              on:click={handleSwitchEnc}
            >
              { !($chatSettings?.session?.shared_secret || $chatSettings?.session?.fingerprint || $chatSettings?.keys?.current) ? "Новая сессия" : "Отключить" }
            </button>
          </div>

          {#if $chatSettings.session?.fingerprint}
            <div class="tg-row tg-fingerprint-row" on:click={copyFingerprint}>
              <div class="tg-row-icon tg-icon-key">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="7.5" cy="15.5" r="4.5"/>
                  <path d="M21 2l-9.6 9.6M15.5 7.5l3 3M18.5 4.5l3 3"/>
                </svg>
              </div>
              <div class="tg-row-main">
                <div class="tg-row-title">Ключ сессии</div>
                <div class="tg-fingerprint-emojis">
                  {$chatSettings.session.fingerprint}
                </div>
              </div>
              <button class="tg-copy-btn" title="Скопировать ключ">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                </svg>
              </button>
            </div>
          {/if}
        </div>

        <div class="tg-caption">
          {#if $chatSettings.session?.fingerprint}
            Сравните эти 4 эмодзи с собеседником для проверки безопасности соединения.
          {:else}
            При включении переписка шифруется на устройстве, прочитать её можете только вы и собеседник.
          {/if}
          <div class="tg-caption-tag">Шифрование доступно между пользователями Max+</div>
        </div>
      {/if}

      <div class="tg-section-header">Симметричный ключ (XOR)</div>
      <div class="tg-card">
        <div class="tg-row tg-input-row">
          <div class="tg-row-icon tg-icon-lock">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
              <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
            </svg>
          </div>
          <div class="tg-row-main">
            <input
              type={showPassword ? "text" : "password"}
              value={$chatSettings.password || ""}
              on:input={onPasswordInput}
              class="tg-input"
              placeholder="Введите общий секрет чата"
            />
          </div>
          <button
            class="tg-eye-btn"
            on:click={() => (showPassword = !showPassword)}
            aria-label="Показать пароль"
          >
            {#if showPassword}
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
                <line x1="1" y1="1" x2="23" y2="23"/>
              </svg>
            {:else}
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
            {/if}
          </button>
        </div>
      </div>
      <div class="tg-caption">Дополнительный общий пароль для симметричного шифрования.</div>

      <div class="tg-section-header">Обфускация трафика</div>
      <div class="tg-segmented">
        <button
          class="tg-seg-btn"
          class:active={activeObf === "none"}
          on:click={() => setObfuscation("none")}
        >
          <span class="tg-seg-title">Без маскировки</span>
          <span class="tg-seg-sub">OFF</span>
        </button>

        <button
          class="tg-seg-btn"
          class:active={activeObf === "ru"}
          on:click={() => setObfuscation("ru")}
        >
          <span class="tg-seg-title">Русский</span>
          <span class="tg-seg-sub">Ru</span>
        </button>

        <button
          class="tg-seg-btn"
          class:active={activeObf === "words"}
          on:click={() => setObfuscation("words")}
        >
          <span class="tg-seg-title">Книжные слова</span>
          <span class="tg-seg-sub">Tol</span>
        </button>
      </div>

      <div class="tg-caption">
        {#if activeObf === "ru"}
          Зашифрованный текст маскируется потоком русских букв и пробелов.
        {:else if activeObf === "words"}
          {#await hasDictionary}
            Проверка словаря...
          {:then has}
            {#if has}
              Зашифрованный текст превращается в поток литературных слов.
            {:else}
              <span class="tg-warn-text">Словарь не найден. Загрузите список слов в настройках приложения.</span>
            {/if}
          {/await}
        {:else}
          Символы передаются в стандартном зашифрованном виде.
        {/if}
      </div>

      <div class="tg-section-header">Параметры чата</div>
      <div class="tg-card">
        <div class="tg-row tg-toggle-row" on:click={toggleMute}>
          <div class="tg-row-icon tg-icon-bell">
            {#if muted}
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
                <path d="M18.63 13A17.89 17.89 0 0 1 18 8"/>
                <path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14"/>
                <path d="M18 8a6 6 0 0 0-9.33-5"/>
                <line x1="1" y1="1" x2="23" y2="23"/>
              </svg>
            {:else}
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
                <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
              </svg>
            {/if}
          </div>
          <div class="tg-row-main">
            <div class="tg-row-title">Уведомления</div>
            <div class="tg-row-subtitle">{muted ? "Отключены" : "Включены"}</div>
          </div>
          <Switch checked={!muted} ariaLabel="Уведомления" />
        </div>

        <div class="tg-row tg-toggle-row" on:click={swapReader}>
          <div class="tg-row-icon tg-icon-check">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 6L9 17l-5-5"/>
            </svg>
          </div>
          <div class="tg-row-main">
            <div class="tg-row-title">Помечать прочитанным</div>
            <div class="tg-row-subtitle">{$chatSettings.reader ? "Автоматически" : "Вручную"}</div>
          </div>
          <Switch checked={$chatSettings.reader} ariaLabel="Помечать прочитанным" />
        </div>

        <div class="tg-row tg-toggle-row" on:click={toggleAutoDownload}>
          <div class="tg-row-icon tg-icon-download">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
          </div>
          <div class="tg-row-main">
            <div class="tg-row-title">Автозагрузка зашифрованных медиа</div>
            <div class="tg-row-subtitle">{$autoDownloadEncryptedMedia ? "Разрешена" : "Выключена"}</div>
          </div>
          <Switch checked={$autoDownloadEncryptedMedia} ariaLabel="Автозагрузка зашифрованных медиа" />
        </div>

        <div class="tg-row tg-disabled-row">
          <div class="tg-row-icon tg-icon-save">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
              <polyline points="17 21 17 13 7 13 7 21"/>
              <polyline points="7 3 7 8 15 8"/>
            </svg>
          </div>
          <div class="tg-row-main">
            <div class="tg-row-title">Сохранить переписку</div>
            <div class="tg-row-subtitle">Экспорт сообщений и файлов</div>
          </div>
          <span class="tg-badge tg-badge-soon">Скоро</span>
        </div>
      </div>
    </div>

    {#if toastMessage}
      <div class="tg-toast" in:fly={{ y: 20, duration: 180 }} out:fade={{ duration: 150 }}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"/>
        </svg>
        <span>{toastMessage}</span>
      </div>
    {/if}
  </div>

<style>
  .tg-modal {
    position: relative;
    width: 100%;
    max-width: 500px;
    background: var(--bg-sheet);
    border-radius: 20px 20px 0 0;
    border: 1px solid var(--border-subtle);
    border-bottom: none;
    padding: 0 16px calc(24px + var(--safe-bottom, 0px));
    box-sizing: border-box;
    max-height: min(90vh, 680px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .tg-grabber {
    width: 38px;
    height: 4px;
    border-radius: 999px;
    background: var(--text-subtle);
    margin: 8px auto 4px auto;
    flex-shrink: 0;
  }

  .tg-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 4px 14px;
    border-bottom: 1px solid var(--border-subtle);
    flex-shrink: 0;
  }

  .tg-header-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .tg-title {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--font-size-title-2, 20px);
    font-weight: 600;
    letter-spacing: -0.2px;
  }

  .tg-chat-name {
    color: var(--accent-primary);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
  }

  .tg-close-btn {
    width: 32px;
    height: 32px;
    border: none;
    border-radius: 50%;
    background: var(--bg-hover);
    color: var(--icon-secondary);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 0.15s, color 0.15s, transform 0.12s;
  }

  .tg-close-btn:hover {
    background: var(--bg-active);
    color: var(--text-primary);
  }

  .tg-close-btn:active {
    transform: scale(0.92);
  }

  .tg-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    padding: 12px 2px 24px;
    display: flex;
    flex-direction: column;
  }

  .tg-section-header {
    flex-shrink: 0;
    color: var(--text-muted);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin: 16px 6px 8px;
  }

  .tg-section-header:first-of-type {
    margin-top: 4px;
  }

  .tg-card {
    flex-shrink: 0;
    background: var(--bg-surface-secondary);
    border-radius: 14px;
    border: 1px solid var(--border-card);
    overflow: hidden;
  }

  .tg-row {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 14px;
    min-height: 52px;
    border-bottom: 1px solid var(--border-subtle);
    box-sizing: border-box;
  }

  .tg-row:last-child {
    border-bottom: none;
  }

  .tg-toggle-row {
    cursor: pointer;
    user-select: none;
    transition: background 0.15s;
  }

  .tg-toggle-row:hover {
    background: var(--bg-hover);
  }

  .tg-row-icon {
    width: 36px;
    height: 36px;
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .tg-icon-shield {
    background: rgba(51, 144, 236, 0.15);
    color: #3390ec;
  }

  .tg-icon-key {
    background: rgba(250, 173, 20, 0.15);
    color: #faad14;
  }

  .tg-icon-lock {
    background: rgba(135, 116, 225, 0.15);
    color: #8774e1;
  }

  .tg-icon-bell {
    background: rgba(255, 160, 0, 0.15);
    color: #ffa000;
  }

  .tg-icon-check {
    background: rgba(46, 201, 113, 0.15);
    color: #2ecc71;
  }

  .tg-icon-download {
    background: rgba(0, 188, 212, 0.15);
    color: #00bcd4;
  }

  .tg-icon-save {
    background: rgba(158, 158, 158, 0.15);
    color: #9e9e9e;
  }

  .tg-row-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .tg-row-title {
    color: var(--text-primary);
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 500;
    line-height: 1.35;
    word-break: break-word;
  }

  .tg-row-subtitle {
    color: var(--text-muted);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    line-height: 1.3;
    word-break: break-word;
  }

  .tg-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
  }

  .tg-badge-success {
    background: var(--status-success-subtle);
    color: var(--status-success);
  }

  .tg-badge-warning {
    background: var(--status-warning-subtle);
    color: var(--status-warning);
  }

  .tg-badge-muted {
    background: var(--bg-hover);
    color: var(--text-secondary);
  }

  .tg-badge-soon {
    background: var(--bg-hover);
    color: var(--text-muted);
    font-size: var(--font-size-caption-dynamic, 11px);
    letter-spacing: 0.5px;
    text-transform: uppercase;
  }

  .tg-btn-action {
    border: none;
    border-radius: 8px;
    padding: 7px 14px;
    background: var(--accent-primary);
    color: var(--accent-contrast, #ffffff);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    cursor: pointer;
    transition: background 0.15s, transform 0.12s, opacity 0.15s;
    flex-shrink: 0;
  }

  .tg-btn-action:hover {
    background: var(--accent-primary-hover);
  }

  .tg-btn-action:active {
    transform: scale(0.96);
  }

  .tg-btn-action.danger {
    background: var(--status-danger-subtle);
    color: var(--status-danger);
  }

  .tg-btn-action.danger:hover {
    opacity: 0.85;
  }

  .tg-fingerprint-row {
    cursor: pointer;
    transition: background 0.15s;
  }

  .tg-fingerprint-row:hover {
    background: var(--bg-hover);
  }

  .tg-fingerprint-emojis {
    font-size: var(--font-size-title-2, 20px);
    letter-spacing: 6px;
    margin-top: 2px;
  }

  .tg-copy-btn {
    border: none;
    background: transparent;
    color: var(--icon-muted);
    padding: 6px;
    border-radius: 6px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: color 0.15s, background 0.15s;
  }

  .tg-copy-btn:hover {
    color: var(--accent-primary);
    background: var(--accent-subtle);
  }

  .tg-caption {
    flex-shrink: 0;
    color: var(--text-muted);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    line-height: 1.4;
    margin: 8px 10px 4px;
  }

  .tg-caption-tag {
    color: var(--accent-primary);
    margin-top: 4px;
    font-size: var(--font-size-caption-dynamic, 12px);
  }

  .tg-warn-text {
    color: var(--status-danger);
  }

  .tg-input-row {
    padding-right: 8px;
  }

  .tg-input {
    width: 100%;
    border: none;
    background: transparent;
    color: var(--text-primary);
    font-size: var(--font-size-compact-dynamic, 15px);
    outline: none;
    padding: 0;
  }

  .tg-input::placeholder {
    color: var(--text-muted);
  }

  .tg-eye-btn {
    border: none;
    background: transparent;
    color: var(--icon-muted);
    padding: 8px;
    border-radius: 8px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: color 0.15s, background 0.15s;
  }

  .tg-eye-btn:hover {
    color: var(--text-primary);
    background: var(--bg-hover);
  }

  .tg-segmented {
    flex-shrink: 0;
    display: flex;
    gap: 6px;
    background: var(--bg-surface-secondary);
    border-radius: 12px;
    padding: 4px;
    border: 1px solid var(--border-card);
  }

  .tg-seg-btn {
    flex: 1;
    border: none;
    background: transparent;
    border-radius: 8px;
    padding: 8px 4px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    cursor: pointer;
    transition: background 0.18s, color 0.18s, transform 0.12s;
  }

  .tg-seg-btn:active {
    transform: scale(0.97);
  }

  .tg-seg-title {
    color: var(--text-secondary);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
  }

  .tg-seg-sub {
    color: var(--text-muted);
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 700;
  }

  .tg-seg-btn.active {
    background: var(--accent-primary);
  }

  .tg-seg-btn.active .tg-seg-title,
  .tg-seg-btn.active .tg-seg-sub {
    color: var(--accent-contrast, #ffffff);
  }

  .tg-disabled-row {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .tg-toast {
    position: absolute;
    bottom: calc(20px + var(--safe-bottom, 0px));
    left: 50%;
    transform: translateX(-50%);
    background: var(--bg-surface-elevated);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
    box-shadow: var(--shadow-card);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    padding: 8px 16px;
    border-radius: 999px;
    display: flex;
    align-items: center;
    gap: 8px;
    z-index: var(--z-toast, 120);
    pointer-events: none;
  }

  .tg-toast svg {
    color: var(--status-success);
  }
</style>
