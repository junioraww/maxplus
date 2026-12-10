<script>
  import { onMount } from "svelte";
  import { page } from "$app/stores";
  import SettingsPageWrapper from "$components/settings/SettingsPageWrapper.svelte";
  import SettingsSection from "$components/settings/SettingsSection.svelte";
  import SettingsRow from "$components/settings/SettingsRow.svelte";
  import { set as sessionSet, openDevSettings, openSettingsPage } from "$lib/stores/session";
  import { proxyConfig, loadProxyConfig } from "$lib/stores/proxySettings";
  import { callRecordSettings, initCallRecorderSettings } from "$lib/services/callRecorder";
  import { getCurrentAccount, setAccountMeta } from "$lib/stores/accounts";
  import {
    clientSettings,
    initClientSettings,
    setAndroidBackgroundNotifications,
    autoDownloadEncryptedMedia,
    saveOthersDeletedMessages,
    hideMyDeletedMessages,
    disableMaxPlusAvatars,
  } from "$lib/stores/clientSettings";
  import { platform } from "@tauri-apps/plugin-os";
  import API from "$lib/stores/api";
  import Switch from "$components/common/Switch.svelte";

  export let isTab = false;
  export let onClose = null;

  $: from = $page.url.searchParams.get("from") || "/?card=settings";

  let isAndroid = false;
  let currentAccId = null;
  let presenceEnabled = true;
  let telemetryMode = "fake";
  let hideLockedNotifications = true;
  let isEncryptedAccount = false;

  $: proxySummary = (() => {
    const eff = $proxyConfig?.effective;
    if (eff?.active) {
      const label = eff.proxy_type === "socks5" ? "SOCKS5" : "HTTP";
      return $proxyConfig.mode === "inherit" ? `Общий (${label})` : label;
    }
    return $proxyConfig?.mode === "direct" ? "Прямой" : "Отключен";
  })();

  onMount(async () => {
    try {
      isAndroid = platform() === "android";
    } catch {
      isAndroid = typeof navigator !== "undefined" && /android/i.test(navigator.userAgent || "");
    }
    initClientSettings();
    loadProxyConfig();
    await initCallRecorderSettings();
    alwaysRecord = callRecordSettings.always;
    saveVideoCall = callRecordSettings.saveVideo;
    alwaysSaveVideo = callRecordSettings.alwaysSaveVideo;
    const acc = await getCurrentAccount().catch(() => null);
    if (acc?.id) {
      currentAccId = acc.id;
      isEncryptedAccount = Boolean(acc.encryption);
      hideLockedNotifications = acc.meta?.hide_locked_notifications !== false;
      presenceEnabled = acc.meta?.presence !== false;
      telemetryMode = acc.meta?.telemetry || (acc.meta?.sendTelemetry === false ? "disabled" : "fake");
    }
  });

  async function toggleHideLockedNotifications() {
    hideLockedNotifications = !hideLockedNotifications;
    if (currentAccId) {
      await setAccountMeta(currentAccId, "hide_locked_notifications", hideLockedNotifications);
    }
  }

  async function togglePresence() {
    presenceEnabled = !presenceEnabled;
    if (currentAccId) {
      await setAccountMeta(currentAccId, "presence", presenceEnabled);
    }
    if ($API?.setPresence) {
      await $API.setPresence(presenceEnabled);
    }
  }

  async function cycleTelemetry() {
    const modes = ["fake", "disabled"];
    const idx = modes.indexOf(telemetryMode);
    telemetryMode = modes[(idx + 1) % modes.length];
    if (currentAccId) {
      await setAccountMeta(currentAccId, "telemetry", telemetryMode);
    }
  }

  let alwaysRecord = callRecordSettings.always;
  let saveVideoCall = callRecordSettings.saveVideo;
  let alwaysSaveVideo = callRecordSettings.alwaysSaveVideo;

  function toggleAlwaysRecord() {
    alwaysRecord = !alwaysRecord;
    callRecordSettings.always = alwaysRecord;
  }

  function toggleSaveVideo() {
    saveVideoCall = !saveVideoCall;
    callRecordSettings.saveVideo = saveVideoCall;
  }

  function toggleAlwaysSaveVideo() {
    alwaysSaveVideo = !alwaysSaveVideo;
    callRecordSettings.alwaysSaveVideo = alwaysSaveVideo;
  }
</script>

