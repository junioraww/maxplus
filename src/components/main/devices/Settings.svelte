<script>
  import { invoke } from "@tauri-apps/api/core";
  import { fade } from "svelte/transition";
  import { onMount, onDestroy, createEventDispatcher } from "svelte";

  export let onClose = null;
  export let setBackHandler = null;
  const dispatch = createEventDispatcher();

  import { set as sessionSet } from "$lib/stores/session";
  import { generateDevice } from "$lib/utils/device";
  import { pickFileText } from "$lib/utils/filePicker";
  import { getCurrentAccount, setAccountMeta } from "$lib/stores/accounts";
  import { registerBackHandler } from "$lib/utils/backButton";
  import Switch from "$components/common/Switch.svelte";
  import API from "$lib/stores/api";

  let glow = false;
  let currentDev = null;
  let currentAccId = null;
  let telemetryMode = "fake";
  let isExporting = false;
  let isImporting = false;
  let unregisterBack = null;

  $: if (setBackHandler) {
    setBackHandler(() => {
      close();
      return false;
    });
  }

  onMount(async () => {
    if (!setBackHandler) {
      unregisterBack = registerBackHandler(() => {
        close();
        return true;
      });
    }
    glow = true;
    const acc = await getCurrentAccount().catch(() => null);
    if (acc?.id) {
      currentAccId = acc.id;
      telemetryMode = acc.meta?.telemetry || (acc.meta?.sendTelemetry === false ? "disabled" : "fake");
    }
    const device = await getDevice();
    if (device) await update(device, false);
    else await rerollDevice();
    setTimeout(() => {
      glow = false;
    }, 2000);
  });

  const getDevice = () => invoke("common_store_load", { store: "device" });
  const saveDevice = device => invoke("common_store_save", { store: "device", data: device });
  const readFile = path => invoke("read_file", { path });
  const writeFile = (path, content) => invoke("write_file_string", { path, content });

  function update(device, animate = false) {
    currentDev = device;
    sessionSet("device", device);
    const { deviceId, mtInstance, userAgent } = device;
    setValue('deviceId', deviceId, animate);
    setValue('mtInstance', mtInstance, animate);
    Object.keys(userAgent).forEach(k => setValue(k, userAgent[k], animate));
  }

  async function toggleTelemetry() {
    telemetryMode = telemetryMode === "disabled" ? "fake" : "disabled";
    if (currentAccId) {
      await setAccountMeta(currentAccId, "telemetry", telemetryMode);
    }
  }

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  const setValue = async (key, value, animate) => {
    const element = document.getElementById(key);
    if (!element) return;

    if (!animate) {
      element.innerHTML = value;
      return;
    }

    const target = String(value ?? "");
    const current = String(element.innerHTML ?? "");

    for (let i = current.length; i >= 0; i--) {
      element.innerHTML = current.slice(0, i);
      await sleep(5);
    }

    await sleep(40);

    let out = "";
    for (let i = 0; i < target.length; i++) {
      out += target[i];
      element.innerHTML = out;
      await sleep(5);
    }
  };

  const systemFields = [
    ["Тип устройства", "deviceType"],
    ["Название устройства", "deviceName"],
    ["Версия приложения", "appVersion"],
    ["Версия сборки", "buildNumber"],
    ["Версия OS", "osVersion"],
    ["Архитектура", "arch"],
    ["Размер экрана", "screen"],
    ["Часовой пояс", "timezone"],
  ];

  const localeFields = [
    ["Язык", "locale"],
    ["Язык устройства", "deviceLocale"],
  ];

  const identifierFields = [
    ["deviceId", "deviceId"],
    ["mt_instanceid", "mtInstance"],
    ["Release", "release"],
    ["Тип уведомлений", "pushDeviceType"],
    ["User-Agent", "headerUserAgent"],
  ];

  async function exportDevice() {
    if (isExporting) return;
    isExporting = true;
    try {
      let device = currentDev || (await getDevice().catch(() => null)) || sessionGet("device");
      if (!device || !device.deviceId) {
        device = await generateDevice();
        sessionSet("device", device);
        await saveDevice(device);
        update(device, false);
      }

      const dataToSave = {
        version: 1,
        type: "device",
        ...device
      };

      const json = JSON.stringify(dataToSave, null, 2);
      const { saveTextFile } = await import("$lib/utils/fileTransfer");
      await saveTextFile({
        defaultPath: "device.json",
        filters: [{ name: "Конфиг девайса (.json)", extensions: ["json"] }],
        content: json,
        mimeType: "application/json",
      });
    } catch (e) {
      console.error(e);
    } finally {
      isExporting = false;
    }
  }

  async function importDevice() {
    if (isImporting) return;
    isImporting = true;

    try {
      const file = await pickFileText({
        type: "JSON",
        extensions: ["json"],
        name: "Конфиг девайса (.json)",
      });
      if (!file) return;

      let json;
      try {
        json = JSON.parse(file.text);
      } catch (e) {
        return alert("JSON-файл содержит ошибки!");
      }

      if (!json.version || json.type !== "device") {
        return alert("Неверный файл — это не конфиг девайса!");
      }

      if (json.version === 1) {
        const { version, type, ...cut } = json;
        sessionSet("device", cut);
        await saveDevice(cut);
        if (currentAccId) {
          await setAccountMeta(currentAccId, "device", cut).catch(() => null);
        }
        update(cut, true);
      } else {
        return alert("Это конфиг для более новой версии Max+!");
      }
    } catch (e) {
      console.error(e);
    } finally {
      isImporting = false;
    }
  }

  async function rerollDevice() {
    const device = await generateDevice();
    sessionSet("device", device);
    await saveDevice(device);
    update(device, true);
  }

  onDestroy(() => {
    if (unregisterBack) unregisterBack();
  });

  function close() {
    if (onClose) onClose();
    dispatch("close");
  }
