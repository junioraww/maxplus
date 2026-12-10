<script>
  import { createEventDispatcher, onMount, onDestroy } from "svelte";
  import ChatBackgroundLayer from "./ChatBackgroundLayer.svelte";
  import { sanitizeAndBakeWallpaper, bakeBlurOnly } from "$lib/utils/wallpaperImage";
  import { setImageBackground } from "$lib/stores/chatBackgrounds";
  import { getCurrentAccount } from "$lib/stores/accounts";
  import { activeThemeId } from "$lib/stores/theme";

  export let open = false;
  export let source = null; // File | Blob | string (dataUrl / assetUrl / url)
  export let chatId = null; // null => global
  export let canShareToChat = false;
  export let defaultShareToChat = false;
  export let initialBlur = 0;
  export let initialDim = 0.2;
  export let initialParallax = false;
  export let initialOffsetX = 0;
  export let initialOffsetY = 0;
  export let initialAdaptiveColors = false;
  export let sourceMsgId = null;

  const dispatch = createEventDispatcher();

  let blur = initialBlur;
  let dim = initialDim;
  let parallax = initialParallax;
  let offsetX = initialOffsetX;
  let shareToChat = defaultShareToChat;
  let offsetY = initialOffsetY;
  let adaptiveColors = initialAdaptiveColors;
  let adaptiveBubbles = null;

  let origBase64 = null;
  let previewBlurUrl = null;
  let loading = false;
  let saving = false;
  let error = "";
  let blurTimer = null;

  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartOx = 0;
  let dragStartOy = 0;

  async function initSource() {
    if (!source) return;
    loading = true;
    error = "";
    try {
      const baked = await sanitizeAndBakeWallpaper(source, { blurPx: blur });
      origBase64 = baked.origBase64;
      previewBlurUrl = baked.blurBase64 || baked.origBase64;
      adaptiveBubbles = baked.adaptiveBubbles || null;
    } catch (e) {
      error = e?.message || "Не удалось загрузить изображение";
    } finally {
      loading = false;
    }
  }

  $: if (open && source) {
    blur = initialBlur;
    dim = initialDim;
    parallax = initialParallax;
    offsetX = initialOffsetX;
    offsetY = initialOffsetY;
    adaptiveColors = initialAdaptiveColors;
    shareToChat = Boolean(canShareToChat && defaultShareToChat);
    initSource();
  }

  function schedulePreviewBlur() {
    if (!origBase64) return;
    if (blur <= 0) {
      previewBlurUrl = origBase64;
      return;
    }
    if (blurTimer) clearTimeout(blurTimer);
    blurTimer = setTimeout(async () => {
      try {
        const res = await bakeBlurOnly(origBase64, blur, 520);
        if (res) previewBlurUrl = res;
      } catch {}
    }, 60);
  }

  function handlePointerDown(e) {
    dragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragStartOx = offsetX;
    dragStartOy = offsetY;
  }

  function handlePointerMove(e) {
    if (!dragging) return;
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;
    offsetX = Math.max(-1, Math.min(1, dragStartOx - dx / 180));
    offsetY = Math.max(-1, Math.min(1, dragStartOy - dy / 240));
  }

  function handlePointerUp() {
    dragging = false;
  }

  async function handleApply() {
    if (!origBase64 || saving) return;
    saving = true;
    error = "";
    try {
      const blurBase64 = blur > 0 ? await bakeBlurOnly(origBase64, blur, 768) : null;
      const acc = getCurrentAccount();
      const accountId = Number(acc?.id || 0);
      const savedEntry = await setImageBackground({
        account: accountId,
        chatId,
        origBase64,
        blurBase64,
        blur,
        dim,
        parallax,
        offsetX,
        offsetY,
        sourceMsgId,
        adaptiveColors,
        adaptiveBubbles,
      });
      dispatch("applied", {
        chatId,
        origPath: savedEntry?.origPath,
        shareToChat: Boolean(canShareToChat && shareToChat),
        blur,
        dim,
        parallax,
        offsetX,
      });
      dispatch("close");
    } catch (e) {
      error = e?.message || "Ошибка сохранения фона";
    } finally {
      saving = false;
    }
  }

  function handleClose() {
    if (blurTimer) clearTimeout(blurTimer);
    dispatch("close");
  }

  async function toggleParallax() {
    const next = !parallax;
    if (
      next &&
      typeof window !== "undefined" &&
      typeof window.DeviceOrientationEvent?.requestPermission === "function"
    ) {
      try {
        await window.DeviceOrientationEvent.requestPermission();
      } catch {}
    }
    parallax = next;
  }

  onDestroy(() => {
    if (blurTimer) clearTimeout(blurTimer);
  });

  $: previewBubbleVars = (() => {
    if (!adaptiveColors || !adaptiveBubbles) return "";
    const pal = $activeThemeId === "light" ? adaptiveBubbles.light : adaptiveBubbles.dark;
    if (!pal) return "";
    return `--msg-bubble-in-bg: ${pal.bubbleIn}; --msg-bubble-out-bg: ${pal.bubbleOut};${
      $activeThemeId === "light" ? " --msg-bubble-in-text: #111827;" : ""
    }`;
  })();

  $: previewOverride = previewBlurUrl
    ? {
        kind: "image",
        previewSrc: previewBlurUrl,
        blur,
        dim,
        parallax,
        offsetX,
        offsetY,
      }
    : null;
