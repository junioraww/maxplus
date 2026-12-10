<script>
  import { onMount } from "svelte";
  import { page } from "$app/stores";
  import SettingsPageWrapper from "$components/settings/SettingsPageWrapper.svelte";
  import Switch from "$components/common/Switch.svelte";
  import {
    proxyConfig,
    proxyLoading,
    loadProxyConfig,
    saveProxyConfig,
    testProxy,
    vpnStatus,
    checkVpn,
    toggleVpnBypass,
    DEFAULT_BYPASS_HOSTS,
    sanitizeBypassHosts,
  } from "$lib/stores/proxySettings";

  export let isTab = false;
  export let onClose = null;

  $: from = $page.url.searchParams.get("from") || "/?card=settings";

  let activeScope = "account";
  let accountId = null;
  let proxyMode = "inherit";
  let proxyType = "none";
  let host = "";
  let port = 1080;
  let username = "";
  let password = "";
  let bypassHosts = [...DEFAULT_BYPASS_HOSTS];
  let newBypassInput = "";
  let vpnBypassEnabled = false;
  let proxyWebapps = true;
  let proxyCalls = true;

  let testRunning = false;
  let testResult = null;

  function applyLoadedConfig(cfg) {
    activeScope = cfg.scope || (cfg.account_id ? "account" : "global");
    accountId = cfg.account_id ?? null;
    proxyMode = cfg.mode || "inherit";
    proxyType =
      proxyMode === "custom"
        ? (cfg.proxy_type && cfg.proxy_type !== "none" ? cfg.proxy_type : "socks5")
        : "none";
    host = cfg.host || "";
    port = cfg.port || 1080;
    username = cfg.username || "";
    password = cfg.password || "";
    bypassHosts = cfg.bypass_hosts?.length ? [...cfg.bypass_hosts] : [...DEFAULT_BYPASS_HOSTS];
    vpnBypassEnabled = Boolean(cfg.vpn_bypass_enabled);
    proxyWebapps = cfg.proxy_webapps !== false;
    proxyCalls = cfg.proxy_calls !== false;
    testResult = null;
  }

  function isEssential(h) {
    const lower = (h || "").toLowerCase();
    return lower === "localhost" || lower === "127.0.0.1";
  }

  function addBypassHost() {
    const trimmed = newBypassInput.trim();
    if (!trimmed) return;
    if (!bypassHosts.some(h => h.toLowerCase() === trimmed.toLowerCase())) {
      bypassHosts = [...bypassHosts, trimmed];
    }
    newBypassInput = "";
  }

  function removeBypassHost(index) {
    const item = bypassHosts[index];
    if (isEssential(item)) return;
    bypassHosts = bypassHosts.filter((_, i) => i !== index);
  }

  function resetBypassHosts() {
    bypassHosts = [...DEFAULT_BYPASS_HOSTS];
  }

  $: isAndroid = $vpnStatus?.vpn_bypass_supported;

  $: effectiveSaved = $proxyConfig?.effective || {};
  $: globalSaved = $proxyConfig?.global_proxy || {};

  $: currentSavedActive = Boolean(
    activeScope === "global"
      ? (globalSaved.active)
      : (effectiveSaved.active)
  );

  $: currentSavedStatusLabel =
    activeScope === "account" && $proxyConfig?.mode === "inherit"
      ? (globalSaved.active
          ? `Общий прокси (${globalSaved.proxy_type === "socks5" ? "SOCKS5" : "HTTP(S)"})`
          : "Общий (прямое подключение)")
      : activeScope === "account" && $proxyConfig?.mode === "direct"
        ? "Прямое подключение (для аккаунта)"
        : currentSavedActive
          ? (effectiveSaved.proxy_type === "socks5" ? "SOCKS5 активен" : "HTTP(S) активен")
          : "Прокси выключен";

  $: canEditProxyFields = proxyMode === "custom" && proxyType !== "none";

  onMount(async () => {
    const cfg = await loadProxyConfig();
    await checkVpn();
    applyLoadedConfig(cfg);
  });

  async function switchScope(nextScope) {
    if (nextScope === activeScope) return;
    const cfg = await loadProxyConfig(nextScope, accountId);
    applyLoadedConfig(cfg);
  }

  function selectSegment(nextMode, nextType) {
    proxyMode = nextMode;
    proxyType = nextType;
    testResult = null;
  }

  async function handleSave() {
    await saveProxyConfig({
      scope: activeScope,
      account_id: accountId,
      mode: proxyMode,
      proxy_type: proxyMode === "custom" ? proxyType : "none",
      host,
      port: Number(port) || 1080,
      username,
      password,
      bypass_hosts: bypassHosts,
      vpn_bypass_enabled: vpnBypassEnabled,
      proxy_webapps: proxyWebapps,
      proxy_calls: proxyCalls,
    });
    applyLoadedConfig($proxyConfig);
  }

  async function handleTest() {
    testRunning = true;
    testResult = null;
    try {
      testResult = await testProxy({
        mode: proxyMode,
        proxy_type: proxyMode === "custom" ? proxyType : "none",
        host,
        port: Number(port) || 1080,
        username,
        password,
        bypass_hosts: bypassHosts,
      });
    } finally {
      testRunning = false;
    }
  }

  async function toggleBypass() {
    vpnBypassEnabled = !vpnBypassEnabled;
    await toggleVpnBypass(vpnBypassEnabled);
  }
