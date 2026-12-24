<script>
  import { onMount } from "svelte";
  import { page } from "$app/stores";
  import SettingsPageWrapper from "$components/settings/SettingsPageWrapper.svelte";
  import SettingsSection from "$components/settings/SettingsSection.svelte";
  import SettingsRow from "$components/settings/SettingsRow.svelte";
  import ChatBackgroundLayer from "$components/chat/ChatBackgroundLayer.svelte";
  import WallpaperEditorModal from "$components/chat/WallpaperEditorModal.svelte";
  import { activeThemeId, themeMode, setTheme } from "$lib/stores/theme";
  import {
    clientSettings,
    initClientSettings,
    updateClientSetting,
    updateSnowConfig,
    effectiveSnowConfig,
  } from "$lib/stores/clientSettings";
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
  import {
    adaptiveLayout,
    layoutPrefs,
    setFoldersLayout,
    setChatListDensity,
    toggleCompactLeft,
    commitLeftColumnResize,
    commitFoldersRailResize,
    resetColumnSizes,
    MIN_LEFT_COL_WIDTH,
    MIN_FOLDERS_RAIL_WIDTH,
    MAX_FOLDERS_RAIL_WIDTH,
  } from "$lib/stores/adaptiveLayout";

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

    <SettingsSection title="Сезонные эффекты">
      <SettingsRow
        title="Снег в приложении"
        subtitle="Автоматически включается с 1 декабря по 14 января, если не отключался вручную"
        chevron={false}
        on:click={() => {
          const raw = Array.isArray($clientSettings.snowConfig) ? $clientSettings.snowConfig[0] : null;
          const isSavedOn = raw === 1 || raw === true || (raw == null && $effectiveSnowConfig.active);
          updateSnowConfig(0, isSavedOn ? 0 : 1);
        }}
      >
        <input
          slot="right"
          type="checkbox"
          class="max-checkbox"
          aria-label="Снег в приложении"
          checked={$effectiveSnowConfig.active}
          on:change={(e) => updateSnowConfig(0, e.target.checked ? 1 : 0)}
          on:click|stopPropagation
        />
      </SettingsRow>

      {#if $effectiveSnowConfig.active}
        <div class="snow-subcontrol">
          <span class="snow-sub-label">Где показывать снег</span>
          <div class="segmented-control cols-2" role="group" aria-label="Область снега">
            <button
              type="button"
              class="seg-btn"
              class:active={$effectiveSnowConfig.scope === "everywhere"}
              aria-pressed={$effectiveSnowConfig.scope === "everywhere"}
              on:click={() => updateSnowConfig(1, 0)}
            >
              Во всём приложении
            </button>
            <button
              type="button"
              class="seg-btn"
              class:active={$effectiveSnowConfig.scope === "chats"}
              aria-pressed={$effectiveSnowConfig.scope === "chats"}
              on:click={() => updateSnowConfig(1, 1)}
            >
              Только в чатах
            </button>
          </div>
        </div>

        <div class="snow-subcontrol">
          <span class="snow-sub-label">Количество снега</span>
          <div class="segmented-control" role="group" aria-label="Количество снега">
            <button
              type="button"
              class="seg-btn"
              class:active={$effectiveSnowConfig.density === "low"}
              aria-pressed={$effectiveSnowConfig.density === "low"}
              on:click={() => updateSnowConfig(2, 0)}
            >
              Мало
            </button>
            <button
              type="button"
              class="seg-btn"
              class:active={$effectiveSnowConfig.density === "normal"}
              aria-pressed={$effectiveSnowConfig.density === "normal"}
              on:click={() => updateSnowConfig(2, 1)}
            >
              Обычно
            </button>
            <button
              type="button"
              class="seg-btn"
              class:active={$effectiveSnowConfig.density === "high"}
              aria-pressed={$effectiveSnowConfig.density === "high"}
              on:click={() => updateSnowConfig(2, 2)}
            >
              Много
            </button>
          </div>
        </div>

        <SettingsRow
          title="Гирлянда в шапке чата"
          subtitle="Тонкая гирлянда под шапкой открытого чата"
          chevron={false}
          on:click={() => updateSnowConfig(3, $effectiveSnowConfig.garlandsEnabled ? 0 : 1)}
        >
          <input
            slot="right"
            type="checkbox"
            class="max-checkbox"
            aria-label="Гирлянда в шапке чата"
            checked={$effectiveSnowConfig.garlandsEnabled}
            on:change={(e) => updateSnowConfig(3, e.target.checked ? 1 : 0)}
            on:click|stopPropagation
          />
        </SettingsRow>

        <SettingsRow
          title="Оседание на блоках"
          subtitle="Снежинки иногда задерживаются на верхнем крае блоков"
          chevron={false}
          on:click={() => updateSnowConfig(4, $effectiveSnowConfig.blockSettleEnabled ? 0 : 1)}
        >
          <input
            slot="right"
            type="checkbox"
            class="max-checkbox"
            aria-label="Оседание на блоках"
            checked={$effectiveSnowConfig.blockSettleEnabled}
            on:change={(e) => updateSnowConfig(4, e.target.checked ? 1 : 0)}
            on:click|stopPropagation
          />
        </SettingsRow>

        <div class="snow-subcontrol">
          <span class="snow-sub-label">Скорость снега (для теста)</span>
          <div class="segmented-control cols-4" role="group" aria-label="Скорость снега">
            {#each [1, 10, 50, 100] as mult}
              <button
                type="button"
                class="seg-btn"
                class:active={$effectiveSnowConfig.speedMultiplier === mult}
                aria-pressed={$effectiveSnowConfig.speedMultiplier === mult}
                on:click={() => updateSnowConfig(5, mult)}
              >
                {mult}×
              </button>
            {/each}
          </div>
        </div>
      {/if}
    </SettingsSection>

    <SettingsSection title="Интерфейс и колонки">
      <div class="snow-subcontrol">
        <span class="snow-sub-label">Расположение папок на широком экране</span>
        <div class="segmented-control" role="group" aria-label="Расположение папок">
          <button
            type="button"
            class="seg-btn"
            class:active={$layoutPrefs.foldersLayout === "auto"}
            aria-pressed={$layoutPrefs.foldersLayout === "auto"}
            on:click={() => setFoldersLayout("auto")}
          >
            Авто
          </button>
          <button
            type="button"
            class="seg-btn"
            class:active={$layoutPrefs.foldersLayout === "rail"}
            aria-pressed={$layoutPrefs.foldersLayout === "rail"}
            on:click={() => setFoldersLayout("rail")}
          >
            Сбоку
          </button>
          <button
            type="button"
            class="seg-btn"
            class:active={$layoutPrefs.foldersLayout === "tabs"}
            aria-pressed={$layoutPrefs.foldersLayout === "tabs"}
            on:click={() => setFoldersLayout("tabs")}
          >
            Сверху
          </button>
        </div>
      </div>

      <div class="snow-subcontrol">
        <span class="snow-sub-label">Плотность списка чатов (ChatItem)</span>
        <div class="segmented-control cols-2" role="group" aria-label="Плотность списка чатов">
          <button
            type="button"
            class="seg-btn"
            class:active={$layoutPrefs.chatListDensity !== "compact"}
            aria-pressed={$layoutPrefs.chatListDensity !== "compact"}
            on:click={() => setChatListDensity("comfortable")}
          >
            Обычная (74 px)
          </button>
          <button
            type="button"
            class="seg-btn"
            class:active={$layoutPrefs.chatListDensity === "compact"}
            aria-pressed={$layoutPrefs.chatListDensity === "compact"}
            on:click={() => setChatListDensity("compact")}
          >
            Компактная (62 px)
          </button>
        </div>
      </div>

      {#if $adaptiveLayout.isSplitMode}
        <SettingsRow
          title="Свернуть список чатов до аватаров"
          subtitle="Компактная левая колонка как в Telegram Desktop"
          chevron={false}
          on:click={toggleCompactLeft}
        >
          <input
            slot="right"
            type="checkbox"
            class="max-checkbox"
            aria-label="Свернуть список чатов до аватаров"
            checked={$adaptiveLayout.isCompactLeft}
            on:change={toggleCompactLeft}
            on:click|stopPropagation
          />
        </SettingsRow>

        {#if !$adaptiveLayout.isCompactLeft}
          <div class="snow-subcontrol">
            <div class="section-header-row">
              <span class="snow-sub-label">Ширина колонки чатов</span>
              <span class="slider-value">{$adaptiveLayout.leftColumnWidth} px</span>
            </div>
            <div class="slider-row">
              <input
                type="range"
                min={MIN_LEFT_COL_WIDTH}
                max={$adaptiveLayout.maxLeftWidth}
                step="4"
                value={$adaptiveLayout.leftColumnWidth}
                on:input={(e) => commitLeftColumnResize(Number(e.target.value), false)}
                aria-label="Ширина колонки чатов"
              />
            </div>
          </div>
        {/if}

        {#if $adaptiveLayout.showFoldersRail}
          <div class="snow-subcontrol">
            <div class="section-header-row">
              <span class="snow-sub-label">Ширина панели папок</span>
              <span class="slider-value">{$adaptiveLayout.foldersRailWidth} px</span>
            </div>
            <div class="slider-row">
              <input
                type="range"
                min={MIN_FOLDERS_RAIL_WIDTH}
                max={MAX_FOLDERS_RAIL_WIDTH}
                step="2"
                value={$adaptiveLayout.foldersRailWidth}
                on:input={(e) => commitFoldersRailResize(Number(e.target.value))}
                aria-label="Ширина панели папок"
              />
            </div>
          </div>
        {/if}

        <SettingsRow
          title="Сбросить размеры колонок"
          subtitle="Вернуть стандартные пропорции Telegram Desktop"
          chevron={false}
          on:click={resetColumnSizes}
        />
      {/if}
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

  .snow-subcontrol {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 14px 12px;
    border-top: 1px solid var(--settings-separator);
  }

  .snow-sub-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--settings-text-secondary);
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

  .segmented-control.cols-2 {
    grid-template-columns: repeat(2, 1fr);
  }

  .segmented-control.cols-4 {
    grid-template-columns: repeat(4, 1fr);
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
