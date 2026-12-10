<script>
  import { createEventDispatcher } from "svelte";
  import { horizontalWheel } from "$lib/utils/horizontalWheel";

  export let mode = "camera";
  export let canUndoOverlay = false;
  export let canRedoOverlay = false;
  export let canUndoDoodle = false;
  export let canRedoDoodle = false;
  export let activeDrawer = "none";
  export let isAttachmentMode = false;
  export let canResetAll = false;
  export let mediaType = null;
  export let isAudioMuted = false;

  const dispatch = createEventDispatcher();

  $: isDrawing = activeDrawer === "drawing";
  $: effectiveCanUndo = isDrawing ? canUndoDoodle : canUndoOverlay;
  $: effectiveCanRedo = isDrawing ? canRedoDoodle : canRedoOverlay;

  function handleAudioChange(e) {
    const file = e.target.files?.[0];
    if (file) {
      dispatch("selectAudio", { file });
    }
  }
</script>

<div class="composer-header" class:is-edit-mode={mode === "edit"}>
  {#if mode === "camera" || !isAttachmentMode}
    <button
      type="button"
      class="header-icon-btn close-btn"
      on:click={() => dispatch("close")}
      title="Закрыть"
      aria-label="Закрыть редактор"
    >
      <img src="/icons/close.svg" alt="" width="20" height="20" />
    </button>
  {/if}

  {#if mode === "edit" && isAttachmentMode}
    <div class="attachment-topbar">
      <div class="attachment-topbar-left">
        <button
          type="button"
          class="header-icon-btn"
          disabled={!effectiveCanUndo}
          on:click={() => dispatch(isDrawing ? "undoDoodle" : "undo")}
          title="Отменить"
          aria-label="Отменить"
        >
          <img src="/icons/stories/undo.svg" alt="" width="20" height="20" />
        </button>

        <button
          type="button"
          class="header-icon-btn"
          disabled={!effectiveCanRedo}
          on:click={() => dispatch(isDrawing ? "redoDoodle" : "redo")}
          title="Повторить"
          aria-label="Повторить"
        >
          <img class="icon-flip-h" src="/icons/stories/undo.svg" alt="" width="20" height="20" />
        </button>
      </div>

      <button
        type="button"
        class="header-reset-btn"
        disabled={!canResetAll}
        on:click={() => dispatch("resetAll")}
      >
        СБРОСИТЬ
      </button>
    </div>
  {:else if mode === "edit"}
    <div class="header-action-group" use:horizontalWheel>
      <button
        type="button"
        class="header-icon-btn"
        disabled={!effectiveCanUndo}
        on:click={() => dispatch(isDrawing ? "undoDoodle" : "undo")}
        title="Отменить действие (Undo)"
        aria-label="Undo"
      >
        <img src="/icons/stories/undo.svg" alt="" width="18" height="18" />
      </button>

      <button
        type="button"
        class="header-icon-btn"
        disabled={!effectiveCanRedo}
        on:click={() => dispatch(isDrawing ? "redoDoodle" : "redo")}
        title="Повторить действие (Redo)"
        aria-label="Redo"
      >
        <img class="icon-flip-h" src="/icons/stories/undo.svg" alt="" width="18" height="18" />
      </button>

      <div class="header-tools-divider" aria-hidden="true"></div>

      <button
        type="button"
        class="header-icon-btn"
        class:active={activeDrawer === "text"}
        on:click={() => dispatch("toggleDrawer", "text")}
        title="Текст"
        aria-label="Добавить текст"
      >
        <img src="/icons/stories/text.svg" alt="" width="18" height="18" />
      </button>

      <button
        type="button"
        class="header-icon-btn"
        class:active={activeDrawer === "stickers"}
        on:click={() => dispatch("toggleDrawer", "stickers")}
        title="Стикеры"
        aria-label="Стикеры"
      >
        <img src="/icons/smile.svg" alt="" width="18" height="18" />
      </button>

      {#if !isAttachmentMode}
        <button
          type="button"
          class="header-icon-btn"
          class:active={activeDrawer === "link"}
          on:click={() => dispatch("toggleDrawer", "link")}
          title="Ссылка"
          aria-label="Добавить ссылку"
        >
          <img src="/icons/link.svg" alt="" width="18" height="18" />
        </button>
      {/if}

      <button
        type="button"
        class="header-icon-btn"
        class:active={activeDrawer === "drawing"}
        on:click={() => dispatch("toggleDrawer", "drawing")}
        title="Рисование"
        aria-label="Рисование"
      >
        <img src="/icons/stories/pencil.svg" alt="" width="18" height="18" />
      </button>

      <button
        type="button"
        class="header-icon-btn"
        class:active={activeDrawer === "filters"}
        on:click={() => dispatch("toggleDrawer", "filters")}
        title="Фильтры"
        aria-label="Фильтры"
      >
        <img src="/icons/stories/filters.svg" alt="" width="18" height="18" />
      </button>

      <button
        type="button"
        class="header-icon-btn"
        class:active={activeDrawer === "crop"}
        on:click={() => dispatch("toggleDrawer", "crop")}
        title="Кадрирование"
        aria-label="Кадрирование"
      >
        <img src="/icons/stories/crop.svg" alt="" width="18" height="18" />
      </button>

      {#if mediaType === "video"}
        <button
          type="button"
          class="header-icon-btn"
          class:active={isAudioMuted}
          on:click={() => dispatch("toggleMute")}
          title={isAudioMuted ? "Включить звук" : "Выключить звук"}
          aria-label="Звук"
        >
          <img src={isAudioMuted ? "/icons/stories/sound-off.svg" : "/icons/stories/sound-on.svg"} alt="" width="18" height="18" />
        </button>
      {/if}

      {#if mediaType === "photo" || mediaType === "video"}
        <label
          class="header-icon-btn file-input-label"
          title="Музыка"
          aria-label="Добавить музыку"
        >
          <img src="/icons/stories/music.svg" alt="" width="18" height="18" />
          <input
            type="file"
            accept="audio/*"
            on:change={handleAudioChange}
            style="display: none;"
          />
        </label>
      {/if}
    </div>
  {/if}
</div>

<style>
  .composer-header {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: calc(56px + var(--safe-area-top, var(--safe-top, 0px)));
    padding: var(--safe-area-top, var(--safe-top, 0px)) calc(12px + var(--safe-right, 0px)) 0 calc(12px + var(--safe-left, 0px));
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: linear-gradient(180deg, var(--viewer-bar-bg) 0%, transparent 100%);
    z-index: var(--z-header);
    pointer-events: none;
    box-sizing: border-box;
  }

  .composer-header.is-edit-mode {
    position: relative;
    flex-shrink: 0;
    background: var(--editor-bg);
    justify-content: flex-end;
    pointer-events: auto;
  }

  .composer-header.is-edit-mode .header-action-group {
    max-width: 100%;
    width: 100%;
    justify-content: space-between;
  }

  .composer-header.is-edit-mode .header-icon-btn {
    background: transparent;
    border-color: transparent;
  }

  .composer-header.is-edit-mode .header-icon-btn:hover:not(:disabled) {
    background: var(--viewer-control-hover);
  }

  .composer-header.is-edit-mode .header-icon-btn.active {
    background: var(--accent-primary);
    border-color: var(--accent-primary);
  }

  .attachment-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    pointer-events: auto;
  }

  .attachment-topbar-left {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .header-reset-btn {
    background: transparent;
    border: none;
    color: var(--viewer-text);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    letter-spacing: 0.4px;
    padding: 8px 10px;
    border-radius: 8px;
    cursor: pointer;
    transition: background 0.15s ease, opacity 0.15s ease;
  }
  .header-reset-btn:hover:not(:disabled) {
    background: var(--viewer-control-hover);
  }
  .header-reset-btn:disabled {
    opacity: 0.42;
    cursor: default;
  }

  .header-icon-btn.close-btn {
    margin-right: 12px;
    background: var(--viewer-control-bg);
    border: 1px solid var(--viewer-control-border);
    pointer-events: auto;
  }

  .header-tools-divider {
    width: 1px;
    height: 18px;
    background: var(--viewer-control-border);
    margin: 0 4px;
    flex-shrink: 0;
  }

  .header-icon-btn {
    width: 38px;
    height: 38px;
    border-radius: 50%;
    background: var(--viewer-pill-bg);
    border: 1px solid var(--viewer-control-border);
    color: var(--viewer-text);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 0.18s, transform 0.18s;
    flex-shrink: 0;
    pointer-events: auto;
    box-sizing: border-box;
  }
  .header-icon-btn:hover:not(:disabled) {
    background: var(--viewer-control-hover);
    transform: scale(1.05);
  }
  .header-icon-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .header-icon-btn.active {
    background: var(--accent-primary);
    border-color: var(--accent-primary);
    color: var(--accent-contrast);
  }

  .header-action-group {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    max-width: calc(100vw - 64px);
    padding: 2px 0;
    pointer-events: auto;
  }
  .header-action-group::-webkit-scrollbar {
    display: none;
  }

  .icon-flip-h {
    transform: scaleX(-1);
  }

  .file-input-label {
    cursor: pointer;
    pointer-events: auto;
  }
</style>
