<script>
  import { getProxiedMediaUrl } from "$lib/utils/images";

  export let attach;

  $: thumbSrc = attach?.thumb_path ? getProxiedMediaUrl(attach.thumb_path) : null;
  $: videoSrc = attach?.path ? getProxiedMediaUrl(attach.path) : null;
</script>

<div class="video-wrapper" title={attach?.name || attach?.path || ""}>
  {#if thumbSrc}
    <img src={thumbSrc} alt={attach?.name || "video"} />
  {:else if videoSrc}
    <!-- svelte-ignore a11y-media-has-caption -->
    <video
      src={videoSrc}
      poster="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"
      preload="metadata"
      muted
      playsinline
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