<SettingsPageWrapper title="Расширенные настройки" {from} {isTab} {onClose}>
  {#if isTab}
    <header class="tab-header">
      <h1>Расширенные настройки</h1>
    </header>
  {/if}

  <div class="content-container">
    {#if isAndroid}
      <div class="section-header">
        <h2>Уведомления</h2>
      </div>

      <div class="settings-card">
        <div
          class="toggle-row"
          on:click={() => setAndroidBackgroundNotifications(!$clientSettings.androidBackgroundNotifications)}
        >
          <div class="toggle-info">
            <span class="toggle-title">Фоновые уведомления</span>
            <span class="toggle-desc"
              >Поддерживать подключение в фоне для мгновенных уведомлений и звонков</span
            >
          </div>
          <Switch
            checked={$clientSettings.androidBackgroundNotifications}
            ariaLabel="Фоновые уведомления"
          />
        </div>
      </div>
    {/if}

    <div class="section-header">
      <h2>Сеть и активность</h2>
    </div>

    <div class="settings-card">
      <div
        class="toggle-row"
        on:click={togglePresence}
      >
        <div class="toggle-info">
          <span class="toggle-title">Presence (статус в сети)</span>
          <span class="toggle-desc"
            >Передавать статус активности на сервер. При выключении вас не видно онлайн</span
          >
        </div>
        <Switch checked={presenceEnabled} ariaLabel="Presence (статус в сети)" />
      </div>

      <div class="card-divider"></div>

      <div
        class="toggle-row"
        on:click={cycleTelemetry}
      >
        <div class="toggle-info">
          <span class="toggle-title">Телеметрия</span>
          <span class="toggle-desc"
            >Режим отправки диагностических логов (fake / disabled)</span
          >
        </div>
        <div class="mode-badge" class:disabled={telemetryMode === "disabled"}>
          {telemetryMode === "disabled" ? "Отключена (disabled)" : telemetryMode === "fake" ? "Фейковая (fake)" : "Включена (enabled)"}
        </div>
      </div>
    </div>

    {#if isEncryptedAccount}
      <div class="section-header">
        <h2>Конфиденциальность уведомлений</h2>
      </div>

      <div class="settings-card">
        <div
          class="toggle-row"
          on:click={toggleHideLockedNotifications}
        >
          <div class="toggle-info">
            <span class="toggle-title">Скрывать содержимое при блокировке</span>
            <span class="toggle-desc"
              >Отображать «У вас новые сообщения (X)» вместо текста и имени отправителя, когда приложение заблокировано</span
            >
          </div>
          <Switch checked={hideLockedNotifications} ariaLabel="Скрывать содержимое при блокировке" />
        </div>
      </div>
    {/if}

    <div class="section-header">
      <h2>Аватарки</h2>
    </div>

    <div class="settings-card">
      <div
        class="toggle-row"
        on:click={() => disableMaxPlusAvatars.toggle()}
      >
        <div class="toggle-info">
          <span class="toggle-title">Отключить аватарки Max+</span>
          <span class="toggle-desc"
            >Показывать только стандартные аватарки Max, игнорировать кастомные и анимированные</span
          >
        </div>
        <Switch checked={$disableMaxPlusAvatars} ariaLabel="Отключить аватарки Max+" />
      </div>
    </div>

    <div class="section-header">
      <h2>Медиа</h2>
    </div>

    <div class="settings-card">
      <div
        class="toggle-row"
        on:click={() => autoDownloadEncryptedMedia.toggle()}
      >
        <div class="toggle-info">
          <span class="toggle-title">Автозагрузка зашифрованных медиа</span>
          <span class="toggle-desc"
            >Автоматически скачивать зашифрованные файлы и изображения</span
          >
        </div>
        <Switch checked={$autoDownloadEncryptedMedia} ariaLabel="Автозагрузка зашифрованных медиа" />
      </div>
    </div>

    <div class="section-header">
      <h2>Удаление сообщений</h2>
    </div>

    <div class="settings-card">
      <div
        class="toggle-row"
        on:click={() => saveOthersDeletedMessages.toggle()}
      >
        <div class="toggle-info">
          <span class="toggle-title">Сохранять чужие удаленные сообщения</span>
          <span class="toggle-desc"
            >Оставлять в чате сообщения, удаленные собеседником</span
          >
        </div>
        <Switch checked={$saveOthersDeletedMessages} ariaLabel="Сохранять чужие удаленные сообщения" />
      </div>

      <div class="card-divider"></div>

      <div
        class="toggle-row"
        on:click={() => hideMyDeletedMessages.toggle()}
      >
        <div class="toggle-info">
          <span class="toggle-title">Скрывать мои удаленные сообщения</span>
          <span class="toggle-desc"
            >Не показывать удаленные вами сообщения в истории чата</span
          >
        </div>
        <Switch checked={$hideMyDeletedMessages} ariaLabel="Скрывать мои удаленные сообщения" />
      </div>
    </div>

    <div class="section-header">
      <h2>Запись звонков</h2>
    </div>

    <div class="settings-card">
      <div
        class="toggle-row"
        on:click={toggleAlwaysRecord}
      >
        <div class="toggle-info">
          <span class="toggle-title">Всегда записывать звонки</span>
          <span class="toggle-desc"
            >Автоматически начинать запись при ответе на входящий или исходящий звонок</span
          >
        </div>
        <Switch checked={alwaysRecord} ariaLabel="Всегда записывать звонки" />
      </div>

      <div class="card-divider"></div>

      <div
        class="toggle-row"
        on:click={toggleSaveVideo}
      >
        <div class="toggle-info">
          <span class="toggle-title">Сохранять видео при записи видеозвонка</span>
          <span class="toggle-desc"
            >Записывать видеоряд и экран звонка. Если отключено, пишется только аудио</span
          >
        </div>
        <Switch checked={saveVideoCall} ariaLabel="Сохранять видео при записи видеозвонка" />
      </div>

      <div class="card-divider"></div>

      <div
        class="toggle-row"
        on:click={toggleAlwaysSaveVideo}
      >
        <div class="toggle-info">
          <span class="toggle-title">Всегда сохранять звонки как видеофайл</span>
          <span class="toggle-desc"
            >Сохранять даже звонки без видео как .webm (с аватарами). Если выключено — звонки без видео сохраняются как .ogg</span
          >
        </div>
        <Switch checked={alwaysSaveVideo} ariaLabel="Всегда сохранять звонки как видеофайл" />
      </div>
    </div>

    <SettingsSection title="Сеть и шифрование">
      <SettingsRow
        icon="proxy.svg"
        title="Прокси и сеть"
        value={proxySummary}
        on:click={() => openSettingsPage("proxy")}
      />
      <SettingsRow
        icon="book.svg"
        title="Словарь шифрования"
        on:click={() => openSettingsPage("dictionary")}
      />
    </SettingsSection>

    <div class="section-header">
      <h2>Разработка и отладка</h2>
    </div>

    <div class="settings-card">
      <div
        class="link-row"
        on:click={openDevSettings}
      >
        <div class="toggle-info">
          <span class="toggle-title">Настройки отладки</span>
          <span class="toggle-desc"
            >Инструменты разработчика, параметры сети и отладка стеганографии</span
          >
        </div>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#888" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </div>
    </div>
  </div>
</SettingsPageWrapper>

<style>
  .tab-header {
    display: flex;
    align-items: center;
    padding: 12px 16px;
    background: var(--settings-topbar-bg, #0f0f12);
    border-bottom: 1px solid var(--settings-separator);
    flex-shrink: 0;
  }

  .tab-header h1 {
    margin: 0;
    font-family: var(--settings-font-title, var(--font-family-title));
    font-size: var(--font-size-toolbar, 18px);
    font-weight: 600;
    color: var(--settings-text-primary);
  }

  .content-container {
    flex: 1;
    overflow-y: auto;
    padding: 16px 12px 24px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .settings-card {
    background: var(--settings-card-bg, #17181c);
    border-radius: var(--settings-card-radius, 16px);
    padding: 16px;
  }

  .card-divider {
    height: 1px;
    background: var(--settings-separator);
    margin: 14px 0;
  }

  .mode-badge {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    color: #4cd964;
    padding: 4px 8px;
    border-radius: 6px;
    background: rgba(76, 217, 100, 0.12);
    white-space: nowrap;
  }

  .mode-badge.disabled {
    color: #ff5555;
    background: rgba(255, 85, 85, 0.12);
  }

  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    cursor: pointer;
    user-select: none;
    transition: opacity 0.2s;
  }

  .toggle-info {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .toggle-title {
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 500;
    color: var(--settings-text-primary, var(--text-primary));
  }

  .toggle-desc {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--settings-text-secondary, var(--text-secondary));
  }

  .section-header {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
  }

  h2 {
    margin: 0;
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 600;
    color: var(--settings-text-muted);
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }

  .link-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    cursor: pointer;
    user-select: none;
    transition: opacity 0.2s;
  }

  .link-row:active {
    opacity: 0.7;
  }
</style>
