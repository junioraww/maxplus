<script>
  import { createEventDispatcher } from "svelte";

  export let src = "";
  export let poster = "";
  export let videoElement = null;
  export let mainMediaEl = null;
  export let mediaStyle = "";
  export let previewClass = "video-preview";
  export let videoClass = "video-player";
  export let autoplay = false;
  export let muted = false;
  export let loop = false;
  export let playsinline = true;
  export let preload = "metadata";
  export let paused = true;
  export let currentTime = 0;
  export let duration = 0;
  export let playbackRate = 1;

  const dispatch = createEventDispatcher();

  let hasFrame = false;
  let lastSrc = "";

  $: if (src !== lastSrc) {
    lastSrc = src;
    hasFrame = false;
  }

  function markFrameReady(el) {
    if (el && el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0) {
      requestAnimationFrame(() => {
        if (el.videoWidth > 0 && el.videoHeight > 0) {
          hasFrame = true;
        }
      });
    }
  }
</script>

{#if poster}
  <img
    bind:this={mainMediaEl}
    src={poster}
    alt=""
    draggable="false"
    class={previewClass}
    style={mediaStyle}
    on:load={() => dispatch("posterload")}
  />
{/if}

{#if src}
  <!-- svelte-ignore a11y-media-has-caption -->
  <video
    bind:this={videoElement}
    {src}
    crossorigin="anonymous"
    class={videoClass}
    {autoplay}
    {muted}
    {loop}
    {playsinline}
    {preload}
    bind:paused
    bind:currentTime
    bind:duration
    bind:playbackRate
    style="{mediaStyle} visibility: {hasFrame ? 'visible' : 'hidden'};"
    on:loadedmetadata={(e) => {
      dispatch("loadedmetadata", e);
    }}
    on:loadeddata={(e) => {
      markFrameReady(e.currentTarget);
      dispatch("loadeddata", e);
    }}
    on:canplay={(e) => {
      markFrameReady(e.currentTarget);
      dispatch("canplay", e);
    }}
    on:durationchange={(e) => dispatch("durationchange", e)}
    on:ended={(e) => dispatch("ended", e)}
    on:error={(e) => {
      hasFrame = true;
      dispatch("error", e);
    }}
    on:play={(e) => dispatch("play", e)}
    on:pause={(e) => dispatch("pause", e)}
    on:timeupdate={(e) => dispatch("timeupdate", e)}
  ></video>
{/if}
