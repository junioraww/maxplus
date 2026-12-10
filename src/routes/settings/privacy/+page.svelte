<script>
  import { onMount } from "svelte";
  import SettingsPageWrapper from "$components/settings/SettingsPageWrapper.svelte";
  import Switch from "$components/common/Switch.svelte";
  import PrivacySelectSheet from "$components/settings/PrivacySelectSheet.svelte";
  import PrivacyBlacklistSheet from "$components/settings/PrivacyBlacklistSheet.svelte";
  import { openConfirmModal, openSettingsPage } from "$lib/stores/session";
  import { openSheet } from "$lib/services/layerManager";
  import { page } from "$app/stores";
  import {
    privacyConfig,
    blockedContacts,
    updatePrivacySetting,
    fetchBlockedContacts,
    loadPrivacySettings,
  } from "$lib/stores/privacySettings";

  export let isTab = false;
  export let onClose = null;

  $: from = $page.url.searchParams.get("from") || "/?card=settings";

  onMount(() => {
    loadPrivacySettings();
    fetchBlockedContacts();
  });

  const ACCESS_LABELS = {
    ALL: "Все",
    CONTACTS: "Мои контакты",
    NOBODY: "Никто",
    _NONE_: "Никто",
    NONE: "Никто",
  };

  const TTL_LABELS = {
    "1M": "1 месяц",
    "3M": "3 месяца",
    "6M": "6 месяцев",
    "1Y": "1 год",
  };

  async function openSelectModal({ title, description, key, options, currentValue }) {
    const value = await openSheet(PrivacySelectSheet, {
      title,
      description,
      options,
      selected: currentValue,
    });
    if (value !== null && value !== undefined) {
      try {
        await updatePrivacySetting(key, value);
      } catch (_) {}
    }
  }

  async function handleHiddenClick() {
    if (!$privacyConfig.hidden) {
      const confirmed = await openConfirmModal({
        title: "Скрыть статус «В сети»?",
        message:
          "Если вы скроете время своей активности, вы также не сможете видеть точное время захода других пользователей — вместо него будет отображаться «Был(а) недавно».",
        confirmText: "Скрыть",
        cancelText: "Отмена",
        isDangerous: false,
      });
      if (confirmed) {
        try {
          await updatePrivacySetting("HIDDEN", true);
        } catch (_) {}
      }
    } else {
      updatePrivacySetting("HIDDEN", false);
    }
  }

</script>

