<script>
  import { onMount, onDestroy } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { showAlert } from "$lib/utils/alert";

  export let close = null;
  export let onCapture = null;

  let videoEl = null;
  let stream = null;
  let facingMode = "environment";
  let cameraError = "";
  let isCapturing = false;
  let fallbackInputEl = null;

  async function startCamera() {
    stopCamera();
    cameraError = "";
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      cameraError = "Камера недоступна в этом окружении";
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facingMode } },
        audio: false,
      });
      if (videoEl) {
        videoEl.srcObject = stream;
        await videoEl.play().catch(() => {});
      }
    } catch (err) {
      cameraError = "Нет доступа к камере";
    }
  }

  function stopCamera() {
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      stream = null;
    }
  }

  onMount(() => {
    startCamera();
  });

  onDestroy(() => {
    stopCamera();
  });

  function handleClose() {
    stopCamera();
    if (typeof close === "function") close();
  }

  function switchCamera() {
    facingMode = facingMode === "environment" ? "user" : "environment";
    startCamera();
  }

  async function takePhoto() {
    if (!videoEl || isCapturing || !stream) return;
    isCapturing = true;
    try {
      const w = videoEl.videoWidth || 1280;
      const h = videoEl.videoHeight || 720;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(videoEl, 0, 0, w, h);

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      if (!blob) throw new Error("Capture failed");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const name = `camera_${Date.now()}.jpg`;
      const path = await invoke("save_temp_media", {
        bytes: Array.from(bytes),
        name,
      });

      stopCamera();
      if (typeof close === "function") close();
      if (typeof onCapture === "function") {
        onCapture({
          path,
          name,
          size: bytes.length,
          mime: "image/jpeg",
          is_video: false,
        });
      }
    } catch (e) {
      showAlert("Не удалось сделать снимок");
    } finally {
      isCapturing = false;
    }
  }

  async function handleFallbackInput(e) {
    const file = e.currentTarget?.files?.[0];
    e.currentTarget.value = "";
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const path = await invoke("save_temp_media", {
        bytes: Array.from(bytes),
        name: file.name || `camera_${Date.now()}.jpg`,
      });
      const isVideo = (file.type || "").startsWith("video/");
      stopCamera();
      if (typeof close === "function") close();
      if (typeof onCapture === "function") {
        onCapture({
          path,
          name: file.name,
          size: file.size,
          mime: file.type || (isVideo ? "video/mp4" : "image/jpeg"),
          is_video: isVideo,
        });
      }
    } catch {
      showAlert("Не удалось загрузить снимок");
    }
  }
</script>

<input
  bind:this={fallbackInputEl}
  type="file"
  accept="image/*,video/*"
  capture="environment"
  style="display: none;"
  on:change={handleFallbackInput}
/>

<div class="camera-screen">
  <div class="camera-topbar">
    <button type="button" class="cam-icon-btn" on:click={handleClose} aria-label="Закрыть">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
        <path d="M18 6L6 18M6 6l12 12" />
      </svg>
    </button>
    <span class="cam-title">Камера</span>
    <button type="button" class="cam-icon-btn" on:click={switchCamera} aria-label="Переключить камеру">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M23 4v6h-6" />
        <path d="M1 20v-6h6" />
        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
      </svg>
    </button>
  </div>

  <div class="camera-viewport">
    {#if cameraError}
      <div class="cam-error-box">
        <p>{cameraError}</p>
        <button type="button" class="cam-fallback-btn" on:click={() => fallbackInputEl?.click()}>
          Открыть системную камеру
        </button>
      </div>
    {:else}
      <!-- svelte-ignore a11y-media-has-caption -->
      <video bind:this={videoEl} class="cam-video" autoplay playsinline muted></video>
    {/if}
  </div>

  <div class="camera-controls">
    <button
      type="button"
      class="shutter-btn"
      disabled={Boolean(cameraError) || isCapturing}
      on:click={takePhoto}
      aria-label="Сделать снимок"
    >
      <span class="shutter-inner"></span>
    </button>
  </div>
</div>

<style>
  .camera-screen {
    width: 100%;
    height: 100%;
    background: var(--bg-app);
    color: var(--text-primary);
    display: flex;
    flex-direction: column;
    padding-top: var(--safe-top, 0px);
    padding-bottom: var(--safe-bottom, 0px);
    box-sizing: border-box;
  }

  .camera-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border-subtle);
  }

  .cam-title {
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 600;
    color: var(--text-primary);
  }

  .cam-icon-btn {
    width: 38px;
    height: 38px;
    border-radius: 50%;
    border: none;
    background: var(--bg-hover);
    color: var(--text-primary);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .camera-viewport {
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    background: var(--bg-surface);
  }

  .cam-video {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .cam-error-box {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 24px;
    text-align: center;
    color: var(--text-muted);
  }

  .cam-fallback-btn {
    padding: 10px 20px;
    border: none;
    border-radius: 999px;
    background: var(--accent-primary);
    color: var(--accent-contrast);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    cursor: pointer;
  }

  .camera-controls {
    padding: 20px 16px 28px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .shutter-btn {
    width: 68px;
    height: 68px;
    border-radius: 50%;
    border: 4px solid var(--text-primary);
    background: transparent;
    padding: 4px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .shutter-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .shutter-inner {
    width: 100%;
    height: 100%;
    border-radius: 50%;
    background: var(--text-primary);
  }
</style>
