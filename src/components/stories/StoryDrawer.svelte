<script>
  import { createEventDispatcher } from "svelte";
  import { slide, fade, fly } from "svelte/transition";
  import { horizontalWheel } from "$lib/utils/horizontalWheel";

  export let activeDrawer = "none";
  export let hasTrimmer = false;
  export let disableTransitions = false;

  export let filters = [];
  export let selectedFilter = "none";
  export let filterThumbnailUrl = "";
  export let mediaUrl = "";
  export let isVideoStory = false;

  export let textBgOptions = [];
  export let selectedTextBg = "rgba(0,0,0,0.7)";
  export let presetColors = [];
  export let selectedTextColor = "#ffffff";
  export let availableFonts = [];
  export let selectedFontFamily = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  export let fontDropdownOpen = false;

  export let doodleColor = "#ff4444";
  export let doodleSize = 6;
  export let doodleTool = "line";
  export let canUndoDoodle = false;
  export let doodleCanvas = null;

  export let cropModified = false;
  export let cropAspectMode = "free";

  const CROP_PRESETS = [
    { id: "free", label: "Своб.", ratio: null },
    { id: "orig", label: "Ориг.", ratio: "original" },
    { id: "1:1", label: "1:1", ratio: 1 },
    { id: "4:5", label: "4:5", ratio: 4 / 5 },
    { id: "16:9", label: "16:9", ratio: 16 / 9 },
    { id: "9:16", label: "9:16", ratio: 9 / 16 },
  ];

  let bgDropdownOpen = false;
  let widthPopoverOpen = false;

  $: if (activeDrawer !== "drawing") {
    widthPopoverOpen = false;
  }

  const dispatch = createEventDispatcher();
</script>

