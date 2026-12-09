<script>
  import { getProxiedMediaUrl, extractVideoFrameThumb } from "$lib/utils/images";

  export let attach;

  let extractedThumb = null;
  let lastExtractedPath = null;

  $: thumbSrc = attach?.thumb_path
    ? (attach.thumb_path.startsWith("data:") || attach.thumb_path.startsWith("blob:")
        ? attach.thumb_path
        : getProxiedMediaUrl(attach.thumb_path))
    : extractedThumb;
  $: videoSrc = attach?.path ? getProxiedMediaUrl(attach.path) : null;

  $: if (!attach?.thumb_path && attach?.path && attach.path !== lastExtractedPath) {
    lastExtractedPath = attach.path;
    extractedThumb = null;
    const targetPath = attach.path;
    extractVideoFrameThumb(targetPath)
      .then((res) => {
        if (res && lastExtractedPath === targetPath) {
          extractedThumb = res;
        }
      })
      .catch(() => {});
  }
</script>

<div class="video-wrapper" title={attach?.name || attach?.path || ""}>
  {#if thumbSrc}
    <img src={thumbSrc} alt={attach?.name || "video"} />
  {:else if videoSrc}
    <!-- svelte-ignore a11y-media-has-caption -->
    <video
      src={videoSrc}
      preload="auto"
      muted
      playsinline
      on:loadedmetadata={(e) => {
        const v = e.currentTarget;
        if (v && v.currentTime === 0 && Number.isFinite(v.duration) && v.duration > 0.05) {
          try { v.currentTime = 0.001; } catch {}
        }
      }}
    ></video>
  {/if}

  <div class="overlay">▶</div>
</div>

<style>
  img,
  video {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    pointer-events: none;
  }

  .video-wrapper {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    aspect-ratio: 1 / 1;
  }

  .overlay {
    position: absolute;
    color: #fffc;
    font-size: 32px;
    transition: color 0.1s;
  }

  .video-wrapper:hover .overlay {
    color: #fff;
  }
</style>
