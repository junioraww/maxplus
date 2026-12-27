<script>
  import { createEventDispatcher, onMount, onDestroy, tick } from "svelte";
  import AnimojiMedia from "$components/ChatWindow/Stickers/AnimojiMedia.svelte";
  import { animojisById, animojisByEmoji } from "$lib/stores/animoji";
  import { clientSettings } from "$lib/stores/clientSettings";
  import {
    reactionAnimojiIds,
    ensureReactionsLoaded,
    resolveReactionAnimoji,
    consumeRecentLocalReaction,
  } from "$lib/stores/reactions";

  export let info;
  export let msgId = null;
  export let isMe = false;

  const dispatch = createEventDispatcher();
  let stripEl;
  let playTriggers = {};
  let playStartedAt = {};
  let burstActive = {};
  let burstCoords = {};
  let burstTimers = new Map();
  let prevMsgId = msgId;
  let prevYourReaction = info?.yourReaction || null;

  function portalBurst(node) {
    if (typeof document === "undefined") return {};
    const host = stripEl?.closest(".message-list-inner") || document.body;
    host.appendChild(node);
    return {
      destroy() {
        if (node.parentNode) {
          node.parentNode.removeChild(node);
        }
      },
    };
  }

  onMount(() => {
    ensureReactionsLoaded().catch(() => {});
    if (info?.yourReaction && consumeRecentLocalReaction(msgId, info.yourReaction)) {
      triggerEffect(info.yourReaction);
    }
  });

  onDestroy(() => {
    for (const timer of burstTimers.values()) {
      clearTimeout(timer);
    }
    burstTimers.clear();
  });

  function resetBursts() {
    for (const timer of burstTimers.values()) {
      clearTimeout(timer);
    }
    burstTimers.clear();
    burstActive = {};
  }

  function clearBurst(reaction) {
    const existing = burstTimers.get(reaction);
    if (existing) {
      clearTimeout(existing);
      burstTimers.delete(reaction);
    }
    if (burstActive[reaction]) {
      burstActive = { ...burstActive, [reaction]: false };
    }
  }

  async function triggerEffect(reaction) {
    if (!reaction) return;
    const animationsAllowed =
      Boolean($clientSettings.animojiEnabled) &&
      Boolean($clientSettings.animationsEnabled) &&
      !$clientSettings.reducedMotion;
    if (!animationsAllowed) return;
    const now = performance.now();
    playTriggers = { ...playTriggers, [reaction]: (playTriggers[reaction] || 0) + 1 };
    playStartedAt = { ...playStartedAt, [reaction]: now };
    const animoji = resolveReactionAnimoji(reaction, $reactionAnimojiIds, $animojisById, $animojisByEmoji);
    if (!animoji?.lottiePlayUrl) return;
    await tick();
    if (!stripEl) return;
    const buttons = stripEl.querySelectorAll("[data-reaction]");
    let targetEl = null;
    for (const btn of buttons) {
      if (btn.getAttribute("data-reaction") === reaction) {
        targetEl = btn.querySelector(".emoji-wrap") || btn;
        break;
      }
    }
    if (!targetEl) return;
    const rect = targetEl.getBoundingClientRect();
    const innerEl = stripEl.closest(".message-list-inner");
    const innerRect = innerEl ? innerEl.getBoundingClientRect() : null;
    burstCoords = {
      ...burstCoords,
      [reaction]: {
        x: rect.left + rect.width / 2 - (innerRect ? innerRect.left : 0),
        y: rect.top + rect.height / 2 - (innerRect ? innerRect.top : 0),
        fixed: !innerRect,
      },
    };
    const existing = burstTimers.get(reaction);
    if (existing) clearTimeout(existing);
    burstActive = { ...burstActive, [reaction]: true };
    const timer = setTimeout(() => {
      clearBurst(reaction);
    }, 4000);
    burstTimers.set(reaction, timer);
  }

  $: {
    const cur = info?.yourReaction || null;
    if (msgId !== prevMsgId) {
      prevMsgId = msgId;
      prevYourReaction = cur;
      resetBursts();
    } else {
      if (cur && cur !== prevYourReaction) {
        if (consumeRecentLocalReaction(msgId, cur)) {
          triggerEffect(cur);
        }
      }
      prevYourReaction = cur;
    }
  }

  function handleClick(e, reaction) {
    e.stopPropagation();
    if (info?.yourReaction !== reaction) {
      prevYourReaction = reaction;
      triggerEffect(reaction);
    }
    dispatch("react", { reaction, msgId });
  }
