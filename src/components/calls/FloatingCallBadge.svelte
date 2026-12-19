<script>
  import { activeCall, patchCallState, CALL_PHASE } from '$lib/stores/calls';
  import { CallService } from '$lib/services/CallService';
  import { onDestroy } from 'svelte';
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import CallTopWave from '$components/calls/CallTopWave.svelte';

  let elapsed = 0;
  let elapsedTimer;
  let waveMaskUrl = '';

  $: ({ phase, peerName, muted, isGroup, roomName, startedAt, minimized } = $activeCall);
  $: visible = Boolean(minimized) && (phase === CALL_PHASE.ACTIVE || phase === CALL_PHASE.CONNECTING || phase === CALL_PHASE.OUTGOING);
  $: isCallActive = phase === CALL_PHASE.ACTIVE;

  $: if (phase === CALL_PHASE.ACTIVE && !elapsedTimer) {
    const start = startedAt || Date.now();
    elapsed = Math.max(0, Math.floor((Date.now() - start) / 1000));
    elapsedTimer = setInterval(() => {
      const s = startedAt || start;
      elapsed = Math.max(0, Math.floor((Date.now() - s) / 1000));
    }, 1000);
  } else if (phase !== CALL_PHASE.ACTIVE) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
    elapsed = 0;
  }

  onDestroy(() => {
    if (elapsedTimer) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  });

  function formatDuration(s) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  function handleExpand() {
    patchCallState({ minimized: false });
  }

  async function quickHangup(e) {
    e.stopPropagation();
    e.preventDefault();
    await CallService.hangup();
  }

  async function quickMute(e) {
    e.stopPropagation();
    e.preventDefault();
    await CallService.toggleMute();
  }
</script>

{#if visible}
  <CallTopWave bind:maskUrl={waveMaskUrl} />
  <div
    class="call-indicator-bar"
    class:call-indicator-bar--active={isCallActive}
    style={waveMaskUrl ? `-webkit-mask-image: url(${waveMaskUrl}); mask-image: url(${waveMaskUrl});` : ''}
    in:fly={{ y: -96, duration: 250, easing: cubicOut }}
    out:fly={{ y: -96, duration: 180, easing: cubicOut }}
    on:click={handleExpand}
    on:keydown={(e) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.key === ' ') e.preventDefault();
        handleExpand();
      }
    }}
    role="button"
    tabindex="0"
    aria-label="Вернуться к звонку"
  >
    <div class="indicator-shine" aria-hidden="true"></div>

    <button
      type="button"
      class="indicator-btn indicator-btn--mic"
      class:indicator-btn--selected={muted}
      on:click={quickMute}
      aria-label={muted ? 'Включить микрофон' : 'Выключить микрофон'}
    >
      <img src={muted ? '/icons/mic-off.svg' : '/icons/mic.svg'} alt="" width="20" height="20" />
    </button>

    <div class="indicator-center">
      <span class="indicator-title">{isGroup ? (roomName || peerName || 'Групповой звонок') : (peerName || 'Звонок')}</span>
      <span class="indicator-time">
        {#if isCallActive}
          {formatDuration(elapsed)}
        {:else if phase === CALL_PHASE.OUTGOING}
          Вызов...
        {:else}
          Подключение...
        {/if}
        {#if $activeCall.isRecording}
          <span class="rec-dot-floating" title="Запись"></span>
        {/if}
      </span>
    </div>

    <button
      type="button"
      class="indicator-btn indicator-btn--hangup"
      on:click={quickHangup}
      aria-label="Завершить звонок"
    >
      <img src="/icons/call-end.svg" alt="" width="20" height="20" />
    </button>
  </div>
{/if}

<style>
  .call-indicator-bar {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    z-index: var(--z-call-banner, 115);
    min-height: calc(68px + var(--safe-top, 0px));
    padding: calc(6px + var(--safe-top, 0px)) 12px 16px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: var(--call-shine-dial);
    background-size: 160% 160%;
    animation: callGradientShift 12s ease-in-out infinite, waveMaskSlide 4.5s linear infinite;
    -webkit-mask-repeat: repeat-x;
    mask-repeat: repeat-x;
    -webkit-mask-size: 100% 100%;
    mask-size: 100% 100%;
    cursor: pointer;
    overflow: hidden;
    user-select: none;
    -webkit-user-select: none;
    touch-action: manipulation;
  }

  @keyframes waveMaskSlide {
    0% { -webkit-mask-position: 0 0; mask-position: 0 0; }
    100% { -webkit-mask-position: 100vw 0; mask-position: 100vw 0; }
  }

  .call-indicator-bar--active {
    background: var(--call-shine-active);
    background-size: 160% 160%;
  }

  .indicator-shine {
    position: absolute;
    inset: 0;
    background: var(--call-shine-highlight);
    background-size: 200% 100%;
    animation: callShineSweep 4.5s linear infinite;
    pointer-events: none;
  }

  .indicator-btn {
    position: relative;
    z-index: var(--z-base, 1);
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: none;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    padding: 0;
    touch-action: manipulation;
    transition: transform 0.12s ease, background 0.15s ease;
  }

  .indicator-btn:active {
    transform: scale(0.9);
  }

  .indicator-btn img {
    filter: brightness(0) invert(1);
    pointer-events: none;
  }

  .indicator-btn--mic {
    background: var(--call-indicator-btn-bg, rgba(0, 0, 0, 0.26));
  }

  .indicator-btn--selected {
    background: var(--call-btn-selected, #ffffff);
  }

  .indicator-btn--selected img {
    filter: brightness(0);
  }

  .indicator-btn--hangup {
    background: var(--call-btn-negative, #ce4257);
  }

  .indicator-center {
    position: relative;
    z-index: var(--z-base, 1);
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: 1px;
  }

  .indicator-title {
    font-size: var(--font-size-subtitle, 13px);
    font-weight: var(--font-weight-title, 600);
    color: var(--call-text-primary, #ffffff);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }

  .indicator-time {
    font-size: var(--font-size-subtitle, 13px);
    font-weight: var(--font-weight-medium, 500);
    color: var(--text-secondary, rgba(255, 255, 255, 0.85));
    font-variant-numeric: tabular-nums;
    display: inline-flex;
    align-items: center;
  }

  .rec-dot-floating {
    display: inline-block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--call-btn-negative, #ce4257);
    margin-left: 5px;
    animation: recPulseFloating 1.2s infinite;
  }

  @keyframes recPulseFloating {
    0%, 100% { opacity: 0.8; transform: scale(0.9); }
    50% { opacity: 1; transform: scale(1.2); }
  }
</style>
