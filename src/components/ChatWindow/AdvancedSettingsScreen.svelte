<script>
  import { onMount } from "svelte";
  import Switch from "$components/common/Switch.svelte";
  import { getChat, getChatSettings } from "$lib/stores/messages";
  import API, { currentUser } from "$lib/stores/api";
  import { registerBackHandler } from "$lib/utils/backButton";
  import { switchEnc } from "$components/ChatWindow/e2e";
  import { HANDSHAKE_MODES, resolveHandshakeMode } from "$lib/crypto/transports";
  import { openSheet } from "$lib/services/layerManager";
  import { openSettingsPage } from "$lib/stores/session";
  import { showAlert } from "$lib/utils/alert";
  import QrExchangeModal from "$components/ChatWindow/QrExchangeModal.svelte";
  import CryptoSlotsSheet from "$components/ChatWindow/CryptoSlotsSheet.svelte";
  import PluginMountSlot from "$components/plugins/PluginMountSlot.svelte";
  import { getMountStore } from "$lib/plugins/mount-registry";
  import {
    CryptoPluginRegistry,
    obfuscatorsStore,
    ciphersStore,
  } from "$lib/crypto/plugins";
  import {
    resolveChatCryptoConfig,
  } from "$lib/crypto/messages";
  import { ensureBuiltinCryptoPlugins } from "$lib/crypto/builtinPlugins";

  const pluginEncryptionMounts = getMountStore("advanced-settings:encryption");
  const pluginObfuscationMounts = getMountStore("advanced-settings:obfuscation");

  ensureBuiltinCryptoPlugins();

  export let chat = null;
  export let userId = null;
  export let close = null;
  export let onClose = null;
  export let setBackHandler = null;

  $: effectiveChatId = (() => {
    if (chat?.id != null) return chat.id;
    if (userId != null && $currentUser != null) {
      try {
        return Number(BigInt(userId) ^ BigInt($currentUser));
      } catch (e) {}
    }
    return undefined;
  })();

  $: chatSettings = effectiveChatId != null ? getChatSettings(effectiveChatId) : null;

  let showPassword = false;
  let copyToast = false;
  let toastText = "";
  let toastTimer = null;

  function showNotification(text) {
    toastText = text;
    copyToast = true;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      copyToast = false;
    }, 2000);
  }

  function handleBack() {
    if (typeof close === "function") {
      close();
    } else if (typeof onClose === "function") {
      onClose();
    } else if (typeof window !== "undefined") {
      history.back();
    }
    return false;
  }

  $: if (setBackHandler) {
    setBackHandler(handleBack);
  }

  let unregisterBack = null;
  onMount(() => {
    CryptoPluginRegistry.loadUiPrefs().catch(() => {});
    if (!setBackHandler) {
      unregisterBack = registerBackHandler(handleBack);
    }
    return () => {
      if (unregisterBack) unregisterBack();
      if (toastTimer) clearTimeout(toastTimer);
    };
  });

  function openCryptoSlotsSheet() {
    openSheet(CryptoSlotsSheet, {}, {
      dim: true,
      dimOpacity: 0.6,
      canSwipe: true,
    });
  }

  let switchingEnc = false;

  function openQrExchangeSheet() {
    const targetChat = getTargetChat();
    if (!targetChat || !chatSettings) return;
    openSheet(QrExchangeModal, {
      chat: targetChat,
      chatSettings,
      onActivated: () => showNotification("Секретный чат активирован по QR"),
    });
  }

  function getTargetChat() {
    return (
      chat ||
      (effectiveChatId != null
        ? getChat(effectiveChatId)?.getInfo?.() || { id: effectiveChatId, type: "DIALOG" }
        : null)
    );
  }

  function setHandshakeTransport(modeId) {
    if (!$chatSettings) return;
    $chatSettings.handshake_transport = modeId;
    const found = HANDSHAKE_MODES.find((m) => m.id === modeId);
    if (found) showNotification(`Обмен ключами: ${found.label}`);
  }

  async function triggerSwitchEnc() {
    if (!$chatSettings || switchingEnc) return;
    const targetChat = getTargetChat();
    if (!targetChat) return;

    const wasEnc = Boolean(
      $chatSettings?.session?.shared_secret ||
        $chatSettings?.session?.fingerprint ||
        $chatSettings?.keys?.current
    );

    switchingEnc = true;
    try {
      const ok = await switchEnc(targetChat, chatSettings, null);
      if (ok) {
        showNotification(wasEnc ? "Шифрование отключено" : "Запрос на новую сессию отправлен");
      }
    } finally {
      switchingEnc = false;
    }
  }

  function copyFingerprint() {
    if (!$chatSettings?.session?.fingerprint) return;
    navigator.clipboard.writeText($chatSettings.session.fingerprint);
    showNotification("Отпечаток ключа скопирован");
  }

  function onPasswordInput(e) {
    if (!$chatSettings) return;
    const pwd = e.target.value;
    if (pwd.length && !$chatSettings.obfuscation && !$chatSettings.obfs) {
      const fallbackObf = CryptoPluginRegistry.hasObfuscator("ru")
        ? "ru"
        : (CryptoPluginRegistry.listObfuscators({ includeNone: false })[0]?.id || "none");
      $chatSettings.obfuscation = fallbackObf;
      $chatSettings.obfs = fallbackObf;
    }
    $chatSettings.password = pwd;
  }

  $: cryptoConfig = ($obfuscatorsStore, $ciphersStore, resolveChatCryptoConfig($chatSettings));
  $: activeObf = cryptoConfig.obf;
  $: activeCipher = cryptoConfig.cipherId;
  $: visibleObfuscators = $obfuscatorsStore.filter((o) => !o.hidden || o.id === activeObf);
  $: visibleCiphers = $ciphersStore.filter((c) => !c.hidden || c.id === activeCipher);

  async function setObfuscation(item) {
    if (!$chatSettings || !item) return;
    const val = typeof item === "string" ? item : item.id;
    const meta = typeof item === "string" ? CryptoPluginRegistry.getObfuscatorMeta(val) : item;
    if (typeof meta?.beforeSelect === "function") {
      const ok = await meta.beforeSelect({
        showAlert,
        openSettingsPage,
        chatId: effectiveChatId,
      });
      if (ok === false) return;
    }
    $chatSettings.obfuscation = val;
    $chatSettings.obfs = val;
  }

  async function setCipher(item) {
    if (!$chatSettings || !item) return;
    const val = typeof item === "string" ? item : item.id;
    const meta = typeof item === "string" ? CryptoPluginRegistry.getCipherMeta(val) : item;
    if (typeof meta?.beforeSelect === "function") {
      const ok = await meta.beforeSelect({
        showAlert,
        openSettingsPage,
        chatId: effectiveChatId,
      });
      if (ok === false) return;
    }
    $chatSettings.cipher = val;
  }

  function swapReader() {
    if (!$chatSettings) return;
    $chatSettings.reader = !$chatSettings.reader;
  }

