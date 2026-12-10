<script>
  import { createEventDispatcher } from "svelte";
  import FileTypeIcon from "../common/FileTypeIcon.svelte";
  import {
    classifyFile,
    formatFileSize,
    middleTruncateFilename,
  } from "$lib/utils/fileTypeUtils";

  export let attach;
  export let isDownloading = false;
  export let isDownloaded = false;
  export let progress = null; // 0..100 or null
  export let hasMessageText = false;
  export let previewSrc = null;

  const dispatch = createEventDispatcher();

  let thumbLoadFailed = false;
  $: if (previewSrc) thumbLoadFailed = false;

  $: fileName = attach?.name || "Файл";
  $: info = classifyFile(fileName, attach?.mime || "");
  $: isThumbnailMode =
    !hasMessageText &&
    !thumbLoadFailed &&
    Boolean(previewSrc) &&
    (info.isImage || info.isVideo);

  $: iconState = isDownloading
    ? "progress"
    : isDownloaded
      ? "ready"
      : "download";

  $: displayTitle = middleTruncateFilename(fileName, 36);
  $: sizeText =
    isDownloading && progress !== null && attach?.size
      ? `${formatFileSize((attach.size * progress) / 100)} / ${formatFileSize(attach.size)}`
      : formatFileSize(attach?.size || 0);

  function formatDuration(sec) {
    const total = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s.toString().padStart(2, "0")}`;
  }

  const RING_C = 2 * Math.PI * 18;
  $: thumbDashOffset =
    progress !== null && Number.isFinite(progress)
      ? RING_C * (1 - Math.max(4, Math.min(100, progress)) / 100)
      : RING_C * 0.72;
</script>

<div
  class="file-card"
  class:is-thumbnail={isThumbnailMode}
  role="button"
  tabindex="0"
  on:mousedown|stopPropagation
  on:mouseup|stopPropagation
  on:click|stopPropagation={() => dispatch("click", attach)}
  on:keydown={(e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      dispatch("click", attach);
    }
  }}
>
  {#if isThumbnailMode}
    <div class="thumb-wrap">
      <img
        class="thumb-img"
        src={previewSrc}
        alt=""
        loading="lazy"
        on:error={() => (thumbLoadFailed = true)}
      />

      {#if info.isVideo && attach?.duration}
        <div class="duration-pill">{formatDuration(attach.duration)}</div>
      {/if}

      {#if isDownloading || !isDownloaded || info.isVideo}
        <div class="thumb-overlay" aria-hidden="true">
          {#if isDownloading}
            <svg class="thumb-ring" class:is-spinning={progress === null} viewBox="0 0 44 44" width="44" height="44">
              <circle
                cx="22"
                cy="22"
                r="18"
                fill="none"
                stroke="rgba(255,255,255,0.28)"
                stroke-width="2"
              />
              <circle
                cx="22"
                cy="22"
                r="18"
                fill="none"
                stroke="#ffffff"
                stroke-width="2"
                stroke-linecap="round"
                stroke-dasharray={RING_C}
                stroke-dashoffset={thumbDashOffset}
                transform="rotate(-90 22 22)"
              />
              <path
                d="M17 17l10 10M27 17l-10 10"
                stroke="#ffffff"
                stroke-width="2"
                stroke-linecap="round"
              />
            </svg>
          {:else if !isDownloaded}
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 4v11" />
              <path d="M7.5 11.5L12 16l4.5-4.5" />
              <path d="M5 19.5h14" />
            </svg>
          {:else if info.isVideo}
            <svg viewBox="0 0 24 24" width="22" height="22" fill="#ffffff">
              <path d="M8 5.5v13l11-6.5-11-6.5z" />
            </svg>
          {/if}
        </div>
      {/if}
    </div>

    <div class="file-info thumb-info">
      <div class="file-name" title={fileName}>{displayTitle}</div>
      <div class="file-size">{sizeText}</div>
    </div>
  {:else}
    <FileTypeIcon
      name={fileName}
      mime={attach?.mime || ""}
      size={40}
      state={iconState}
      {progress}
    />
    <div class="file-info">
      <div class="file-name" title={fileName}>{displayTitle}</div>
      <div class="file-size">{sizeText}</div>
    </div>
  {/if}
</div>

<style>
  .file-card {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 8px;
    border-radius: var(--msg-system-radius, 12px);
    cursor: pointer;
    background: transparent;
    margin-top: 2px;
    transition: background 0.15s ease;
    min-width: 0;
  }

  .file-card:hover {
    background: rgba(255, 255, 255, 0.08);
  }

  .file-card.is-thumbnail {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    padding: 0;
    margin-top: 0;
  }

  .thumb-wrap {
    position: relative;
    width: 100%;
    max-width: 300px;
    min-height: 110px;
    max-height: 360px;
    border-radius: 12px;
    overflow: hidden;
    background: rgba(0, 0, 0, 0.16);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .thumb-img {
    display: block;
    width: 100%;
    height: auto;
    max-height: 360px;
    object-fit: cover;
    border-radius: 12px;
  }

  .duration-pill {
    position: absolute;
    left: 6px;
    bottom: 6px;
    padding: 2px 6px;
    border-radius: 4px;
    background: rgba(0, 0, 0, 0.56);
    color: #ffffff;
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 500;
    line-height: 1.2;
    pointer-events: none;
  }

  .thumb-overlay {
    position: absolute;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.48);
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .thumb-ring.is-spinning {
    animation: thumb-spin 0.9s linear infinite;
  }

  @keyframes thumb-spin {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }

  .file-info {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    min-width: 0;
  }

  .thumb-info {
    padding: 0 4px 2px;
  }

  .file-name {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    color: inherit;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .file-size {
    font-size: var(--font-size-caption-dynamic, 11px);
    color: var(--msg-time-color, rgba(255, 255, 255, 0.65));
    margin-top: 2px;
  }
</style>
