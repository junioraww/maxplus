<script>
  import { onMount } from "svelte";
  import { page } from "$app/stores";
  import SettingsPageWrapper from "$components/settings/SettingsPageWrapper.svelte";
  import SettingsSection from "$components/settings/SettingsSection.svelte";
  import SettingsRow from "$components/settings/SettingsRow.svelte";
  import ChatBackgroundLayer from "$components/chat/ChatBackgroundLayer.svelte";
  import WallpaperEditorModal from "$components/chat/WallpaperEditorModal.svelte";
  import { activeThemeId, themeMode, setTheme } from "$lib/stores/theme";
  import { clientSettings, initClientSettings, updateClientSetting } from "$lib/stores/clientSettings";
  import {
    MIN_FONT_TIER,
    MAX_FONT_TIER,
    DEFAULT_FONT_TIER,
    getMsgFontSizeForTier,
  } from "$lib/utils/typography";
  import {
    CHAT_BG_THEMES,
    chatBackgroundsStore,
    initChatBackgrounds,
    setGlobalThemeBg,
    setAutoApplyFromPeers,
    getChatBgTheme,
  } from "$lib/stores/chatBackgrounds";

  export let isTab = false;
  export let onClose = null;
  $: from = $page.url.searchParams.get("from") || "/?card=settings";

  let fileInputEl;
  let editorOpen = false;
  let editorSource = null;

  $: currentTier = $clientSettings.fontSizeTier ?? DEFAULT_FONT_TIER;
  $: previewMsgPx = getMsgFontSizeForTier(currentTier);

  onMount(() => {
    initClientSettings();
    initChatBackgrounds();
  });

  function handleFontSize(e) {
    updateClientSetting("fontSizeTier", Number(e.target.value));
  }

  function resetFontSize() {
    updateClientSetting("fontSizeTier", DEFAULT_FONT_TIER);
  }

  function handlePickPhotoClick() {
    if (fileInputEl) {
      fileInputEl.value = "";
      fileInputEl.click();
    }
  }

  function handleFileSelected(e) {
    const file = e.target?.files?.[0];
    if (!file) return;
    editorSource = file;
    editorOpen = true;
  }

  $: globalBg = $chatBackgroundsStore.global;
  $: isLight = $activeThemeId === "light";
  $: activeThemeObj = globalBg?.kind === "theme" ? getChatBgTheme(globalBg.themeId) : null;
  $: activePalette = activeThemeObj ? (isLight ? activeThemeObj.light : activeThemeObj.dark) : null;
  $: currentBgTitle =
    globalBg?.kind === "image" ? "Своё изображение" : activeThemeObj?.label || "Космос";
</script>

