<script>
  import {
    mediaPlaylist,
    playPlaylistItem,
    activeMedia,
  } from '$lib/stores/mediaPlayback';

  export let close = () => {};
  export let setBackHandler = null;

  $: if (setBackHandler) {
    setBackHandler(() => {
      close();
      return false;
    });
  }

  $: items = $mediaPlaylist?.items || [];
  $: currentIndex = $mediaPlaylist?.currentIndex ?? -1;
  $: isPlaying = $activeMedia?.isPlaying ?? false;

  function closeModal() {
    close();
  }

  function handleSelectTrack(index) {
    playPlaylistItem(index);
  }

  function formatTime(sec) {
    if (!sec || isNaN(sec)) return '0:00';
    const total = Math.round(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }
</script>

<div class="modal-dialog" on:click|stopPropagation role="dialog">
  <div class="modal-header">
        <div class="modal-title-wrap">
          <span class="modal-title">Очередь воспроизведения</span>
          <span class="modal-count">{items.length} медиа</span>
        </div>
        <button class="modal-close-btn" on:click={closeModal} title="Закрыть">
          <span class="mask-icon" style="-webkit-mask-image: url('/icons/close.svg'); mask-image: url('/icons/close.svg'); width: 16px; height: 16px;"></span>
        </button>
      </div>

      <div class="modal-body">
        {#if items.length === 0}
          <div class="empty-state">Нет голосовых, аудиозаписей и кружочков в очереди</div>
        {:else}
          <div class="playlist-items-list">
            {#each items as item, index (item.id || item.messageId || index)}
              <div
                class="playlist-row"
                class:active={index === currentIndex}
                on:click={() => handleSelectTrack(index)}
              >
                <div class="row-left">
                  <div class="track-icon" class:active={index === currentIndex}>
                    {#if index === currentIndex && isPlaying}
                      <span class="sound-wave-anim">
                        <i></i><i></i><i></i>
                      </span>
                    {:else if item.type === 'video_note'}
                      <span class="mask-icon" style="-webkit-mask-image: url('/icons/video.svg'); mask-image: url('/icons/video.svg'); width: 18px; height: 18px;"></span>
                    {:else if item.type === 'audio_file'}
                      <span class="mask-icon" style="-webkit-mask-image: url('/icons/file.svg'); mask-image: url('/icons/file.svg'); width: 18px; height: 18px;"></span>
                    {:else}
                      <span class="mask-icon" style="-webkit-mask-image: url('/icons/voice.svg'); mask-image: url('/icons/voice.svg'); width: 18px; height: 18px;"></span>
                    {/if}
                  </div>
                  <div class="track-info">
                    <div class="track-sender">
                      {item.type === 'audio_file' ? (item.title || item.fileName || 'Аудиозапись') : (item.senderName || 'Чат')}
                    </div>
                    <div class="track-type">
                      {item.type === 'video_note' ? 'Видеосообщение' : item.type === 'audio_file' ? (item.artist || item.senderName || 'Аудиофайл') : 'Голосовое сообщение'}
                    </div>
                  </div>
                </div>

                <div class="row-right">
                  <span class="track-dur">{formatTime(item.duration)}</span>
                </div>
              </div>
            {/each}
          </div>
      {/if}
    </div>
  </div>

<style>
  .modal-dialog {
    width: 100%;
    max-width: 420px;
    max-height: 80vh;
    background: var(--bg-sheet);
    border-radius: 14px;
    border: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 18px;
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
  .modal-title-wrap {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .modal-title {
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 600;
    color: var(--text-primary);
  }
  .modal-count {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-muted);
  }
  .modal-close-btn {
    background: transparent;
    border: none;
    color: var(--text-muted);
    cursor: pointer;
    border-radius: 50%;
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 0.15s, color 0.15s;
  }
  .modal-close-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .modal-body {
    flex: 1;
    overflow-y: auto;
    padding: 8px 0;
    overflow-anchor: none;
  }
  .empty-state {
    padding: 32px 16px;
    text-align: center;
    color: var(--text-muted);
    font-size: var(--font-size-subtitle-dynamic, 14px);
  }
  .playlist-items-list {
    display: flex;
    flex-direction: column;
  }
  .playlist-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 18px;
    cursor: pointer;
    transition: background 0.12s;
    user-select: none;
  }
  .playlist-row:hover {
    background: var(--bg-hover);
  }
  .playlist-row.active {
    background: var(--accent-subtle);
  }
  .row-left {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .track-icon {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--bg-surface-secondary);
    color: var(--text-muted);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .track-icon.active {
    background: var(--accent-primary);
    color: var(--accent-contrast);
  }
  .track-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .track-sender {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .track-type {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-muted);
  }
  .row-right {
    margin-left: 12px;
    flex-shrink: 0;
  }
  .track-dur {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-muted);
  }
  .sound-wave-anim {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 14px;
  }
  .sound-wave-anim i {
    width: 2px;
    background: var(--accent-contrast);
    border-radius: 1px;
    animation: wave 0.8s ease-in-out infinite alternate;
  }
  .sound-wave-anim i:nth-child(1) { animation-delay: 0.1s; }
  .sound-wave-anim i:nth-child(2) { animation-delay: 0.3s; }
  .sound-wave-anim i:nth-child(3) { animation-delay: 0.2s; }
  @keyframes wave {
    0% { height: 6px; }
    100% { height: 14px; }
  }
</style>
