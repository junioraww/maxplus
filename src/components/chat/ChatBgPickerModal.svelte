<script>
  import { createEventDispatcher } from "svelte";
  import { activeThemeId } from "$lib/stores/theme";
  import {
    CHAT_BG_THEMES,
    chatBackgroundsStore,
    setChatThemeBg,
    clearChatBg,
  } from "$lib/stores/chatBackgrounds";

  export let open = false;
  export let chatId = null;

  const dispatch = createEventDispatcher();

  $: isLight = $activeThemeId === "light";
  $: perChat = chatId != null ? $chatBackgroundsStore.chats?.[String(chatId)] : null;
  $: currentThemeId = perChat?.kind === "theme" ? perChat.themeId : null;

  async function selectTheme(id) {
    if (chatId == null) return;
    await setChatThemeBg(chatId, id);
    dispatch("close");
  }

  async function handleReset() {
    if (chatId == null) return;
    await clearChatBg(chatId);
    dispatch("close");
  }

  function handlePickPhoto() {
    dispatch("pickPhoto");
    dispatch("close");
  }
</script>

{#if open}
  <div class="cbg-backdrop" on:click={() => dispatch("close")} role="presentation"></div>
  <div class="cbg-sheet" role="dialog" aria-modal="true" aria-label="Фон чата">
    <div class="cbg-header">
      <span class="cbg-title">Фон чата</span>
      <button type="button" class="cbg-close" on:click={() => dispatch("close")} aria-label="Закрыть">✕</button>
    </div>

    <div class="cbg-grid">
      {#each CHAT_BG_THEMES as item (item.id)}
        {@const pal = isLight ? item.light : item.dark}
        {@const selected = currentThemeId === item.id}
        <button
          type="button"
          class="cbg-card"
          class:selected
          on:click={() => selectTheme(item.id)}
        >
          <div class="cbg-thumb" style="background: {pal.gradient};">
            {#if pal.radial && pal.radial !== "none"}
              <div class="cbg-radial" style="background: {pal.radial};"></div>
            {/if}
            {#if item.pattern}
              <div
                class="cbg-pattern"
                style="
                  background: {pal.patternBg};
                  -webkit-mask-image: url('{item.pattern}');
                  mask-image: url('{item.pattern}');
                "
              ></div>
            {/if}
            {#if selected}
              <div class="cbg-check">✓</div>
            {/if}
          </div>
          <span class="cbg-name">{item.label}</span>
        </button>
      {/each}
    </div>

    <div class="cbg-actions">
      <button type="button" class="cbg-btn primary" on:click={handlePickPhoto}>
        Выбрать своё фото
      </button>
      {#if perChat}
        <button type="button" class="cbg-btn secondary" on:click={handleReset}>
          Сбросить (как во всех чатах)
        </button>
      {/if}
    </div>
  </div>
{/if}

<style>
  .cbg-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-sheet-backdrop, 6);
    background: rgba(0, 0, 0, 0.5);
  }

  .cbg-sheet {
    position: fixed;
    left: 50%;
    bottom: 0;
    transform: translateX(-50%);
    width: 100%;
    max-width: 520px;
    max-height: 78vh;
    overflow-y: auto;
    z-index: var(--z-sheet, 7);
    background: var(--bg-surface, #1b1c22);
    border-top-left-radius: 20px;
    border-top-right-radius: 20px;
    padding: 14px 16px calc(16px + var(--safe-bottom, 0px));
    box-sizing: border-box;
    border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
    color: var(--text-primary, #fff);
  }

  .cbg-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 12px;
  }

  .cbg-title {
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 600;
  }

  .cbg-close {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    border: none;
    background: var(--bg-hover, rgba(255, 255, 255, 0.08));
    color: var(--text-primary, #fff);
    cursor: pointer;
  }

  .cbg-grid {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 10px;
    margin-bottom: 14px;
  }

  @media (max-width: 440px) {
    .cbg-grid {
      grid-template-columns: repeat(3, 1fr);
    }
  }

  .cbg-card {
    background: none;
    border: none;
    padding: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    color: var(--text-secondary);
  }

  .cbg-thumb {
    position: relative;
    width: 100%;
    aspect-ratio: 3 / 4;
    border-radius: 12px;
    overflow: hidden;
    border: 2px solid transparent;
  }

  .cbg-card.selected .cbg-thumb {
    border-color: var(--accent-primary, #248bfe);
  }

  .cbg-radial,
  .cbg-pattern {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .cbg-pattern {
    -webkit-mask-repeat: repeat;
    mask-repeat: repeat;
    -webkit-mask-size: 95px 95px;
    mask-size: 95px 95px;
  }

  .cbg-check {
    position: absolute;
    top: 5px;
    right: 5px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--accent-primary, #248bfe);
    color: #fff;
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .cbg-name {
    font-size: var(--font-size-caption-dynamic, 11px);
    text-align: center;
    line-height: 1.2;
  }

  .cbg-actions {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .cbg-btn {
    width: 100%;
    height: 42px;
    border-radius: 12px;
    border: none;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    cursor: pointer;
  }

  .cbg-btn.primary {
    background: var(--accent-primary, #248bfe);
    color: #fff;
  }

  .cbg-btn.secondary {
    background: var(--bg-hover, rgba(255, 255, 255, 0.08));
    color: var(--text-primary, #fff);
  }
</style>
