<script>
  import { onMount, onDestroy, createEventDispatcher } from "svelte";
  import { fade } from "svelte/transition";
  import { goto } from "$app/navigation";
  import Session, {
    get as sessionGet,
    openSettingsPage,
  } from "$lib/stores/session";
  import {
    isTracing,
    startTrace,
    stopTraceAndExport,
  } from "$lib/services/trace";
  import { safeAvatarDebugStore } from "$lib/services/AvatarSyncManager";
  import { registerBackHandler } from "$lib/utils/backButton";
  import ProxySettingsPage from "../../../routes/settings/proxy/+page.svelte";

  export let onClose = null;
  export let close = null;
  export let setBackHandler = null;
  const dispatch = createEventDispatcher();

  function handleClose() {
    if (onClose) onClose();
    if (close) close();
    dispatch("close");
  }

  let visualMarker = sessionGet("visualMarker");
  let isProxyOpen = false;
  let unregisterBack = null;

  function handleDevBack() {
    if (isProxyOpen) {
      isProxyOpen = false;
      return false;
    }
    handleClose();
    return false;
  }

  $: if (setBackHandler) {
    setBackHandler(handleDevBack);
  }

  onMount(() => {
    if (!setBackHandler) {
      unregisterBack = registerBackHandler(handleDevBack);
    }
  });

  onDestroy(() => {
    if (unregisterBack) unregisterBack();
  });

  const swapVisualMarker = () => {
    visualMarker = !visualMarker;

    const classes = ["debug-a", "debug-b", "debug-c", "debug-d", "debug-e"];

    classes.forEach((cls) => {
      document.querySelectorAll(`.${cls}`).forEach((el) => {
        el.style.display = visualMarker ? "flex" : "none";
      });
    });
  };
</script>

<div in:fade={{ duration: 100 }} out:fade={{ duration: 100 }} class="main">
  <div on:click={handleClose} class="close">
    Закрыть
  </div>

  <a>Настройки отладки</a>

  <div class="buttons">
    <div class="group">
      <div
        on:click={async () => {
          if ($isTracing) {
            handleClose();
            await stopTraceAndExport();
          } else {
            handleClose();
            await startTrace();
          }
        }}
        class="button"
      >
        <a>{$isTracing ? "Остановить запись трейса" : "Запустить трассировку (full trace)"}</a>
      </div>
    </div>
    <div class="group">
      <div on:click={swapVisualMarker} class="button">
        <a>{visualMarker ? "Отключить" : "Включить"} визуальные маркеры</a>
      </div>
    </div>
    <div class="group">
      <div
        on:click={() => {
          safeAvatarDebugStore.update((v) => !v);
        }}
        class="button"
      >
        <a>{$safeAvatarDebugStore ? "Отключить" : "Включить"} отладку аватарок Max+</a>
      </div>
    </div>
    <div class="group">
      <div
        on:click={() => {
          isProxyOpen = true;
        }}
        class="button"
      >
        <a>Прокси и сеть</a>
      </div>
    </div>
    <div class="group">
      <div
        on:click={() => {
          handleClose();
          openSettingsPage("logs");
        }}
        class="button"
      >
        <a>Сетевые логи</a>
      </div>
    </div>
    <div class="group">
      <div
        on:click={() => {
          handleClose();
          goto("/");
        }}
        class="button"
      >
        <a>На главную</a>
      </div>
    </div>
  </div>

  {#if isProxyOpen}
    <div class="proxy-modal-overlay">
      <ProxySettingsPage isTab={false} onClose={() => (isProxyOpen = false)} />
    </div>
  {/if}
</div>

<style>
  .main {
    position: absolute;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    background-color: #202025ee;
    z-index: var(--z-modal, 7);
    display: flex;
    align-items: center;
    color: white;
    font-size: var(--font-size-title-1, 24px);
    font-weight: 600;
    padding-top: 24px;
    flex-direction: column;
  }

  .close {
    position: absolute;
    bottom: 42px;
    right: 20px;
    display: flex;
    align-items: center;
    gap: 8px;
    background: #6366f1;
    color: white;
    border: none;
    padding: 8px 20px;
    border-radius: 8px;
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 600;
    cursor: pointer;
    transition: background 0.2s;
  }

  .close:hover {
    background: #4f46e5;
  }

  .buttons {
    margin: 20px 10px;
    display: flex;
    flex-direction: column;
    gap: 20px;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    width: 80%;
  }

  .buttons .group {
    background-color: #26262e;
    border-radius: 15px;
  }

  .buttons .group .button {
    padding: 12px 15px;
    display: flex;
    flex-direction: row;
    cursor: pointer;
    align-items: center;
    justify-content: center;
  }

  .proxy-modal-overlay {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal, 7);
    background: #17181c;
    display: flex;
    flex-direction: column;
  }
</style>