</script>

<SettingsPageWrapper title="Прокси и сеть" {from} {isTab} {onClose}>
  {#if isTab}
    <header class="tab-header">
      <h1>Прокси и сеть</h1>
    </header>
  {/if}

  <div class="content-container">
    {#if accountId}
      <div class="segment-container">
        <button
          type="button"
          class="segment-btn"
          class:active={activeScope === "account"}
          on:click={() => switchScope("account")}
        >
          <span>Текущий аккаунт</span>
        </button>
        <button
          type="button"
          class="segment-btn"
          class:active={activeScope === "global"}
          on:click={() => switchScope("global")}
        >
          <span>Глобальный (по умолчанию)</span>
        </button>
      </div>
    {/if}

    <div class="status-summary-card" class:active-mode={currentSavedActive}>
      <div class="status-dot" class:online={currentSavedActive}></div>
      <div class="status-meta">
        <div class="status-title-row">
          <span class="status-title">{currentSavedStatusLabel}</span>
          <span class="status-badge" class:badge-active={currentSavedActive}>
            {currentSavedActive ? "АКТИВЕН" : "ВЫКЛ"}
          </span>
        </div>
        <div class="status-sub">
          {#if currentSavedActive}
            {(activeScope === "global" ? globalSaved : effectiveSaved).host}:{(activeScope === "global" ? globalSaved : effectiveSaved).port || 1080}
            {#if (activeScope === "global" ? globalSaved : effectiveSaved).bypass_hosts?.length}
              • исключений: {(activeScope === "global" ? globalSaved : effectiveSaved).bypass_hosts.length}
            {/if}
          {:else}
            Прямое подключение
          {/if}
        </div>
      </div>
    </div>

    <div class="section-header">
      <h2>{activeScope === "global" ? "Глобальный прокси-сервер" : "Прокси аккаунта"}</h2>
    </div>

    <div class="settings-card">
      <div class="segment-container">
        {#if activeScope === "account"}
          <button
            type="button"
            class="segment-btn"
            class:active={proxyMode === "inherit"}
            on:click={() => selectSegment("inherit", "none")}
          >
            <span>Общий</span>
            {#if $proxyConfig.mode === "inherit"}
              <span class="active-dot"></span>
            {/if}
          </button>
          <button
            type="button"
            class="segment-btn"
            class:active={proxyMode === "direct"}
            on:click={() => selectSegment("direct", "none")}
          >
            <span>Прямой</span>
            {#if $proxyConfig.mode === "direct"}
              <span class="active-dot"></span>
            {/if}
          </button>
        {:else}
          <button
            type="button"
            class="segment-btn"
            class:active={proxyMode === "direct"}
            on:click={() => selectSegment("direct", "none")}
          >
            <span>Выключен</span>
            {#if !globalSaved.active}
              <span class="active-dot"></span>
            {/if}
          </button>
        {/if}
        <button
          type="button"
          class="segment-btn"
          class:active={proxyMode === "custom" && proxyType === "socks5"}
          on:click={() => selectSegment("custom", "socks5")}
        >
          <span>SOCKS5</span>
          {#if $proxyConfig.mode === "custom" && $proxyConfig.proxy_type === "socks5"}
            <span class="active-dot"></span>
          {/if}
        </button>
        <button
          type="button"
          class="segment-btn"
          class:active={proxyMode === "custom" && proxyType === "http"}
          on:click={() => selectSegment("custom", "http")}
        >
          <span>HTTP(S)</span>
          {#if $proxyConfig.mode === "custom" && $proxyConfig.proxy_type === "http"}
            <span class="active-dot"></span>
          {/if}
        </button>
      </div>

      {#if activeScope === "account" && proxyMode === "inherit"}
        <div class="card-divider"></div>
        <div class="status-sub">
          {#if globalSaved.active}
            Этот аккаунт использует общий прокси: {globalSaved.proxy_type === "socks5" ? "SOCKS5" : "HTTP(S)"} ({globalSaved.host}:{globalSaved.port || 1080})
          {:else}
            Глобальный прокси выключен — аккаунт подключается напрямую
          {/if}
        </div>
        {#if globalSaved.active}
          <div class="card-divider"></div>
          <div class="test-row">
            <button
              type="button"
              class="action-btn secondary"
              disabled={testRunning}
              on:click={handleTest}
            >
              {testRunning ? "Проверка..." : "Проверить общий прокси"}
            </button>
            {#if testResult}
              <div class="test-badge" class:success={testResult.success} class:error={!testResult.success}>
                {#if testResult.success}
                  <span>Подключено ({testResult.latency_ms} мс)</span>
                {:else}
                  <span>Ошибка: {testResult.error || "Сбой соединения"}</span>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      {/if}

      {#if canEditProxyFields}
        <div class="card-divider"></div>

        <div class="form-grid">
          <div class="input-field-group">
            <label for="proxy-host" class="input-label">Хост / IP</label>
            <input
              id="proxy-host"
              type="text"
              class="text-input"
              placeholder="127.0.0.1 или хост"
              bind:value={host}
            />
          </div>

          <div class="input-field-group">
            <label for="proxy-port" class="input-label">Порт</label>
            <input
              id="proxy-port"
              type="number"
              min="1"
              max="65535"
              class="text-input"
              placeholder="1080"
              bind:value={port}
            />
          </div>
        </div>

        <div class="form-grid">
          <div class="input-field-group">
            <label for="proxy-user" class="input-label">Логин (опционально)</label>
            <input
              id="proxy-user"
              type="text"
              class="text-input"
              placeholder="Логин"
              autocomplete="off"
              bind:value={username}
            />
          </div>

          <div class="input-field-group">
            <label for="proxy-pass" class="input-label">Пароль (опционально)</label>
            <input
              id="proxy-pass"
              type="password"
              class="text-input"
              placeholder="••••••••"
              autocomplete="off"
              bind:value={password}
            />
          </div>
        </div>

        <div class="card-divider"></div>

        <div class="bypass-section">
          <div class="bypass-header">
            <div class="bypass-title-col">
              <span class="bypass-title">Исключения (обход прокси)</span>
              <span class="bypass-desc">
                Сайты и IP-адреса, запросы к которым отправляются напрямую без прокси
              </span>
            </div>
            <button
              type="button"
              class="bypass-reset-btn"
              title="Восстановить список по умолчанию"
              on:click={resetBypassHosts}
            >
              Сбросить
            </button>
          </div>

          <div class="bypass-tags-container">
            {#each bypassHosts as bHost, idx}
              <div class="bypass-chip" class:essential={isEssential(bHost)}>
                <span class="bypass-chip-text">{bHost}</span>
                {#if isEssential(bHost)}
                  <img src="/icons/lock.svg" alt="" width="12" height="12" class="theme-icon bypass-chip-lock" title="Обязательный системный адрес" />
                {:else}
                  <button
                    type="button"
                    class="bypass-chip-remove"
                    title="Удалить"
                    on:click={() => removeBypassHost(idx)}
                  >
                    <img src="/icons/close.svg" alt="Удалить" width="12" height="12" class="theme-icon" />
                  </button>
                {/if}
              </div>
            {/each}
          </div>

          <div class="bypass-input-row">
            <input
              type="text"
              class="text-input bypass-input"
              placeholder="Добавить домен или IP (например: api.example.com)"
              bind:value={newBypassInput}
              on:keydown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addBypassHost();
                }
              }}
            />
            <button
              type="button"
              class="bypass-add-btn"
              disabled={!newBypassInput.trim()}
              on:click={addBypassHost}
            >
              Добавить
            </button>
          </div>
        </div>

        <div class="card-divider"></div>

        <div class="test-row">
          <button
            type="button"
            class="action-btn secondary"
            disabled={testRunning || !host.trim()}
            on:click={handleTest}
          >
            {testRunning ? "Проверка..." : "Проверить подключение"}
          </button>

          {#if testResult}
            <div class="test-badge" class:success={testResult.success} class:error={!testResult.success}>
              {#if testResult.success}
                <span>Подключено ({testResult.latency_ms} мс)</span>
              {:else}
                <span>Ошибка: {testResult.error || "Сбой соединения"}</span>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    </div>

    <div class="section-header">
      <h2>Применение прокси</h2>
    </div>

    <div class="settings-card">
      <div class="toggle-row" on:click={() => (proxyWebapps = !proxyWebapps)}>
        <div class="toggle-info">
          <span class="toggle-title">Прокси для мини-приложений (WebApp)</span>
          <span class="toggle-desc">
            Пропускать HTTP-трафик мини-приложений через активный прокси
          </span>
        </div>
        <Switch bind:checked={proxyWebapps} ariaLabel="Прокси для мини-приложений" />
      </div>

      <div class="toggle-row" style="margin-top: 12px;" on:click={() => (proxyCalls = !proxyCalls)}>
        <div class="toggle-info">
          <span class="toggle-title">Прокси для звонков</span>
          <span class="toggle-desc">
            Проксировать сигналинг (WS2) и медиа-трафик звонков (TURN TCP)
          </span>
        </div>
        <Switch bind:checked={proxyCalls} ariaLabel="Прокси для звонков" />
      </div>
    </div>

    {#if isAndroid}
      <div class="section-header">
        <h2>Обход VPN (для всего приложения)</h2>
      </div>

      <div class="settings-card">
        <div class="toggle-row" on:click={toggleBypass}>
          <div class="toggle-info">
            <span class="toggle-title">Обход VPN</span>
            <span class="toggle-desc">
              Трафик приложения через Wi-Fi или сотовую сеть в обход VPN (общее для всех аккаунтов)
            </span>
          </div>
          <Switch checked={vpnBypassEnabled} ariaLabel="Обход VPN" />
        </div>
      </div>
    {/if}

    <div class="section-header">
      <h2>Статус сети</h2>
    </div>

    <div class="settings-card">
      <div class="status-row">
        <span class="status-label">VPN на сервере:</span>
        <span class="status-val" class:warn={$vpnStatus?.server_detected}>
          {$vpnStatus?.server_detected ? "Обнаружен VPN" : "Прямое подключение"}
        </span>
      </div>
      {#if isAndroid}
        <div class="card-divider"></div>
        <div class="status-row">
          <span class="status-label">Системный VPN:</span>
          <span class="status-val" class:warn={$vpnStatus?.local_detected}>
            {$vpnStatus?.local_detected ? "Активен" : "Не обнаружен"}
          </span>
        </div>
      {/if}
    </div>

    <button
      type="button"
      class="action-btn primary save-btn"
      disabled={$proxyLoading}
      on:click={handleSave}
    >
      {$proxyLoading ? "Сохранение..." : "Сохранить и применить"}
    </button>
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
    box-sizing: border-box;
    min-height: 0;
  }

  .status-summary-card {
    background: var(--settings-card-bg, #17181c);
    border-radius: var(--settings-card-radius, 16px);
    padding: 14px 16px;
    display: flex;
    align-items: center;
    gap: 12px;
    flex-shrink: 0;
  }

  .status-summary-card.active-mode {
    border-color: rgba(16, 185, 129, 0.35);
    background: rgba(16, 185, 129, 0.06);
  }

  .status-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #6b7280;
    flex-shrink: 0;
  }

  .status-dot.online {
    background: #10b981;
  }

  .status-meta {
    flex: 1;
    min-width: 0;
  }

  .status-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .status-title {
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 600;
    color: var(--settings-text-primary, var(--text-primary));
  }

  .status-badge {
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 6px;
    background: var(--bg-pill);
    color: var(--settings-text-muted, var(--text-muted));
    letter-spacing: 0.5px;
  }

  .status-badge.badge-active {
    background: var(--status-success-subtle);
    color: var(--status-success);
  }

  .status-sub {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--settings-text-secondary, var(--text-secondary));
    margin-top: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .section-header {
    display: flex;
    align-items: center;
    margin-top: 4px;
    flex-shrink: 0;
  }

  .section-header h2 {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    text-transform: uppercase;
    color: var(--settings-text-muted, var(--text-muted));
    margin: 0;
    letter-spacing: 0.5px;
  }

  .settings-card {
    background: var(--settings-card-bg, var(--bg-surface));
    border-radius: var(--settings-card-radius, 12px);
    border: 1px solid var(--border-subtle);
    padding: 16px;
    box-sizing: border-box;
    flex-shrink: 0;
  }

  .card-divider {
    height: 1px;
    background: var(--settings-separator, var(--border-subtle));
    margin: 14px 0;
  }

  .segment-container {
    display: flex;
    flex-wrap: wrap;
    background: var(--bg-app);
    border-radius: 10px;
    padding: 3px;
    gap: 4px;
  }

  .segment-btn {
    flex: 1 1 auto;
    min-width: 72px;
    height: 36px;
    padding: 0 8px;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: var(--settings-text-muted, var(--text-muted));
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    white-space: nowrap;
  }

  .segment-btn.active {
    background: var(--settings-card-elevated, var(--bg-surface-elevated));
    color: var(--settings-text-primary, var(--text-primary));
  }

  .active-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--status-success);
    display: inline-block;
    margin-left: 6px;
    flex-shrink: 0;
  }

  .form-grid {
    display: flex;
    gap: 12px;
    margin-bottom: 12px;
    width: 100%;
    box-sizing: border-box;
  }

  .input-field-group {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    box-sizing: border-box;
  }

  .input-label {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--settings-text-secondary, var(--text-secondary));
    font-weight: 500;
  }

  .text-input {
    width: 100%;
    min-width: 0;
    height: 42px;
    background: var(--settings-input-bg, var(--bg-input));
    border: 1px solid var(--settings-input-border, var(--border-subtle));
    border-radius: 10px;
    color: var(--settings-text-primary, var(--text-primary));
    padding: 0 12px;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    outline: none;
    box-sizing: border-box;
    transition: border-color 0.15s;
  }

  .text-input:focus {
    border-color: var(--settings-accent, var(--accent-primary));
  }

  .bypass-section {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .bypass-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
  }

  .bypass-title-col {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .bypass-title {
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 600;
    color: var(--settings-text-primary, var(--text-primary));
  }

  .bypass-desc {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--settings-text-secondary, var(--text-secondary));
    line-height: 1.35;
  }

  .bypass-reset-btn {
    background: transparent;
    border: none;
    color: #248bfe;
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 500;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: 6px;
    white-space: nowrap;
    transition: background 0.15s, color 0.15s;
  }

  .bypass-reset-btn:hover {
    background: rgba(36, 139, 254, 0.1);
  }

  .bypass-tags-container {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 8px 10px;
    background: var(--settings-input-bg, var(--bg-input));
    border: 1px solid var(--settings-input-border, var(--border-subtle));
    border-radius: 10px;
    min-height: 42px;
    align-items: center;
  }

  .bypass-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--bg-surface-secondary);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    padding: 3px 8px;
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-primary);
    line-height: 1.4;
  }

  .bypass-chip.essential {
    background: var(--status-success-subtle);
    border-color: var(--status-success);
    color: var(--status-success);
  }

  .bypass-chip-lock {
    font-size: var(--font-size-meta-dynamic, 10px);
    opacity: 0.8;
  }

  .bypass-chip-remove {
    background: transparent;
    border: none;
    color: var(--settings-text-muted);
    font-size: var(--font-size-caption-dynamic, 11px);
    cursor: pointer;
    padding: 0 2px;
    line-height: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: color 0.15s;
  }

  .bypass-chip-remove:hover {
    color: #ef4444;
  }

  .bypass-input-row {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .bypass-input {
    flex: 1;
    height: 38px;
  }

  .bypass-add-btn {
    height: 38px;
    padding: 0 16px;
    background: var(--bg-pill);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    color: var(--text-primary);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s, border-color 0.15s;
  }

  .bypass-add-btn:hover:not(:disabled) {
    background: var(--bg-active);
    border-color: var(--accent-primary);
  }

  .bypass-add-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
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
    line-height: 1.35;
  }

  .test-row {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }

  .test-badge {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    padding: 6px 12px;
    border-radius: 8px;
  }

  .test-badge.success {
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
  }

  .test-badge.error {
    background: rgba(239, 68, 68, 0.15);
    color: #ef4444;
  }

  .status-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: var(--font-size-subtitle-dynamic, 14px);
  }

  .status-label {
    color: var(--settings-text-secondary);
  }

  .status-val {
    font-weight: 600;
    color: #10b981;
  }

  .status-val.warn {
    color: #f59e0b;
  }

  .action-btn {
    height: 44px;
    border-radius: 10px;
    border: none;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    cursor: pointer;
    transition: opacity 0.15s, transform 0.1s;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 16px;
    flex-shrink: 0;
  }

  .action-btn:active {
    transform: scale(0.98);
  }

  .action-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .action-btn.secondary {
    background: var(--bg-pill);
    color: var(--text-primary);
  }

  .action-btn.primary {
    background: var(--accent-primary);
    color: var(--accent-contrast, #ffffff);
  }

  .save-btn {
    height: 48px;
    min-height: 48px;
    width: 100%;
    font-size: var(--font-size-compact-dynamic, 15px);
    border-radius: 12px;
    margin-top: 8px;
    margin-bottom: 24px;
    flex-shrink: 0;
    box-sizing: border-box;
  }

  @media (max-width: 600px) {
    .content-container {
      padding: 12px 14px;
      gap: 12px;
    }

    .settings-card {
      padding: 14px;
    }

    .form-grid {
      flex-direction: column;
      gap: 10px;
      margin-bottom: 10px;
    }

    .input-field-group {
      width: 100%;
      flex: none;
    }

    .status-row {
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
    }

    .status-sub {
      white-space: normal;
      word-break: break-word;
    }

    .test-row {
      flex-direction: column;
      align-items: stretch;
    }

    .test-badge {
      text-align: center;
    }
  }
</style>