<SettingsPageWrapper title="Оформление" {from} {isTab} {onClose}>
  <div class="appearance-page">
    <div class="section-header-row">
      <span class="section-label">Размер текста</span>
      {#if currentTier !== DEFAULT_FONT_TIER}
        <button type="button" class="reset-btn" on:click={resetFontSize}>Сбросить</button>
      {/if}
    </div>
    <SettingsSection>
      <div class="slider-row">
        <span class="slider-label-small">A</span>
        <input
          type="range"
          min={MIN_FONT_TIER}
          max={MAX_FONT_TIER}
          step="1"
          value={currentTier}
          on:input={handleFontSize}
          aria-label="Размер текста"
        />
        <span class="slider-label-large">A</span>
        <span class="slider-value">{previewMsgPx} px</span>
      </div>
    </SettingsSection>

    <div class="section-header-row">
      <span class="section-label">Тема</span>
    </div>
    <div class="segmented-control" role="tablist" aria-label="Режим темы">
      <button
        type="button"
        class="seg-btn"
        class:active={$themeMode === "system"}
        on:click={() => setTheme("system")}
      >
        Системная
      </button>
      <button
        type="button"
        class="seg-btn"
        class:active={$themeMode === "light"}
        on:click={() => setTheme("light")}
      >
        Светлая
      </button>
      <button
        type="button"
        class="seg-btn"
        class:active={$themeMode === "dark"}
        on:click={() => setTheme("dark")}
      >
        Тёмная
      </button>
    </div>

    <div class="chat-preview-card">
      <ChatBackgroundLayer />
      <div class="chat-preview-inner">
        <div
          class="bubble incoming"
          style="font-size: {previewMsgPx}px; {activePalette ? `background: ${activePalette.bubbleIn};` : ''}"
        >
          Выберите тему, чтобы изменить фон и цвет сообщений
          <span class="bubble-time">12:40</span>
        </div>
        <div
          class="bubble outgoing"
          style="font-size: {previewMsgPx}px; {activePalette ? `background: ${activePalette.bubbleOut};` : ''}"
        >
          Посмотрите, как с ней будут выглядеть ваши чаты
          <span class="bubble-time out">12:41</span>
        </div>
        <div
          class="bubble incoming"
          style="font-size: {previewMsgPx}px; {activePalette ? `background: ${activePalette.bubbleIn};` : ''}"
        >
          Меняйте тему в любое время
          <span class="bubble-time">12:42</span>
        </div>
      </div>
    </div>

    <div class="section-header-row">
      <span class="section-label">Фон чата: {currentBgTitle}</span>
    </div>

    <div class="theme-carousel" role="list">
      <button
        type="button"
        class="theme-card custom-photo-card"
        class:selected={globalBg?.kind === "image"}
        on:click={handlePickPhotoClick}
      >
        <div class="custom-photo-icon">+</div>
        <span class="theme-card-name">Своё фото</span>
      </button>

      {#each CHAT_BG_THEMES as item (item.id)}
        {@const pal = isLight ? item.light : item.dark}
        {@const selected = globalBg?.kind === "theme" && globalBg?.themeId === item.id}
        <button
          type="button"
          class="theme-card"
          class:selected
          on:click={() => setGlobalThemeBg(item.id)}
          aria-label={item.label}
        >
          <div class="theme-thumb" style="background: {pal.gradient};">
            {#if pal.radial && pal.radial !== "none"}
              <div class="thumb-radial" style="background: {pal.radial};"></div>
            {/if}
            {#if item.pattern}
              <div
                class="thumb-pattern"
                style="
                  background: {pal.patternBg};
                  -webkit-mask-image: url('{item.pattern}');
                  mask-image: url('{item.pattern}');
                "
              ></div>
            {/if}
            <div class="thumb-bubbles">
              <div class="tb in" style="background: {pal.bubbleIn};"></div>
              <div class="tb out" style="background: {pal.bubbleOut};"></div>
            </div>
            {#if selected}
              <div class="thumb-check">✓</div>
            {/if}
          </div>
          <span class="theme-card-name">{item.label}</span>
        </button>
      {/each}
    </div>

    <SettingsSection title="Синхронизация Max+">
      <SettingsRow
        title="Автоустановка фона от собеседника"
        subtitle="Применять фон из новых непрочитанных фото с меткой Max+ (в личных и E2E чатах)"
        chevron={false}
        on:click={() => setAutoApplyFromPeers(!$chatBackgroundsStore.autoApplyFromPeers)}
      >
        <input
          slot="right"
          type="checkbox"
          class="max-checkbox"
          checked={$chatBackgroundsStore.autoApplyFromPeers}
          on:change={(e) => setAutoApplyFromPeers(e.target.checked)}
          on:click|stopPropagation
        />
      </SettingsRow>
    </SettingsSection>
  </div>

  <input
    bind:this={fileInputEl}
    type="file"
    accept="image/*"
    style="display: none;"
    on:change={handleFileSelected}
  />

  <WallpaperEditorModal
    open={editorOpen}
    source={editorSource}
    chatId={null}
    on:close={() => {
      editorOpen = false;
      editorSource = null;
    }}
  />
</SettingsPageWrapper>

<style>
  .appearance-page {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px 12px 28px;
    max-width: 640px;
    margin: 0 auto;
    width: 100%;
    box-sizing: border-box;
  }

  .section-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 4px 0;
  }

  .section-label {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 600;
    color: var(--settings-text-muted, var(--text-secondary));
  }

  .reset-btn {
    background: none;
    border: none;
    color: var(--settings-accent, #248bfe);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 600;
    cursor: pointer;
    padding: 0;
  }

  .segmented-control {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 4px;
    padding: 4px;
    border-radius: 14px;
    background: var(--bg-surface, rgba(255, 255, 255, 0.06));
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08));
  }

  .seg-btn {
    border: none;
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 600;
    padding: 9px 8px;
    border-radius: 10px;
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .seg-btn.active {
    background: var(--accent-primary, #248bfe);
    color: #fff;
  }

  .chat-preview-card {
    position: relative;
    border-radius: 16px;
    overflow: hidden;
    isolation: isolate;
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
    min-height: 170px;
  }

  .chat-preview-inner {
    position: relative;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .bubble {
    max-width: 82%;
    padding: 9px 13px;
    border-radius: 16px;
    line-height: 1.35;
    display: inline-flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 8px;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.14);
  }

  .bubble.incoming {
    align-self: flex-start;
    background: var(--msg-bubble-in-bg, #373a4e);
    color: var(--msg-bubble-in-text, #ffffff);
    border-bottom-left-radius: 4px;
  }

  .bubble.outgoing {
    align-self: flex-end;
    background: var(--msg-bubble-out-bg, #7b4cd6);
    color: var(--msg-bubble-out-text, #ffffff);
    border-bottom-right-radius: 4px;
  }

  .bubble-time {
    font-size: var(--font-size-caption-dynamic, 11px);
    opacity: 0.72;
    margin-left: auto;
  }

  .theme-carousel {
    display: flex;
    gap: 10px;
    overflow-x: auto;
    padding: 4px 2px 8px;
    scrollbar-width: thin;
  }

  .theme-card {
    flex: 0 0 auto;
    width: 82px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    color: var(--text-primary);
  }

  .theme-thumb {
    position: relative;
    width: 82px;
    height: 112px;
    border-radius: 14px;
    overflow: hidden;
    border: 2px solid transparent;
    transition: border-color 0.15s ease, transform 0.12s ease;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 10px 8px;
    box-sizing: border-box;
  }

  .theme-card.selected .theme-thumb {
    border-color: var(--accent-primary, #248bfe);
  }

  .thumb-radial,
  .thumb-pattern {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .thumb-pattern {
    -webkit-mask-repeat: repeat;
    mask-repeat: repeat;
    -webkit-mask-size: 110px 110px;
    mask-size: 110px 110px;
  }

  .thumb-bubbles {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 6px;
    z-index: 1;
  }

  .tb {
    height: 14px;
    border-radius: 7px;
  }

  .tb.in {
    width: 70%;
    align-self: flex-start;
  }

  .tb.out {
    width: 75%;
    align-self: flex-end;
  }

  .thumb-check {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--accent-primary, #248bfe);
    color: #fff;
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 2;
  }

  .custom-photo-card {
    justify-content: flex-start;
  }

  .custom-photo-icon {
    width: 82px;
    height: 112px;
    border-radius: 14px;
    border: 2px dashed var(--border-subtle, rgba(255, 255, 255, 0.2));
    background: var(--bg-surface, rgba(255, 255, 255, 0.05));
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 28px;
    color: var(--accent-primary, #248bfe);
  }

  .custom-photo-card.selected .custom-photo-icon {
    border-style: solid;
    border-color: var(--accent-primary, #248bfe);
  }

  .theme-card-name {
    font-size: var(--font-size-caption-dynamic, 11px);
    text-align: center;
    color: var(--text-secondary);
    line-height: 1.2;
    max-width: 82px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .slider-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 14px 16px;
  }

  .slider-row input[type="range"] {
    flex: 1;
    accent-color: var(--settings-accent, #007aff);
    cursor: pointer;
  }

  .slider-label-small {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--settings-text-muted);
  }

  .slider-label-large {
    font-size: 19px;
    font-weight: 600;
    color: var(--settings-text-primary);
  }

  .slider-value {
    min-width: 44px;
    text-align: right;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--settings-text-muted);
    font-weight: 500;
  }
</style>