</script>

<div
  class="overlay"
  in:fade={{ duration: 120 }}
  out:fade={{ duration: 120 }}
  on:click={e => { if (!e.target.closest(".modal")) close(); }}
>
  <div class="modal">
    <header class="modal-header">
      <div class="header-main">
        <h2 class="title">Устройство</h2>
        <button class="close-btn" on:click={close} aria-label="Закрыть">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>

      <div class="action-toolbar">
        <button class="action-btn" on:click={rerollDevice}>
          <img src="/icons/reload.svg" alt="" class="action-icon" />
          <span>Случайное</span>
        </button>

        <button class="action-btn" on:click={exportDevice}>
          <img src="/icons/export.svg" alt="" class="action-icon" />
          <span>Экспорт</span>
        </button>

        <button class="action-btn" on:click={importDevice}>
          <img src="/icons/import.svg" alt="" class="action-icon" />
          <span>Импорт</span>
        </button>
      </div>
    </header>

    <div class="modal-body">
      <div class="card-group">
        <div class="item-row clickable" on:click={toggleTelemetry}>
          <div class="label">Телеметрия</div>
          <div class="telemetry-wrapper">
            <span class="telemetry-badge" class:enabled={telemetryMode !== "disabled"}>
              {telemetryMode === "disabled" ? "Отключена" : telemetryMode === "fake" ? "Фейковая" : "Включена"}
            </span>
            <Switch checked={telemetryMode !== "disabled"} ariaLabel="Телеметрия" />
          </div>
        </div>
      </div>

      <div class="card-group">
        <div class="group-title">Параметры системы</div>
        {#each systemFields as [label, id]}
          <div class="item-row">
            <div class="label">{label}</div>
            <div id={id} class="value" class:glow={glow}></div>
          </div>
        {/each}
      </div>

      <div class="card-group">
        <div class="group-title">Локализация</div>
        {#each localeFields as [label, id]}
          <div class="item-row">
            <div class="label">{label}</div>
            <div id={id} class="value" class:glow={glow}></div>
          </div>
        {/each}
      </div>

      <div class="card-group">
        <div class="group-title">Идентификаторы</div>
        {#each identifierFields as [label, id]}
          <div class="item-row">
            <div class="label">{label}</div>
            <div id={id} class="value monospace" class:glow={glow}></div>
          </div>
        {/each}
      </div>
    </div>
  </div>
</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: var(--bg-overlay);
    display: flex;
    justify-content: center;
    align-items: flex-end;
    z-index: var(--z-modal, 9);
  }

  .modal {
    width: min(440px, 100%);
    max-height: 85vh;
    display: flex;
    flex-direction: column;
    background: var(--bg-app);
    color: var(--text-primary);
    border-radius: 20px 20px 0 0;
    overflow: hidden;
    box-sizing: border-box;
    padding-bottom: max(16px, var(--safe-bottom, 0px));
  }

  .modal-header {
    background: var(--bg-surface);
    padding: 16px 20px 14px 20px;
    border-bottom: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    gap: 12px;
    flex-shrink: 0;
  }

  .header-main {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .title {
    margin: 0;
    font-size: var(--font-size-title-2, 20px);
    font-weight: 700;
    color: var(--text-primary);
  }

  .close-btn {
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-surface-secondary);
    border: none;
    border-radius: 50%;
    color: var(--icon-muted);
    cursor: pointer;
    transition: background-color 0.15s ease;
  }

  .close-btn:hover {
    background: var(--bg-active);
    color: var(--text-primary);
  }

  .action-toolbar {
    display: flex;
    gap: 8px;
  }

  .action-btn {
    flex: 1;
    height: 36px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    background: var(--bg-surface-secondary);
    border: none;
    border-radius: 10px;
    color: var(--text-primary);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    font-family: inherit;
    cursor: pointer;
    transition: background-color 0.15s ease, transform 0.1s ease;
  }

  .action-btn:active {
    transform: scale(0.97);
  }

  .action-btn:hover {
    background: var(--bg-active);
  }

  .action-icon {
    width: 16px;
    height: 16px;
    filter: brightness(0) invert(var(--icon-invert, 1));
    opacity: 0.85;
  }

  .modal-body {
    flex: 1;
    overflow-y: auto;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-height: 0;
  }

  .card-group {
    background: var(--bg-surface);
    border-radius: 16px;
    padding: 2px 14px;
  }

  .group-title {
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.3px;
    padding: 10px 0 4px 0;
  }

  .item-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 11px 0;
    border-bottom: 1px solid var(--border-subtle);
    gap: 12px;
  }

  .item-row:last-child {
    border-bottom: none;
  }

  .item-row.clickable {
    cursor: pointer;
    user-select: none;
  }

  .label {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .value {
    flex: 1;
    text-align: right;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    color: var(--text-primary);
    overflow-wrap: anywhere;
    transition: color 0.4s ease;
  }

  .value.monospace {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: var(--font-size-caption-dynamic, 12px);
    letter-spacing: -0.2px;
  }

  .value.glow {
    color: var(--accent-primary);
  }

  .telemetry-wrapper {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .telemetry-badge {
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
    color: var(--status-danger);
  }

  .telemetry-badge.enabled {
    color: var(--status-success);
  }
</style>