<SettingsPageWrapper title="Безопасность" {from} {isTab} {onClose}>
  {#if isTab}
    <header class="tab-header">
      <h1>Безопасность</h1>
    </header>
  {/if}

  <div class="content-container">
    <div class="settings-card">
      <div class="menu-row" on:click={() => openSettingsPage("two_factor")}>
        <div class="row-info">
          <span class="row-title">Облачный пароль</span>
          <span class="row-desc">Дополнительная защита аккаунта паролем</span>
        </div>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--settings-icon-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="9 18 15 12 9 6" />
        </svg>
      </div>
    </div>
    <div class="section-header">
      <h2>Кто видит мои данные</h2>
    </div>

    <div class="settings-card">
      <div
        class="menu-row"
        on:click={() =>
          openSelectModal({
            title: "Номер телефона",
            description: "Кто может видеть ваш номер телефона в профиле",
            key: "PHONE_NUMBER_PRIVACY",
            options: [
              { value: "ALL", label: "Все" },
              { value: "CONTACTS", label: "Мои контакты" },
              { value: "NOBODY", label: "Никто" },
            ],
            currentValue: $privacyConfig.phoneNumberPrivacy,
          })}
      >
        <div class="row-info">
          <span class="row-title">Номер телефона</span>
          <span class="row-desc">Отображение номера в профиле</span>
        </div>
        <div class="mode-badge">
          {ACCESS_LABELS[$privacyConfig.phoneNumberPrivacy] || $privacyConfig.phoneNumberPrivacy}
        </div>
      </div>

      <div class="card-divider"></div>

      <div
        class="menu-row"
        on:click={() =>
          openSelectModal({
            title: "Поиск по номеру",
            description: "Кто сможет найти ваш аккаунт по номеру телефона",
            key: "SEARCH_BY_PHONE",
            options: [
              { value: "ALL", label: "Все" },
              { value: "CONTACTS", label: "Мои контакты" },
            ],
            currentValue: $privacyConfig.searchByPhone,
          })}
      >
        <div class="row-info">
          <span class="row-title">Поиск по номеру</span>
          <span class="row-desc">Кто находит вас через поиск контактов</span>
        </div>
        <div class="mode-badge">
          {ACCESS_LABELS[$privacyConfig.searchByPhone] || $privacyConfig.searchByPhone}
        </div>
      </div>

      <div class="card-divider"></div>

      <div class="menu-row" on:click={handleHiddenClick}>
        <div class="row-info">
          <span class="row-title">Время захода и статус «В сети»</span>
          <span class="row-desc">Скрыть точное время последней активности</span>
        </div>
        <div class="mode-badge" class:disabled={$privacyConfig.hidden}>
          {$privacyConfig.hidden ? "Скрыт ото всех" : "Виден контактам"}
        </div>
      </div>
    </div>

    <div class="section-header">
      <h2>Связь и приглашения</h2>
    </div>

    <div class="settings-card">
      <div
        class="menu-row"
        on:click={() =>
          openSelectModal({
            title: "Входящие звонки",
            description: "Кто может звонить вам через Max",
            key: "INCOMING_CALL",
            options: [
              { value: "ALL", label: "Все" },
              { value: "CONTACTS", label: "Мои контакты" },
              { value: "NOBODY", label: "Никто" },
            ],
            currentValue: $privacyConfig.incomingCall,
          })}
      >
        <div class="row-info">
          <span class="row-title">Входящие звонки</span>
          <span class="row-desc">Разрешить звонки от собеседников</span>
        </div>
        <div class="mode-badge">
          {ACCESS_LABELS[$privacyConfig.incomingCall] || $privacyConfig.incomingCall}
        </div>
      </div>

      <div class="card-divider"></div>

      <div
        class="menu-row"
        on:click={() =>
          openSelectModal({
            title: "Приглашения в группы и каналы",
            description: "Кто может добавлять вас в новые группы",
            key: "CHATS_INVITE",
            options: [
              { value: "ALL", label: "Все" },
              { value: "CONTACTS", label: "Мои контакты" },
              { value: "NOBODY", label: "Никто" },
            ],
            currentValue: $privacyConfig.chatsInvite,
          })}
      >
        <div class="row-info">
          <span class="row-title">Приглашения в чаты</span>
          <span class="row-desc">Добавление вас в публичные и приватные группы</span>
        </div>
        <div class="mode-badge">
          {ACCESS_LABELS[$privacyConfig.chatsInvite] || $privacyConfig.chatsInvite}
        </div>
      </div>
    </div>

    <div class="section-header">
      <h2>Сообщения и защита</h2>
    </div>

    <div class="settings-card">
      <div
        class="toggle-row"
        on:click={() => updatePrivacySetting("SHOW_READ_MARK", !$privacyConfig.showReadMark)}
      >
        <div class="toggle-info">
          <span class="toggle-title">Отчёты о прочтении</span>
          <span class="toggle-desc">Передавать и отображать глобальные отметки прочтения</span>
        </div>
        <Switch checked={$privacyConfig.showReadMark} ariaLabel="Отчёты о прочтении" />
      </div>

      <div class="card-divider"></div>

      <div
        class="toggle-row"
        on:click={() => updatePrivacySetting("CONTENT_LEVEL_ACCESS", !$privacyConfig.contentLevelAccess)}
      >
        <div class="toggle-info">
          <span class="toggle-title">Фильтрация небезопасного контента</span>
          <span class="toggle-desc">Скрывать потенциально чувствительные или взрослые материалы</span>
        </div>
        <Switch checked={$privacyConfig.contentLevelAccess} ariaLabel="Фильтрация небезопасного контента" />
      </div>

      <div class="card-divider"></div>

      <div
        class="toggle-row"
        on:click={() => updatePrivacySetting("UNSAFE_FILES", !$privacyConfig.unsafeFiles)}
      >
        <div class="toggle-info">
          <span class="toggle-title">Предупреждать о подозрительных файлах</span>
          <span class="toggle-desc">Показывать запрос подтверждения при открытии неизвестных форматов</span>
        </div>
        <Switch checked={$privacyConfig.unsafeFiles} ariaLabel="Предупреждать о подозрительных файлах" />
      </div>

      <div class="card-divider"></div>

      <div
        class="toggle-row"
        on:click={() =>
          updatePrivacySetting(
            "AUDIO_TRANSCRIPTION_ENABLED",
            !$privacyConfig.audioTranscriptionEnabled
          )}
      >
        <div class="toggle-info">
          <span class="toggle-title">Расшифровка голосовых сообщений</span>
          <span class="toggle-desc">Автоматическое распознавание речи на сервере</span>
        </div>
        <Switch checked={$privacyConfig.audioTranscriptionEnabled} ariaLabel="Расшифровка голосовых сообщений" />
      </div>

      <div class="card-divider"></div>

      <div
        class="toggle-row"
        on:click={() =>
          updatePrivacySetting(
            "STICKERS_SUGGEST",
            $privacyConfig.stickersSuggest === "ON" ? "OFF" : "ON"
          )}
      >
        <div class="toggle-info">
          <span class="toggle-title">Подсказки стикеров</span>
          <span class="toggle-desc">Предлагать подходящие стикеры при вводе эмодзи</span>
        </div>
        <Switch checked={$privacyConfig.stickersSuggest === "ON"} ariaLabel="Подсказки стикеров" />
      </div>
    </div>

    <div class="section-header">
      <h2>Чёрный список</h2>
    </div>

    <div class="settings-card">
      <div class="menu-row" on:click={() => openSheet(PrivacyBlacklistSheet)}>
        <div class="row-info">
          <span class="row-title">Заблокированные пользователи</span>
          <span class="row-desc">
            {$blockedContacts.length === 0
              ? "Список пуст"
              : `${$blockedContacts.length} заблокировано`}
          </span>
        </div>
        <div class="mode-badge neutral">
          {$blockedContacts.length}
        </div>
      </div>
    </div>

    <div class="section-header">
      <h2>Удаление аккаунта</h2>
    </div>

    <div class="settings-card">
      <div
        class="menu-row"
        on:click={() =>
          openSelectModal({
            title: "Удаление при неактивности",
            description: "Если вы не будете заходить в приложение в течение этого срока, аккаунт и история сообщений будут удалены",
            key: "INACTIVE_TTL",
            options: [
              { value: "1M", label: "1 месяц" },
              { value: "3M", label: "3 месяца" },
              { value: "6M", label: "6 месяцев" },
              { value: "1Y", label: "1 год" },
            ],
            currentValue: $privacyConfig.inactiveTtl,
          })}
      >
        <div class="row-info">
          <span class="row-title">Если я не захожу</span>
          <span class="row-desc">Период отсутствия до автоматической очистки</span>
        </div>
        <div class="mode-badge">
          {TTL_LABELS[$privacyConfig.inactiveTtl] || $privacyConfig.inactiveTtl}
        </div>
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
    gap: 14px;
  }

  .section-header h2 {
    font-family: var(--settings-font-title, var(--font-family-title));
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    color: var(--settings-text-muted);
    text-transform: uppercase;
    letter-spacing: 0.2px;
    margin: 4px 0 0 16px;
  }

  .settings-card {
    background: var(--settings-card-bg, #17181c);
    border-radius: var(--settings-card-radius, 16px);
    padding: 14px 16px;
  }

  .card-divider {
    height: 1px;
    background: var(--settings-separator);
    margin: 12px 0;
  }

  .menu-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    cursor: pointer;
    user-select: none;
    transition: opacity 0.15s;
  }

  .menu-row:hover {
    opacity: 0.9;
  }

  .row-info {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .row-title {
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 400;
    color: var(--settings-text-primary);
  }

  .row-desc {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--settings-text-muted);
  }

  .mode-badge {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    color: #4cd964;
    padding: 4px 10px;
    border-radius: 6px;
    background: rgba(76, 217, 100, 0.12);
    white-space: nowrap;
  }

  .mode-badge.disabled {
    color: #ff9f0a;
    background: rgba(255, 159, 10, 0.12);
  }

  .mode-badge.neutral {
    color: #0ea5e9;
    background: rgba(14, 165, 233, 0.12);
  }

  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    cursor: pointer;
    user-select: none;
  }

  .toggle-info {
    display: flex;
    flex-direction: column;
    gap: 3px;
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

</style>