</script>

{#if open}
  <div class="wp-modal-backdrop" role="dialog" aria-modal="true" aria-label="Предпросмотр фона">
    <div
      class="wp-preview-stage"
      on:pointerdown={handlePointerDown}
      on:pointermove={handlePointerMove}
      on:pointerup={handlePointerUp}
      on:pointercancel={handlePointerUp}
    >
      {#if previewOverride}
        <ChatBackgroundLayer overrideBg={previewOverride} />
      {/if}

      <div class="wp-topbar">
        <button type="button" class="wp-icon-btn" on:click={handleClose} aria-label="Отмена">
          ✕
        </button>
        <span class="wp-title">{chatId ? "Фон этого чата" : "Фон для всех чатов"}</span>
        <div style="width: 36px;"></div>
      </div>

      <div class="wp-bubbles-preview" style={previewBubbleVars}>
        {#if loading}
          <div class="wp-status-pill">Обработка изображения...</div>
        {:else if error}
          <div class="wp-status-pill error">{error}</div>
        {:else}
          <div class="wp-bubble in">
            Выберите размытие и затемнение
            <span class="wp-time">12:40</span>
          </div>
          <div class="wp-bubble out">
            Можно двигать картинку и включить параллакс
            <span class="wp-time">12:41</span>
          </div>
        {/if}
      </div>

      <div class="wp-controls-card" on:pointerdown|stopPropagation>
        <div class="wp-slider-row">
          <span class="wp-label">Размытие</span>
          <input
            type="range"
            min="0"
            max="24"
            step="1"
            bind:value={blur}
            on:input={schedulePreviewBlur}
          />
          <span class="wp-val">{blur} px</span>
        </div>

        <div class="wp-slider-row">
          <span class="wp-label">Затемнение</span>
          <input type="range" min="0" max="0.85" step="0.05" bind:value={dim} />
          <span class="wp-val">{Math.round(dim * 100)}%</span>
        </div>

        <label class="wp-share-row">
          <input type="checkbox" class="max-checkbox" bind:checked={adaptiveColors} />
          <span>Подстроить цвета сообщений под фон</span>
        </label>

        {#if canShareToChat}
          <label class="wp-share-row">
            <input type="checkbox" class="max-checkbox" bind:checked={shareToChat} />
            <span>Отправить в чат для синхронизации</span>
          </label>
        {/if}

        <div class="wp-actions-row">
          <button
            type="button"
            class="wp-toggle-pill"
            class:active={parallax}
            on:click={toggleParallax}
          >
            <span>Параллакс</span>
            <span class="pill-state">{parallax ? "Вкл" : "Выкл"}</span>
          </button>

          <button
            type="button"
            class="wp-apply-btn"
            disabled={loading || saving || !origBase64}
            on:click={handleApply}
          >
            {saving ? "Сохранение..." : "Применить"}
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .wp-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-picker, 110);
    background: #0d0e12;
    display: flex;
    flex-direction: column;
  }

  .wp-preview-stage {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    overflow: hidden;
    isolation: isolate;
    cursor: grab;
    touch-action: none;
  }

  .wp-preview-stage:active {
    cursor: grabbing;
  }

  .wp-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: calc(12px + var(--safe-top, 0px)) 16px 12px;
    background: linear-gradient(180deg, rgba(0, 0, 0, 0.55) 0%, transparent 100%);
    color: #fff;
  }

  .wp-title {
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 600;
  }

  .wp-icon-btn {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: none;
    background: rgba(255, 255, 255, 0.16);
    color: #fff;
    font-size: var(--font-size-body-dynamic, 16px);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .wp-bubbles-preview {
    padding: 16px;
    max-width: 540px;
    width: 100%;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    pointer-events: none;
  }

  .wp-bubble {
    max-width: 80%;
    padding: 9px 14px;
    border-radius: 16px;
    font-size: var(--font-size-compact-dynamic, 15px);
    line-height: 1.35;
    display: inline-flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 8px;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25);
  }

  .wp-bubble.in {
    align-self: flex-start;
    background: var(--msg-bubble-in-bg, #373a4e);
    color: var(--msg-bubble-in-text, #fff);
    border-bottom-left-radius: 4px;
  }

  .wp-bubble.out {
    align-self: flex-end;
    background: var(--msg-bubble-out-bg, #7b4cd6);
    color: var(--msg-bubble-out-text, #fff);
    border-bottom-right-radius: 4px;
  }

  .wp-time {
    font-size: var(--font-size-caption-dynamic, 11px);
    opacity: 0.72;
    margin-left: auto;
  }

  .wp-status-pill {
    align-self: center;
    padding: 8px 14px;
    border-radius: 14px;
    background: rgba(0, 0, 0, 0.65);
    color: #fff;
    font-size: var(--font-size-subtitle-dynamic, 13px);
  }

  .wp-status-pill.error {
    background: rgba(185, 28, 28, 0.85);
  }

  .wp-controls-card {
    margin: 0 auto calc(14px + var(--safe-bottom, 0px));
    width: calc(100% - 24px);
    max-width: 520px;
    background: rgba(22, 23, 30, 0.88);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 20px;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    color: #fff;
    cursor: default;
  }

  .wp-slider-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .wp-label {
    width: 86px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: rgba(255, 255, 255, 0.85);
  }

  .wp-slider-row input[type="range"] {
    flex: 1;
    accent-color: var(--accent-primary, #248bfe);
    cursor: pointer;
  }

  .wp-val {
    width: 44px;
    text-align: right;
    font-size: var(--font-size-caption-dynamic, 12px);
    color: rgba(255, 255, 255, 0.7);
  }

  .wp-actions-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding-top: 4px;
  }

  .wp-share-row {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: rgba(255, 255, 255, 0.9);
    cursor: pointer;
    user-select: none;
  }

  .wp-toggle-pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 9px 14px;
    border-radius: 12px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(255, 255, 255, 0.08);
    color: #fff;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    cursor: pointer;
  }

  .wp-toggle-pill.active {
    background: rgba(36, 139, 254, 0.25);
    border-color: #248bfe;
  }

  .pill-state {
    font-size: var(--font-size-caption-dynamic, 12px);
    opacity: 0.8;
  }

  .wp-apply-btn {
    flex: 1;
    height: 40px;
    border-radius: 12px;
    border: none;
    background: var(--accent-primary, #248bfe);
    color: #fff;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    cursor: pointer;
  }

  .wp-apply-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