</script>

{#if info?.counters && info.counters.length > 0}
  <div class="reactions-strip" class:is-me={isMe} data-msg-id={msgId} bind:this={stripEl}>
    {#each info.counters as entry (entry.reaction)}
      {@const isYour = info.yourReaction === entry.reaction}
      {@const animoji = resolveReactionAnimoji(entry.reaction, $reactionAnimojiIds, $animojisById, $animojisByEmoji)}
      <button
        type="button"
        class="reaction-bubble-chip"
        class:is-your={isYour}
        data-reaction={entry.reaction}
        on:click={(e) => handleClick(e, entry.reaction)}
        aria-label="Reaction {entry.reaction}"
      >
        <span class="emoji-wrap">
          {#if animoji}
            <AnimojiMedia
              animojiId={animoji.id}
              lottieUrl={animoji.lottieUrl}
              iconUrl={animoji.iconUrl}
              emoji={entry.reaction}
              size={18}
              autoplay={false}
              loop={false}
              playTrigger={playTriggers[entry.reaction] || 0}
              startedAt={playStartedAt[entry.reaction] || 0}
            />
            {#if burstActive[entry.reaction] && animoji.lottiePlayUrl && burstCoords[entry.reaction]}
              <span
                class="reaction-burst-portal"
                class:is-fixed={burstCoords[entry.reaction].fixed}
                use:portalBurst
                style="left: {burstCoords[entry.reaction].x}px; top: {burstCoords[entry.reaction].y}px;"
              >
                <AnimojiMedia
                  lottieUrl={animoji.lottiePlayUrl}
                  emoji=""
                  size={160}
                  autoplay={true}
                  loop={false}
                  playTrigger={playTriggers[entry.reaction] || 0}
                  startedAt={playStartedAt[entry.reaction] || 0}
                  on:complete={() => clearBurst(entry.reaction)}
                />
              </span>
            {/if}
          {:else}
            <span class="emoji">{entry.reaction}</span>
          {/if}
        </span>
        <span class="amount">{entry.count}</span>
      </button>
    {/each}
  </div>
{/if}

<style>
  .reactions-strip {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 6px;
    user-select: none;
    -webkit-user-select: none;
  }

  .reactions-strip.is-me {
    justify-content: flex-end;
  }

  .reaction-bubble-chip {
    background: var(--reaction-chip-bg, rgba(255, 255, 255, 0.1));
    border: none;
    border-radius: 14px;
    height: 28px;
    padding: 0 10px;
    display: inline-flex;
    align-items: center;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    gap: 4px;
    cursor: pointer;
    overflow: visible;
    color: var(--reaction-chip-text, rgba(255, 255, 255, 0.92));
    transition: transform 0.12s cubic-bezier(0.34, 1.56, 0.64, 1), background-color 0.18s ease, color 0.18s ease;
    outline: none;
    -webkit-tap-highlight-color: transparent;
  }

  .reaction-bubble-chip:hover {
    background: var(--reaction-chip-hover-bg, rgba(255, 255, 255, 0.16));
  }

  .reaction-bubble-chip:active {
    transform: scale(0.95);
  }

  .reaction-bubble-chip.is-your {
    background: var(--accent-color, #8b5cf6);
    color: var(--text-on-accent, #ffffff);
  }

  .reaction-bubble-chip.is-your:hover {
    filter: brightness(1.08);
    background: var(--accent-color, #8b5cf6);
  }

  .emoji-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
  }

  :global(.reaction-burst-portal) {
    position: absolute;
    transform: translate(-50%, -50%);
    pointer-events: none;
    z-index: 50;
  }

  :global(.reaction-burst-portal.is-fixed) {
    position: fixed;
    z-index: var(--z-dropdown, 90);
  }

  .reaction-bubble-chip .emoji {
    font-size: var(--font-size-body-dynamic, 16px);
    line-height: 1;
  }

  .reaction-bubble-chip .amount {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    line-height: 1;
  }
</style>