{#if activeDrawer !== "none"}
  <div
    class="story-drawer interactive-ctrl"
    class:has-trimmer={hasTrimmer}
    transition:slide={{ duration: disableTransitions ? 0 : 180 }}
  >
    {#if activeDrawer === "drawing"}
      <div class="drawing-drawer-wrap" transition:fly={{ y: disableTransitions ? 0 : 20, duration: disableTransitions ? 0 : 160 }}>
        {#if widthPopoverOpen}
          <div class="drawing-width-popover">
            <span
              class="width-dot-preview"
              style="width: {Math.max(4, Math.min(24, doodleSize))}px; height: {Math.max(4, Math.min(24, doodleSize))}px; background: {doodleColor};"
            ></span>
            <input
              type="range"
              min="2"
              max="36"
              bind:value={doodleSize}
              class="brush-slider"
              title="Толщина кисти"
            />
          </div>
        {/if}
        <div class="drawing-pill-row" use:horizontalWheel>
          <button
            type="button"
            class="pill-tool-btn"
            class:is-active={doodleTool === "line"}
            on:click={() => {
              doodleTool = "line";
              widthPopoverOpen = false;
            }}
            title="Кисть"
          >
            <img src="/icons/stories/brush-line.svg" alt="" width="20" height="20" />
          </button>

          <button
            type="button"
            class="pill-tool-btn"
            class:is-active={doodleTool === "arrow"}
            on:click={() => {
              doodleTool = "arrow";
              widthPopoverOpen = false;
            }}
            title="Стрелка"
          >
            <img src="/icons/stories/draw-arrow.svg" alt="" width="20" height="20" />
          </button>

          <button
            type="button"
            class="pill-tool-btn"
            class:is-active={widthPopoverOpen}
            on:click={() => (widthPopoverOpen = !widthPopoverOpen)}
            title="Толщина"
          >
            <img src="/icons/stories/stroke-width.svg" alt="" width="20" height="20" />
          </button>

          <button
            type="button"
            class="pill-tool-btn color-wheel-btn"
            on:click={() => {
              widthPopoverOpen = false;
              dispatch("openColorPicker", "doodle");
            }}
            title="Выбрать цвет"
          >
            <span class="color-wheel-ring">
              <span class="color-wheel-dot" style="background: {doodleColor};"></span>
            </span>
          </button>

          <div class="pill-divider"></div>

          <button
            type="button"
            class="pill-tool-btn"
            disabled={!canUndoDoodle}
            on:click={() => doodleCanvas?.undo()}
            title="Отменить"
          >
            <img src="/icons/stories/undo.svg" alt="" width="18" height="18" />
          </button>

          <button
            type="button"
            class="action-text-btn"
            disabled={!canUndoDoodle}
            on:click={() => doodleCanvas?.clear()}
            title="Сбросить"
          >
            СБРОСИТЬ
          </button>

          <button
            type="button"
            class="drawer-done-btn"
            on:click={() => {
              widthPopoverOpen = false;
              dispatch("close");
            }}
            title="Готово"
          >
            <img src="/icons/check.svg" alt="" width="18" height="18" />
          </button>
        </div>
      </div>

    {:else if activeDrawer === "filters"}
      <div class="filters-drawer-row">
        <div class="filters-scroll-row" use:horizontalWheel>
          {#each filters as f}
            <button
              type="button"
              class="filter-card"
              class:active={selectedFilter === f.id}
              on:click={() => dispatch("selectFilter", f.id)}
            >
              <div class="filter-sample">
                {#if filterThumbnailUrl}
                  <img src={filterThumbnailUrl} alt="" style="filter: {f.css};" />
                {:else if mediaUrl && !isVideoStory}
                  <img src={mediaUrl} alt="" style="filter: {f.css};" />
                {:else}
                  <div class="filter-sample-fallback" style="filter: {f.css};"></div>
                {/if}
              </div>
              <span class="filter-name">{f.name}</span>
            </button>
          {/each}
        </div>
        <button
          type="button"
          class="drawer-done-btn"
          on:click={() => dispatch("close")}
          title="Готово"
        >
          <img src="/icons/check.svg" alt="" width="18" height="18" />
        </button>
      </div>

    {:else if activeDrawer === "text"}
      <div class="text-drawer-row">
        <div class="bg-dropdown-wrap">
          <button
            type="button"
            class="drawer-dropdown-btn"
            on:click={() => {
              bgDropdownOpen = !bgDropdownOpen;
              if (bgDropdownOpen) fontDropdownOpen = false;
            }}
          >
            <span>
              {textBgOptions.find((b) => b.value === selectedTextBg)?.label || "Фон"}
            </span>
            <img src="/icons/chevron-down.svg" alt="" width="14" height="14" />
          </button>

          {#if bgDropdownOpen}
            <div class="drawer-dropdown-list" transition:fade={{ duration: 120 }}>
              {#each textBgOptions as bgOpt}
                <button
                  type="button"
                  class="dropdown-item"
                  class:active={selectedTextBg === bgOpt.value}
                  on:click={() => {
                    dispatch("setTextBg", bgOpt.value);
                    bgDropdownOpen = false;
                  }}
                >
                  <span>{bgOpt.label}</span>
                </button>
              {/each}
            </div>
          {/if}
        </div>

        <div class="text-drawer-scrollable" use:horizontalWheel>
          <div class="color-swatches-group">
            {#each presetColors as c}
              <button
                type="button"
                class="preset-color-dot"
                class:active={selectedTextColor === c}
                style="background: {c};"
                on:click={() => dispatch("setTextColor", c)}
              ></button>
            {/each}
            <button
              type="button"
              class="preset-color-dot custom-picker-dot"
              on:click={() => dispatch("openColorPicker", "text-color")}
              title="Палитра"
            >
              <img src="/icons/stories/palette.svg" alt="" width="14" height="14" />
            </button>
          </div>
        </div>

        <div class="font-dropdown-wrap">
          <button
            type="button"
            class="drawer-dropdown-btn"
            on:click={() => {
              fontDropdownOpen = !fontDropdownOpen;
              if (fontDropdownOpen) bgDropdownOpen = false;
            }}
          >
            <span style="font-family: {selectedFontFamily};">
              {availableFonts.find((f) => f.family === selectedFontFamily)?.label || availableFonts.find((f) => f.family === selectedFontFamily)?.name || "Шрифт"}
            </span>
            <img src="/icons/chevron-down.svg" alt="" width="14" height="14" />
          </button>

          {#if fontDropdownOpen}
            <div class="drawer-dropdown-list font-list" transition:fade={{ duration: 120 }}>
              {#each availableFonts as font}
                <button
                  type="button"
                  class="dropdown-item"
                  class:active={selectedFontFamily === font.family}
                  on:click={() => {
                    dispatch("setTextFont", font.family);
                    fontDropdownOpen = false;
                  }}
                >
                  <span style="font-family: {font.family};">{font.label || font.name}</span>
                </button>
              {/each}
            </div>
          {/if}
        </div>

        <button
          type="button"
          class="drawer-done-btn"
          on:click={() => dispatch("finishText")}
          title="Готово"
        >
          <img src="/icons/check.svg" alt="" width="18" height="18" />
        </button>
      </div>

    {:else if activeDrawer === "crop"}
      <div class="crop-drawer-row" transition:fly={{ y: disableTransitions ? 0 : 20, duration: disableTransitions ? 0 : 160 }}>
        <button
          type="button"
          class="action-text-btn"
          on:click={() => dispatch("cropCancel")}
        >
          Отмена
        </button>

        <div class="crop-presets-scroll" use:horizontalWheel>
          {#each CROP_PRESETS as preset (preset.id)}
            <button
              type="button"
              class="crop-preset-btn"
              class:is-active={cropAspectMode === preset.id}
              on:click={() => dispatch("selectCropAspect", { id: preset.id, ratio: preset.ratio })}
            >
              {preset.label}
            </button>
          {/each}
        </div>

        {#if cropModified}
          <button
            type="button"
            class="action-text-btn"
            on:click={() => dispatch("cropReset")}
          >
            Сброс
          </button>
        {/if}
        <button
          type="button"
          class="drawer-done-btn"
          on:click={() => dispatch("cropApply")}
          title="Применить"
        >
          <img src="/icons/check.svg" alt="" width="18" height="18" />
        </button>
      </div>
    {/if}
  </div>
{/if}

<style>
  .story-drawer {
    width: 100%;
    display: flex;
    align-items: center;
    box-sizing: border-box;
  }

  .drawing-drawer-wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    width: 100%;
  }

  .drawing-width-popover {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 14px;
    border-radius: 999px;
    background: var(--editor-pill-bg);
    border: 1px solid var(--editor-pill-border);
    min-width: 200px;
  }

  .width-dot-preview {
    border-radius: 50%;
    flex-shrink: 0;
  }

  .drawing-pill-row {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 6px;
    padding: 5px 8px;
    border-radius: 999px;
    background: var(--editor-pill-bg);
    border: 1px solid var(--editor-pill-border);
    width: fit-content;
    max-width: 100%;
    margin: 0 auto;
    overflow-x: auto;
    scrollbar-width: none;
    box-sizing: border-box;
  }
  .drawing-pill-row::-webkit-scrollbar,
  .crop-presets-scroll::-webkit-scrollbar {
    display: none;
  }
  :global([data-scroll-left="1"][data-scroll-right="0"]) {
    -webkit-mask-image: linear-gradient(to right, transparent 0%, black 22px, black 100%);
    mask-image: linear-gradient(to right, transparent 0%, black 22px, black 100%);
  }
  :global([data-scroll-left="0"][data-scroll-right="1"]) {
    -webkit-mask-image: linear-gradient(to right, black 0%, black calc(100% - 22px), transparent 100%);
    mask-image: linear-gradient(to right, black 0%, black calc(100% - 22px), transparent 100%);
  }
  :global([data-scroll-left="1"][data-scroll-right="1"]) {
    -webkit-mask-image: linear-gradient(to right, transparent 0%, black 22px, black calc(100% - 22px), transparent 100%);
    mask-image: linear-gradient(to right, transparent 0%, black 22px, black calc(100% - 22px), transparent 100%);
  }

  .pill-tool-btn {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--viewer-text);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.14s ease, transform 0.12s ease, opacity 0.14s ease;
  }
  .pill-tool-btn:hover:not(:disabled) {
    background: var(--viewer-control-hover);
  }
  .pill-tool-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .pill-tool-btn.is-active {
    background: var(--editor-tool-active-bg);
  }
  .pill-tool-btn.is-active img {
    filter: brightness(0);
  }

  .pill-divider {
    width: 1px;
    height: 20px;
    background: var(--editor-pill-border);
    flex-shrink: 0;
  }

  .color-wheel-ring {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    padding: 2.5px;
    box-sizing: border-box;
    background: conic-gradient(#ff3b30, #ff9500, #ffcc00, #34c759, #00c7be, #007aff, #5856d6, #ff2d55, #ff3b30);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .color-wheel-dot {
    width: 100%;
    height: 100%;
    border-radius: 50%;
    border: 2px solid var(--editor-bg);
    box-sizing: border-box;
  }

  .brush-slider {
    flex: 1;
    min-width: 110px;
    accent-color: var(--accent-primary);
  }

  .action-text-btn {
    padding: 6px 12px;
    border-radius: 8px;
    background: var(--viewer-pill-bg);
    border: none;
    color: var(--viewer-text);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 600;
    cursor: pointer;
    transition: background 0.16s;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .action-text-btn:hover:not(:disabled) {
    background: var(--viewer-control-hover);
  }
  .action-text-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .drawer-done-btn {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: var(--accent-primary);
    border: none;
    color: var(--accent-contrast);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    margin-left: 2px;
    transition: transform 0.14s ease, background 0.14s ease;
  }
  .drawer-done-btn:active {
    transform: scale(0.92);
  }

  .filters-drawer-row {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
  }

  .filters-scroll-row {
    display: flex;
    align-items: center;
    gap: 12px;
    overflow-x: auto;
    scrollbar-width: none;
    justify-content: flex-start;
    padding: 2px 4px;
    flex: 1;
    min-width: 0;
  }
  .filters-scroll-row::-webkit-scrollbar {
    display: none;
  }

  .filter-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    background: transparent;
    border: none;
    cursor: pointer;
    color: var(--viewer-text-muted);
    font-size: var(--font-size-caption-dynamic, 11px);
    padding: 2px;
    border-radius: 8px;
    transition: transform 0.15s, color 0.15s;
    flex-shrink: 0;
  }
  .filter-card:hover {
    color: var(--viewer-text);
    transform: translateY(-2px);
  }
  .filter-card.active {
    color: var(--accent-primary);
  }

  .filter-sample {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    overflow: hidden;
    border: 2px solid transparent;
    transition: border-color 0.15s;
    background: var(--editor-bg);
  }
  .filter-card.active .filter-sample {
    border-color: var(--accent-primary);
  }
  .filter-sample img,
  .filter-sample-fallback {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .filter-sample-fallback {
    background: linear-gradient(135deg, #f59e0b, #ec4899);
  }

  .text-drawer-row {
    display: flex;
    align-items: center;
    gap: 8px;
    position: relative;
    width: 100%;
  }

  .text-drawer-scrollable {
    display: flex;
    align-items: center;
    gap: 10px;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    flex: 1;
    min-width: 0;
  }
  .text-drawer-scrollable::-webkit-scrollbar {
    display: none;
  }

  .bg-dropdown-wrap,
  .font-dropdown-wrap {
    position: relative;
    flex-shrink: 0;
  }

  .drawer-dropdown-btn {
    background: var(--viewer-pill-bg);
    border: 1px solid var(--viewer-control-border);
    color: var(--viewer-text);
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 500;
    padding: 6px 10px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    white-space: nowrap;
  }

  .drawer-dropdown-list {
    position: absolute;
    bottom: 100%;
    left: 0;
    margin-bottom: 8px;
    background: var(--dropout-bg);
    border: 1px solid var(--viewer-control-border);
    border-radius: 10px;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 130px;
    max-height: 200px;
    overflow-y: auto;
    z-index: var(--z-dropdown);
  }

  .drawer-dropdown-list.font-list {
    left: auto;
    right: 0;
  }

  .dropdown-item {
    width: 100%;
    background: transparent;
    border: none;
    color: var(--viewer-text-muted);
    font-size: var(--font-size-caption-dynamic, 12px);
    padding: 6px 12px;
    border-radius: 6px;
    cursor: pointer;
    text-align: left;
    white-space: nowrap;
  }
  .dropdown-item:hover, .dropdown-item.active {
    background: var(--viewer-control-hover);
    color: var(--viewer-text);
  }

  .crop-drawer-row .drawer-done-btn,
  .filters-drawer-row .drawer-done-btn,
  .text-drawer-row .drawer-done-btn {
    margin-left: auto;
  }

  .color-swatches-group {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 2px 4px;
  }

  .preset-color-dot {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: 2px solid var(--viewer-control-border, rgba(255, 255, 255, 0.25));
    padding: 0;
    cursor: pointer;
    flex-shrink: 0;
    transition: transform 0.14s ease, border-color 0.14s ease;
  }

  .preset-color-dot.active {
    transform: scale(1.14);
    border-color: var(--viewer-text);
  }

  .custom-picker-dot {
    background: var(--viewer-pill-bg);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .crop-drawer-row {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
  }

  .crop-presets-scroll {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .crop-presets-scroll::-webkit-scrollbar {
    display: none;
  }

  .crop-preset-btn {
    padding: 5px 10px;
    border-radius: 999px;
    border: 1px solid var(--viewer-control-border, rgba(255, 255, 255, 0.2));
    background: var(--viewer-pill-bg, rgba(255, 255, 255, 0.08));
    color: var(--viewer-text-muted, rgba(255, 255, 255, 0.72));
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }
  .crop-preset-btn.is-active {
    background: var(--accent-primary);
    border-color: var(--accent-primary);
    color: var(--accent-contrast, #ffffff);
  }
</style>