</script>

<div class="advanced-settings-screen">
  <header class="advanced-topbar">
    <button type="button" class="btn-topbar-back" on:click={handleBack} aria-label="Назад">
      <span class="mask-icon" style="-webkit-mask-image: url('/icons/arrow-left.svg'); mask-image: url('/icons/arrow-left.svg'); width: 22px; height: 22px;"></span>
    </button>
    <div class="topbar-title-wrap">
      <h1 class="topbar-title">Настройки шифрования</h1>
      {#if chat?.title}
        <span class="topbar-subtitle">{chat.title}</span>
      {/if}
    </div>
  </header>

  <div class="advanced-content-scroll">
    <div class="advanced-cards-list">
      <div class="advanced-card">
        <div class="advanced-card-caption">Шифрование</div>

        {#if chat?.type === "DIALOG"}
          <div class="advanced-item-row">
            <div class="advanced-item-icon">
              <span class="mask-icon" style="-webkit-mask-image: url('/icons/shield.svg'); mask-image: url('/icons/shield.svg'); width: 22px; height: 22px;"></span>
            </div>
            <div class="advanced-item-content">
              <div class="advanced-item-title">Сквозное шифрование (E2E)</div>
              <div class="advanced-item-subtitle">
                {#if $chatSettings?.session?.shared_secret || $chatSettings?.session?.fingerprint || $chatSettings?.keys?.current}
                  <span class="status-badge success">Активно</span>
                {:else if $chatSettings?.pending}
                  <span class="status-badge warning">Запрос отправлен</span>
                {:else}
                  <span class="status-badge muted">Отключено</span>
                {/if}
              </div>
            </div>
            <button
              type="button"
              class="advanced-pill-btn"
              class:danger={$chatSettings?.session?.shared_secret || $chatSettings?.session?.fingerprint || $chatSettings?.keys?.current}
              disabled={switchingEnc}
              on:click={triggerSwitchEnc}
            >
              {!($chatSettings?.session?.shared_secret || $chatSettings?.session?.fingerprint || $chatSettings?.keys?.current) ? "Новая сессия" : "Отключить"}
            </button>
          </div>

          {#if $chatSettings?.session?.fingerprint}
            <div class="advanced-item-row clickable" on:click={copyFingerprint}>
              <div class="advanced-item-icon">
                <span class="mask-icon" style="-webkit-mask-image: url('/icons/lock.svg'); mask-image: url('/icons/lock.svg'); width: 22px; height: 22px;"></span>
              </div>
              <div class="advanced-item-content">
                <div class="advanced-item-title">Отпечаток сессии</div>
                <div class="fingerprint-emojis">
                  {$chatSettings.session.fingerprint}
                </div>
              </div>
              <button type="button" class="btn-copy" title="Скопировать" aria-label="Скопировать отпечаток">
                <span class="mask-icon" style="-webkit-mask-image: url('/icons/copy.svg'); mask-image: url('/icons/copy.svg'); width: 18px; height: 18px;"></span>
              </button>
            </div>
          {/if}
        {/if}

        <!-- Symmetric XOR password -->
        <div class="advanced-input-item">
          <div class="advanced-item-icon">
            <span class="mask-icon" style="-webkit-mask-image: url('/icons/lock.svg'); mask-image: url('/icons/lock.svg'); width: 22px; height: 22px;"></span>
          </div>
          <input
            type={showPassword ? "text" : "password"}
            value={$chatSettings?.password || ""}
            on:input={onPasswordInput}
            class="advanced-input-field"
            placeholder="Симметричный ключ (XOR пароль)"
          />
          <button
            type="button"
            class="btn-eye"
            on:click={() => (showPassword = !showPassword)}
            aria-label="Показать пароль"
          >
            <span class="mask-icon" style="-webkit-mask-image: url('/icons/stories/eye.svg'); mask-image: url('/icons/stories/eye.svg'); width: 18px; height: 18px;"></span>
          </button>
        </div>

        {#if visibleCiphers.length > 1 || cryptoConfig.cipherMissing}
          <div class="advanced-subcaption">Алгоритм шифрования</div>
          {#if cryptoConfig.cipherMissing}
            <div class="missing-codec-banner">
              <span>Выбранный алгоритм «{activeCipher}» недоступен (плагин отключен или удалён).</span>
              <button type="button" class="missing-reset-btn" on:click={() => setCipher("v1")}>Сбросить</button>
            </div>
          {/if}
          <div class="advanced-segmented-row wrap-grid">
            {#each visibleCiphers as c (c.id)}
              <button
                type="button"
                class="seg-btn"
                class:active={activeCipher === c.id}
                title={c.description || c.label}
                on:click={() => setCipher(c)}
              >
                <span>{c.label}</span>
              </button>
            {/each}
          </div>
        {/if}

        {#each $pluginEncryptionMounts as item (item.id)}
          <PluginMountSlot {item} context={{ chat: getTargetChat(), chatId: effectiveChatId, chatSettings: $chatSettings }} />
        {/each}
      </div>

      <div class="advanced-card">
        <div class="advanced-card-header-row">
          <div class="advanced-card-caption">Маскировка сообщений</div>
          <button type="button" class="slots-manage-btn" on:click={openCryptoSlotsSheet}>
            Настроить слоты
          </button>
        </div>
        {#if cryptoConfig.obfMissing}
          <div class="missing-codec-banner">
            <span>Выбранная маскировка «{activeObf}» недоступна (плагин отключен или удалён).</span>
            <button type="button" class="missing-reset-btn" on:click={() => setObfuscation("ru")}>Сбросить на Русский</button>
          </div>
        {/if}
        <div class="advanced-segmented-row wrap-grid">
          {#each visibleObfuscators as obfItem (obfItem.id)}
            <button
              type="button"
              class="seg-btn"
              class:active={activeObf === obfItem.id}
              title={obfItem.description || obfItem.label}
              on:click={() => setObfuscation(obfItem)}
            >
              <span>{obfItem.label}</span>
            </button>
          {/each}
          {#each $pluginObfuscationMounts as item (item.id)}
            <PluginMountSlot
              {item}
              context={{ chat: getTargetChat(), chatId: effectiveChatId, chatSettings: $chatSettings }}
              className="plugin-obf-slot"
            />
          {/each}
        </div>
      </div>

      {#if chat?.type === "DIALOG"}
        <div class="advanced-card">
          <div class="advanced-card-caption">Способ обмена ключами</div>
          <div class="advanced-segmented-row transport-grid">
            {#each HANDSHAKE_MODES as mode (mode.id)}
              <button
                type="button"
                class="seg-btn"
                class:active={resolveHandshakeMode($chatSettings) === mode.id}
                on:click={() => setHandshakeTransport(mode.id)}
                title={mode.hint}
              >
                <span>{mode.label}</span>
              </button>
            {/each}
          </div>

          <div class="advanced-item-row clickable" on:click={openQrExchangeSheet}>
            <div class="advanced-item-icon">
              <span class="mask-icon" style="-webkit-mask-image: url('/icons/qr.svg'); mask-image: url('/icons/qr.svg'); width: 22px; height: 22px;"></span>
            </div>
            <div class="advanced-item-content">
              <div class="advanced-item-title">Обмен по QR-коду</div>
              <div class="advanced-item-subtitle">Локальный обмен без отправки ключей на сервер</div>
            </div>
            <span class="advanced-pill-btn">Открыть</span>
          </div>
        </div>
      {/if}

      <div class="advanced-card">
        <div class="advanced-card-caption">Другие настройки Max+</div>

        <div class="advanced-item-row clickable" on:click={swapReader}>
          <div class="advanced-item-icon">
            <span class="mask-icon" style="-webkit-mask-image: url('/icons/stories/eye.svg'); mask-image: url('/icons/stories/eye.svg'); width: 22px; height: 22px;"></span>
          </div>
          <div class="advanced-item-content">
            <div class="advanced-item-title">Отчеты о прочтении</div>
            <div class="advanced-item-subtitle">Отправлять статус «прочитано» собеседнику</div>
          </div>
          <Switch checked={Boolean($chatSettings?.reader)} ariaLabel="Отчеты о прочтении" />
        </div>
      </div>
    </div>
  </div>

  {#if copyToast}
    <div class="advanced-toast">
      <span>{toastText}</span>
    </div>
  {/if}
</div>

<style>
  .advanced-settings-screen {
    position: relative;
    width: 100%;
    height: 100%;
    background: var(--bg-app);
    color: var(--text-primary);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .advanced-topbar {
    height: calc(var(--settings-topbar-height, 56px) + var(--safe-top, 0px));
    min-height: calc(var(--settings-topbar-height, 56px) + var(--safe-top, 0px));
    display: flex;
    align-items: center;
    padding: var(--safe-top, 0px) 16px 0;
    gap: 12px;
    background: var(--bg-topbar, var(--bg-surface));
    border-bottom: 1px solid var(--border-subtle);
    z-index: var(--z-header, 4);
    box-sizing: border-box;
  }

  .btn-topbar-back {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--icon-primary, var(--text-primary));
    cursor: pointer;
    transition: background 0.15s;
    margin-left: -6px;
  }

  .btn-topbar-back:hover {
    background: var(--bg-hover);
  }

  .topbar-title-wrap {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .topbar-title {
    margin: 0;
    font-size: var(--font-size-toolbar, 18px);
    font-weight: 600;
    line-height: 1.2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .topbar-subtitle {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-secondary, #8e8e93);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .advanced-content-scroll {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 16px 12px 32px 12px;
    -webkit-overflow-scrolling: touch;
  }

  .advanced-cards-list {
    display: flex;
    flex-direction: column;
    gap: 16px;
    max-width: 600px;
    margin: 0 auto;
    width: 100%;
  }

  .advanced-card {
    background: var(--bg-surface, #1e1e1e);
    border-radius: 14px;
    padding: 12px 0;
    display: flex;
    flex-direction: column;
  }

  /* Indented blue caption strictly aligned directly above row text (to the right of icon) */
  .advanced-card-caption {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 600;
    color: var(--accent-primary);
    text-transform: uppercase;
    letter-spacing: 0.5px;
    padding: 4px 16px 8px 54px;
  }

  .advanced-item-row {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 12px 16px;
    min-height: 52px;
    box-sizing: border-box;
    transition: background 0.15s;
  }

  .advanced-item-row.clickable {
    cursor: pointer;
  }

  .advanced-item-row.clickable:hover {
    background: var(--bg-hover);
  }

  .advanced-item-icon {
    width: 22px;
    height: 22px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--icon-secondary);
    flex-shrink: 0;
  }

  .advanced-item-content {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: hidden;
  }

  .advanced-item-title {
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 500;
    color: var(--text-primary);
  }

  .advanced-item-subtitle {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--text-secondary);
  }

  .status-badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 500;
  }

  .status-badge.success {
    background: var(--status-success-subtle);
    color: var(--status-success);
  }

  .status-badge.warning {
    background: var(--status-warning-subtle);
    color: var(--status-warning);
  }

  .status-badge.muted {
    background: var(--bg-pill);
    color: var(--text-muted);
  }

  .advanced-pill-btn {
    padding: 6px 14px;
    border-radius: 18px;
    border: none;
    background: var(--accent-primary);
    color: var(--accent-contrast, #ffffff);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    cursor: pointer;
    transition: opacity 0.15s;
  }

  .advanced-pill-btn:hover {
    opacity: 0.9;
  }

  .advanced-pill-btn.danger {
    background: var(--status-danger);
  }

  .fingerprint-emojis {
    font-size: var(--font-size-headline, 17px);
    letter-spacing: 2px;
    margin-top: 3px;
    word-break: break-all;
  }

  .btn-copy, .btn-eye {
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    color: var(--icon-secondary);
    cursor: pointer;
    border-radius: 50%;
    transition: background 0.15s, color 0.15s;
  }

  .btn-copy:hover, .btn-eye:hover {
    background: var(--bg-hover);
    color: var(--text-primary, #ffffff);
  }

  .advanced-input-item {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 10px 16px;
  }

  .advanced-input-field {
    flex: 1;
    background: var(--bg-input, rgba(255, 255, 255, 0.06));
    border: 1px solid var(--border-light, rgba(255, 255, 255, 0.1));
    border-radius: 8px;
    padding: 8px 12px;
    color: var(--text-primary, #ffffff);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    outline: none;
    transition: border-color 0.15s;
  }

  .advanced-input-field:focus {
    border-color: var(--accent, #0077ff);
  }

  .advanced-segmented-row {
    display: flex;
    gap: 8px;
    padding: 6px 16px 8px 16px;
  }

  .advanced-segmented-row.wrap-grid {
    flex-wrap: wrap;
  }

  .advanced-segmented-row.wrap-grid .seg-btn,
  .advanced-segmented-row.wrap-grid :global(.plugin-obf-slot) {
    flex: 1 1 calc(33.333% - 8px);
    min-width: 84px;
  }

  .advanced-segmented-row.wrap-grid :global(.plugin-obf-slot) {
    display: flex;
  }

  .advanced-segmented-row.wrap-grid :global(.plugin-obf-slot > *) {
    flex: 1;
    width: 100%;
  }

  .advanced-segmented-row.transport-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .advanced-card-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-right: 12px;
  }

  .slots-manage-btn {
    background: transparent;
    border: none;
    color: var(--accent-primary);
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 500;
    cursor: pointer;
    padding: 4px 8px;
    border-radius: 8px;
  }

  .slots-manage-btn:hover {
    background: var(--bg-hover);
  }

  .advanced-subcaption {
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 500;
    color: var(--text-secondary);
    padding: 6px 16px 2px 16px;
  }

  .missing-codec-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 4px 16px 6px 16px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--status-warning-subtle);
    color: var(--status-warning);
    font-size: var(--font-size-caption-dynamic, 12px);
  }

  .missing-reset-btn {
    flex-shrink: 0;
    border: 1px solid var(--status-warning);
    background: transparent;
    color: var(--status-warning);
    border-radius: 6px;
    padding: 3px 8px;
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
    cursor: pointer;
  }

  .seg-btn {
    flex: 1;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--border-light, rgba(255, 255, 255, 0.1));
    background: transparent;
    color: var(--text-secondary, #8e8e93);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s;
    text-align: center;
  }

  .seg-btn.active {
    background: var(--accent, #0077ff);
    color: #ffffff;
    border-color: var(--accent, #0077ff);
  }

  .advanced-toast {
    position: absolute;
    bottom: 24px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(0, 0, 0, 0.85);
    color: #ffffff;
    padding: 10px 20px;
    border-radius: 20px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    z-index: var(--z-toast, 120);
    animation: toastIn 0.2s cubic-bezier(0.1, 0.9, 0.2, 1);
  }

  @keyframes toastIn {
    from {
      opacity: 0;
      transform: translate(-50%, 10px);
    }
    to {
      opacity: 1;
      transform: translate(-50%, 0);
    }
  }

  .mask-icon {
    display: inline-block;
    background-color: currentColor;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-position: center;
    mask-position: center;
  }
</style>
