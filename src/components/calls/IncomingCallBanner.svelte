<script>
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { activeCall, patchCallState, CALL_PHASE } from '$lib/stores/calls';
  import { CallService } from '$lib/services/CallService';
  import Avatar from '$components/main/Avatar.svelte';
  import CallTopWave from '$components/calls/CallTopWave.svelte';

  $: ({ phase, callType, peerId, peerName, peerAvatar, incomingExpanded } = $activeCall);
  $: visible = phase === CALL_PHASE.INCOMING && !incomingExpanded;

  let waveMaskUrl = '';

  function expandIncoming() {
    patchCallState({ incomingExpanded: true, minimized: false });
  }

  async function onAccept(e) {
    e.stopPropagation();
    e.preventDefault();
    patchCallState({ incomingExpanded: true, minimized: false });
    await CallService.acceptIncoming();
  }

  function onDecline(e) {
    e.stopPropagation();
    e.preventDefault();
    try {
      CallService.declineIncoming();
    } catch {}
  }
</script>

{#if visible}
  <CallTopWave bind:maskUrl={waveMaskUrl} />
  <div
    class="incoming-top-bar"
    style={waveMaskUrl ? `-webkit-mask-image: url(${waveMaskUrl}); mask-image: url(${waveMaskUrl});` : ''}
    in:fly={{ y: -96, duration: 250, easing: cubicOut }}
    out:fly={{ y: -96, duration: 200, easing: cubicOut }}
    on:click={expandIncoming}
    on:keydown={(e) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.key === ' ') e.preventDefault();
        expandIncoming();
      }
    }}
    role="button"
    tabindex="0"
    aria-label="Входящий звонок, нажмите чтобы открыть"
  >
    <div class="shine-sweep" aria-hidden="true"></div>

    <div class="bar-avatar">
      <Avatar
        contactId={peerId}
        src={peerAvatar}
        title={peerName}
        size={40}
        showOnline={false}
      />
      <span class="bar-pulse"></span>
    </div>

    <div class="bar-info">
      <span class="bar-name">{peerName || 'Входящий звонок'}</span>
    </div>

    <div class="bar-actions">
      <button
        type="button"
        class="bar-btn bar-btn--decline"
        on:click={onDecline}
        aria-label="Отклонить"
      >
        <img src="/icons/call-end.svg" alt="" width="20" height="20" />
      </button>
      <button
        type="button"
        class="bar-btn bar-btn--accept"
        on:click={onAccept}
        aria-label="Принять"
      >
        <img
          src={callType === 'video' ? '/icons/video.svg' : '/icons/call-accept.svg'}
          alt=""
          width="20"
          height="20"
        />
      </button>
    </div>
  </div>
{/if}

<style>
  .incoming-top-bar {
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

  .shine-sweep {
    position: absolute;
    inset: 0;
    background: var(--call-shine-highlight);
    background-size: 200% 100%;
    animation: callShineSweep 4.5s linear infinite;
    pointer-events: none;
  }

  .bar-avatar {
    position: relative;
    z-index: var(--z-base, 1);
    width: 40px;
    height: 40px;
    border-radius: 50%;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .bar-pulse {
    position: absolute;
    inset: -3px;
    border-radius: 50%;
    border: 2px solid var(--call-text-primary, #ffffff);
    animation: barRing 1.6s ease-out infinite;
    pointer-events: none;
  }

  @keyframes barRing {
    0% { transform: scale(0.95); opacity: 0.85; }
    100% { transform: scale(1.25); opacity: 0; }
  }

  .bar-info {
    position: relative;
    z-index: var(--z-base, 1);
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .bar-name {
    font-size: var(--font-size-body-compact, 15px);
    font-weight: var(--font-weight-title, 600);
    color: var(--call-text-primary, #ffffff);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .bar-actions {
    position: relative;
    z-index: var(--z-base, 1);
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .bar-btn {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: none;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    touch-action: manipulation;
    transition: transform 0.12s ease;
    box-shadow: var(--shadow-card, 0 8px 24px rgba(0, 0, 0, 0.35));
  }

  .bar-btn:active {
    transform: scale(0.9);
  }

  .bar-btn img {
    filter: brightness(0) invert(1);
    pointer-events: none;
  }

  .bar-btn--decline {
    background: var(--call-btn-negative, #ce4257);
  }

  .bar-btn--accept {
    background: var(--call-btn-positive, #2bc644);
  }
</style>
