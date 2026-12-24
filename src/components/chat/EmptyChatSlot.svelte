<script>
  import ChatBackgroundLayer from "$components/chat/ChatBackgroundLayer.svelte";
  import SnowOverlay from "$components/common/SnowOverlay.svelte";
  import { effectiveSnowConfig } from "$lib/stores/clientSettings";
</script>

<div class="empty-chat-slot" aria-label="Чат не выбран">
  <ChatBackgroundLayer />
  {#if $effectiveSnowConfig.active && $effectiveSnowConfig.scope === "chats"}
    <SnowOverlay scope="chats" />
  {/if}
  <div class="empty-pill-wrap">
    <div class="empty-pill">Выберите чат, чтобы начать общение</div>
  </div>
</div>

<style>
  .empty-chat-slot {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    background-color: var(--empty-slot-bg, var(--bg-chat));
    isolation: isolate;
    user-select: none;
  }

  .empty-pill-wrap {
    position: relative;
    z-index: var(--z-base, 1);
    padding: 0 20px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .empty-pill {
    padding: 8px 16px;
    border-radius: var(--pill-border-radius, 12px);
    background: var(--empty-slot-pill-bg, var(--pill-bg));
    color: var(--empty-slot-pill-text, var(--text-primary));
    font-size: var(--font-size-subtitle-dynamic, 13px);
    line-height: var(--line-height-subtitle-dynamic, 18px);
    font-weight: 500;
    text-align: center;
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
  }
</style>
