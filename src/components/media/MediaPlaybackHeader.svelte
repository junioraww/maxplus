<script>
  import { onMount, onDestroy } from 'svelte';
  import { openDialog } from '$lib/services/layerManager';
  import MediaPlaylistModal from '$components/media/MediaPlaylistModal.svelte';
  import {
    activeMedia,
    mediaPlaylist,
    togglePlayPause,
    stopCurrentMedia,
    seekMedia,
    cyclePlaybackSpeed,
    snapSpeed,
    setPlaybackSpeed,
    toggleMediaMute,
    setMediaVolume,
    buildChatPlaylist,
    playPrevMedia,
    playNextMedia,
  } from '$lib/stores/mediaPlayback';

  export let isChatHeader = false;

  let trackEl;
  let isSeeking = false;
  let seekRatio = 0;
  let animId = null;
  let smoothTime = 0;

  let isDraggingSpeed = false;
  let speedDragStartX = 0;
  let speedDragStartVal = 1.0;

  let isDraggingVolume = false;
  let volDragStartY = 0;
  let volDragStartVal = 1.0;

  $: currentTrack = $activeMedia;
  $: isPlaying = currentTrack?.isPlaying ?? false;
  $: duration = currentTrack?.duration || 0;
  $: activeId = currentTrack?.id;
  $: currentSpeed = currentTrack?.speed ?? 1.0;
  $: currentVolume = currentTrack?.volume ?? 1.0;
  $: currentMuted = currentTrack?.muted || currentVolume === 0;

  $: playlistItems = $mediaPlaylist?.items || [];
  $: playlistIndex = $mediaPlaylist?.currentIndex ?? -1;
  $: playlistCount = playlistItems.length;

  $: progressPercent = isSeeking
    ? seekRatio * 100
    : duration > 0
      ? Math.min(100, Math.max(0, (smoothTime / duration) * 100))
      : 0;

  $: if (isPlaying || isSeeking) {
    if (!animId) {
      startSmoothTicker();
    }
  } else {
    if (animId) {
      cancelAnimationFrame(animId);
      animId = null;
    }
  }

  onMount(() => {
    if (isPlaying || isSeeking) {
      startSmoothTicker();
    }
  });

  onDestroy(() => {
    if (animId) cancelAnimationFrame(animId);
    window.removeEventListener('pointermove', handleTrackPointerMove);
    window.removeEventListener('pointerup', handleTrackPointerUp);
    window.removeEventListener('pointercancel', handleTrackPointerUp);
    window.removeEventListener('pointermove', handleSpeedPointerMove);
    window.removeEventListener('pointerup', handleSpeedPointerUp);
    window.removeEventListener('pointercancel', handleSpeedPointerUp);
    window.removeEventListener('pointermove', handleVolumePointerMove);
    window.removeEventListener('pointerup', handleVolumePointerUp);
    window.removeEventListener('pointercancel', handleVolumePointerUp);
  });

  function startSmoothTicker() {
    if (animId) {
      cancelAnimationFrame(animId);
      animId = null;
    }
    let lastRealTime = 0;
    let lastAnchor = performance.now();

    const tick = (now) => {
      if (!isPlaying && !isSeeking) {
        animId = null;
        return;
      }
      if (!isSeeking && currentTrack) {
        const targetTime = currentTrack.currentTime || 0;
        if (Math.abs(targetTime - lastRealTime) > 0.05) {
          lastRealTime = targetTime;
          lastAnchor = now;
          smoothTime = targetTime;
        } else if (isPlaying && lastRealTime > 0) {
          const rate = currentSpeed || 1.0;
          const elapsed = ((now - lastAnchor) / 1000) * rate;
          const maxDur = duration || currentTrack.duration || 0;
          const est = lastRealTime + elapsed;
          smoothTime = maxDur > 0 ? Math.min(maxDur, Math.max(0, est)) : est;
        } else {
          smoothTime = targetTime;
        }
      }
      animId = requestAnimationFrame(tick);
    };
    animId = requestAnimationFrame(tick);
  }

  function formatTime(sec) {
    if (!sec || isNaN(sec)) return '0:00';
    const total = Math.round(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function handleTrackPointerDown(e) {
    if (e.button !== 0 || !trackEl) return;
    e.preventDefault();
    e.stopPropagation();
    isSeeking = true;
    try {
      trackEl.setPointerCapture(e.pointerId);
    } catch {}
    updateSeekFromPointer(e);
    window.addEventListener('pointermove', handleTrackPointerMove, { passive: false });
    window.addEventListener('pointerup', handleTrackPointerUp);
    window.addEventListener('pointercancel', handleTrackPointerUp);
  }

  function updateSeekFromPointer(e) {
    if (!trackEl) return;
    const rect = trackEl.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekRatio = ratio;
    smoothTime = ratio * duration;
  }

  function handleTrackPointerMove(e) {
    if (!isSeeking) return;
    e.preventDefault();
    e.stopPropagation();
    updateSeekFromPointer(e);
  }

  function handleTrackPointerUp(e) {
    if (!isSeeking) return;
    isSeeking = false;
    if (e) {
      updateSeekFromPointer(e);
      try {
        if (trackEl && e.pointerId != null) {
          trackEl.releasePointerCapture(e.pointerId);
        }
      } catch {}
    }
    if (activeId) {
      seekMedia(activeId, seekRatio * duration);
    }
    window.removeEventListener('pointermove', handleTrackPointerMove);
    window.removeEventListener('pointerup', handleTrackPointerUp);
    window.removeEventListener('pointercancel', handleTrackPointerUp);
  }

  let speedTargetEl = null;

  function handleSpeedPointerDown(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (isSeeking) {
      handleTrackPointerUp();
    }
    isDraggingSpeed = true;
    speedDragStartX = e.clientX;
    speedDragStartVal = currentSpeed;
    speedTargetEl = e.currentTarget;
    try {
      speedTargetEl.setPointerCapture(e.pointerId);
    } catch {}
    window.addEventListener('pointermove', handleSpeedPointerMove, { passive: false });
    window.addEventListener('pointerup', handleSpeedPointerUp);
    window.addEventListener('pointercancel', handleSpeedPointerUp);
  }

  function handleSpeedPointerMove(e) {
    if (!isDraggingSpeed) return;
    e.preventDefault();
    e.stopPropagation();
    const deltaX = e.clientX - speedDragStartX;
    const change = deltaX / 100;
    const newSpeed = snapSpeed(speedDragStartVal + change);
    setPlaybackSpeed(newSpeed);
  }

  function handleSpeedPointerUp(e) {
    isDraggingSpeed = false;
    if (e && speedTargetEl) {
      try {
        speedTargetEl.releasePointerCapture(e.pointerId);
      } catch {}
    }
    speedTargetEl = null;
    window.removeEventListener('pointermove', handleSpeedPointerMove);
    window.removeEventListener('pointerup', handleSpeedPointerUp);
    window.removeEventListener('pointercancel', handleSpeedPointerUp);
  }

  let volTargetEl = null;

  function handleVolumePointerDown(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    isDraggingVolume = true;
    volDragStartY = e.clientY;
    volDragStartVal = currentVolume;
    volTargetEl = e.currentTarget;
    try {
      volTargetEl.setPointerCapture(e.pointerId);
    } catch {}
    window.addEventListener('pointermove', handleVolumePointerMove, { passive: false });
    window.addEventListener('pointerup', handleVolumePointerUp);
    window.addEventListener('pointercancel', handleVolumePointerUp);
  }

  function handleVolumePointerMove(e) {
    if (!isDraggingVolume) return;
    e.preventDefault();
    e.stopPropagation();
    const deltaY = volDragStartY - e.clientY;
    const change = deltaY / 80;
    const newVol = Math.max(0, Math.min(1, volDragStartVal + change));
    setMediaVolume(newVol);
  }

  function handleVolumePointerUp(e) {
    if (!isDraggingVolume) return;
    const moved = e ? Math.abs(volDragStartY - e.clientY) : 0;
    isDraggingVolume = false;
    if (e && volTargetEl) {
      try {
        volTargetEl.releasePointerCapture(e.pointerId);
      } catch {}
    }
    volTargetEl = null;
    window.removeEventListener('pointermove', handleVolumePointerMove);
    window.removeEventListener('pointerup', handleVolumePointerUp);
    window.removeEventListener('pointercancel', handleVolumePointerUp);
    if (moved < 3) {
      toggleMediaMute();
    }
  }

  function handleVolumeWheel(e) {
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    setMediaVolume(currentVolume + delta);
  }

  function openPlaylist() {
    if (currentTrack?.chatId) {
      buildChatPlaylist(currentTrack.chatId, currentTrack.messageId);
    }
    openDialog(MediaPlaylistModal);
  }
</script>

{#if currentTrack}
  <div class="media-playback-header" class:chat-header={isChatHeader}>
    <div class="playback-content">
      {#if playlistCount > 1}
        <button
          type="button"
          class="hdr-btn nav-btn"
          disabled={playlistIndex <= 0}
          on:click|stopPropagation={playPrevMedia}
          title="Предыдущий"
        >
          <span class="mask-icon nav-prev" style="-webkit-mask-image: url('/icons/arrow.svg'); mask-image: url('/icons/arrow.svg');"></span>
        </button>
      {/if}

      <button
        type="button"
        class="hdr-btn play-btn"
        on:click|stopPropagation={togglePlayPause}
        title={isPlaying ? 'Пауза' : 'Продолжить'}
      >
        {#if isPlaying}
          <svg viewBox="0 0 24 24" width="20" height="20">
            <path fill="currentColor" d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>
          </svg>
        {:else}
          <svg viewBox="0 0 24 24" width="20" height="20">
            <path fill="currentColor" d="M8 5v14l11-7z"/>
          </svg>
        {/if}
      </button>

      {#if playlistCount > 1}
        <button
          type="button"
          class="hdr-btn nav-btn"
          disabled={playlistIndex >= playlistCount - 1}
          on:click|stopPropagation={playNextMedia}
          title="Следующий"
        >
          <span class="mask-icon" style="-webkit-mask-image: url('/icons/arrow.svg'); mask-image: url('/icons/arrow.svg'); width: 14px; height: 14px;"></span>
        </button>
      {/if}

      <div class="media-info" on:click|stopPropagation={openPlaylist} role="button" tabindex="0">
        <div class="media-title-row">
          <span class="media-type-icon">
            {#if currentTrack.type === 'video_note'}
              <span class="mask-icon" style="-webkit-mask-image: url('/icons/video.svg'); mask-image: url('/icons/video.svg'); width: 13px; height: 13px;"></span>
            {:else if currentTrack.type === 'audio_file'}
              <span class="mask-icon" style="-webkit-mask-image: url('/icons/file.svg'); mask-image: url('/icons/file.svg'); width: 13px; height: 13px;"></span>
            {:else}
              <span class="mask-icon" style="-webkit-mask-image: url('/icons/voice.svg'); mask-image: url('/icons/voice.svg'); width: 13px; height: 13px;"></span>
            {/if}
          </span>
          <span class="media-title">
            {currentTrack.title || (currentTrack.type === 'video_note' ? 'Видеосообщение' : currentTrack.type === 'audio_file' ? (currentTrack.fileName || 'Аудиозапись') : 'Голосовое сообщение')}
          </span>
          {#if playlistCount > 1}
            <span class="playlist-badge">{playlistIndex + 1}/{playlistCount}</span>
          {/if}
        </div>
        <div class="media-sub-row">
          <span class="media-sender">{currentTrack.senderName || 'Чат'}</span>
          <span class="media-divider">•</span>
          <span class="media-time-counter">{formatTime(smoothTime)} / {formatTime(duration)}</span>
        </div>
      </div>

      <div class="header-actions">
        <div class="speed-control-wrapper">
          <button
            type="button"
            class="hdr-btn speed-btn"
            class:snapped={currentSpeed === 1.0}
            draggable="false"
            on:dragstart|preventDefault
            on:click|stopPropagation={cyclePlaybackSpeed}
            on:pointerdown|preventDefault|stopPropagation={handleSpeedPointerDown}
            title="Скорость воспроизведения"
          >
            {currentSpeed}x
          </button>
          {#if isDraggingSpeed}
            <div class="speed-tooltip">{currentSpeed}x</div>
          {/if}
        </div>

        <div class="volume-control-wrapper">
          <button
            type="button"
            class="hdr-btn vol-btn"
            class:muted={currentMuted}
            draggable="false"
            on:dragstart|preventDefault
            on:pointerdown|preventDefault|stopPropagation={handleVolumePointerDown}
            on:wheel|preventDefault|stopPropagation={handleVolumeWheel}
            title={currentMuted ? 'Включить звук' : `Громкость: ${Math.round(currentVolume * 100)}%`}
          >
            {#if currentMuted}
              <span class="mask-icon" style="-webkit-mask-image: url('/icons/mute.svg'); mask-image: url('/icons/mute.svg'); width: 16px; height: 16px;"></span>
            {:else if currentVolume <= 0.5}
              <svg viewBox="0 0 24 24" width="16" height="16" style="pointer-events: none;">
                <path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z"/>
              </svg>
            {:else}
              <svg viewBox="0 0 24 24" width="16" height="16" style="pointer-events: none;">
                <path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>
              </svg>
            {/if}
          </button>
          {#if isDraggingVolume}
            <div class="vol-tooltip">‹ {Math.round(currentVolume * 100)}% ›</div>
          {/if}
        </div>

        <button
          type="button"
          class="hdr-btn playlist-btn"
          on:click|stopPropagation={openPlaylist}
          title="Очередь воспроизведения"
        >
          <span class="mask-icon" style="-webkit-mask-image: url('/icons/reorder.svg'); mask-image: url('/icons/reorder.svg'); width: 16px; height: 16px;"></span>
        </button>

        <button
          type="button"
          class="hdr-btn close-btn"
          on:click|stopPropagation={stopCurrentMedia}
          title="Закрыть"
        >
          <span class="mask-icon" style="-webkit-mask-image: url('/icons/close.svg'); mask-image: url('/icons/close.svg'); width: 15px; height: 15px;"></span>
        </button>
      </div>
    </div>

    <div
      class="timeline-track-container"
      bind:this={trackEl}
      on:pointerdown|preventDefault|stopPropagation={handleTrackPointerDown}
    >
      <div class="timeline-bar-bg"></div>
      <div class="timeline-bar-played" style="width: {progressPercent}%;"></div>
      <div class="timeline-thumb-point" style="left: {progressPercent}%;"></div>
    </div>
  </div>
{/if}

<style>
  .media-playback-header {
    width: 100%;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    position: relative;
    user-select: none;
    z-index: var(--z-header, 4);
    flex-shrink: 0;
  }
  .media-playback-header.chat-header {
    border-bottom: 1px solid var(--border-subtle);
  }
  .mask-icon {
    display: inline-block;
    background-color: currentColor;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
    -webkit-mask-size: contain;
    mask-size: contain;
  }
  .nav-prev {
    width: 14px;
    height: 14px;
    transform: rotate(180deg);
  }
  .timeline-track-container {
    width: 100%;
    height: 6px;
    position: relative;
    cursor: pointer;
    display: flex;
    align-items: flex-end;
    touch-action: none;
  }
  .timeline-bar-bg {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 100%;
    height: 2px;
    background: var(--border-subtle);
  }
  .timeline-bar-played {
    position: absolute;
    bottom: 0;
    left: 0;
    height: 2px;
    background: var(--accent-primary);
    pointer-events: none;
  }
  .timeline-thumb-point {
    position: absolute;
    bottom: 1px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--accent-primary);
    transform: translate(-50%, 50%) scale(0);
    pointer-events: none;
    transition: transform 0.12s ease;
  }
  .timeline-track-container:hover .timeline-thumb-point {
    transform: translate(-50%, 50%) scale(1);
  }
  .playback-content {
    display: flex;
    align-items: center;
    padding: 6px 10px 2px 10px;
    gap: 8px;
    min-height: 38px;
  }
  .hdr-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    color: var(--text-muted);
    cursor: pointer;
    border-radius: 6px;
    padding: 4px;
    transition: background 0.15s, color 0.15s;
    user-select: none;
    -webkit-user-select: none;
    -webkit-user-drag: none;
    touch-action: none;
  }
  .hdr-btn * {
    user-select: none;
    -webkit-user-select: none;
    -webkit-user-drag: none;
    pointer-events: none;
  }
  .hdr-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .nav-btn:disabled {
    opacity: 0.35;
    cursor: default;
    pointer-events: none;
  }
  .play-btn {
    color: var(--accent-primary);
    padding: 6px;
    border-radius: 50%;
  }
  .play-btn:hover {
    background: var(--accent-subtle);
    color: var(--accent-primary);
  }
  .media-info {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    cursor: pointer;
    padding: 2px 4px;
    border-radius: 6px;
    transition: background 0.15s;
  }
  .media-info:hover {
    background: var(--bg-hover);
  }
  .media-title-row {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .media-type-icon {
    display: inline-flex;
    color: var(--accent-primary);
  }
  .media-title {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .playlist-badge {
    font-size: var(--font-size-meta-dynamic, 10px);
    font-weight: 600;
    padding: 1px 5px;
    border-radius: 10px;
    background: var(--accent-subtle);
    color: var(--accent-primary);
  }
  .media-sub-row {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: var(--font-size-caption-dynamic, 11px);
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .media-sender {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .header-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .speed-control-wrapper, .volume-control-wrapper {
    position: relative;
    display: flex;
    align-items: center;
    touch-action: none;
  }
  .speed-btn {
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 600;
    letter-spacing: -0.2px;
    padding: 3px 6px;
    border-radius: 12px;
    background: var(--bg-active);
    color: var(--text-primary);
  }
  .speed-tooltip, .vol-tooltip {
    position: absolute;
    bottom: -26px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--bg-sheet);
    color: var(--text-primary);
    padding: 2px 7px;
    border-radius: 4px;
    font-size: var(--font-size-caption-dynamic, 11px);
    white-space: nowrap;
    pointer-events: none;
    z-index: var(--z-floating, 5);
    border: 1px solid var(--border-subtle);
  }
  .close-btn {
    padding: 5px 7px;
  }
</style>
