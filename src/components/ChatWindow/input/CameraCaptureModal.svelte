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

  let isRecording = false;
  let recordingSec = 0;
  let holdTimer = null;
  let recordTimer = null;
  let mediaRecorder = null;
  let recordedChunks = [];

  async function startCamera() {
    stopCamera();
    cameraError = "";
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      cameraError = "Камера недоступна в этом окружении";
      return;
    }
    try {
      let videoConstraints = { facingMode: { ideal: facingMode } };
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = devices.filter((d) => d.kind === "videoinput");
        if (videoInputs.length > 1) {
          const wantFront = facingMode === "user";
          const matched = videoInputs.find((d) => {
            const lbl = (d.label || "").toLowerCase();
            return wantFront
              ? lbl.includes("front") || lbl.includes("user") || lbl.includes("selfie")
              : lbl.includes("back") || lbl.includes("rear") || lbl.includes("environment");
          });
          if (matched?.deviceId) {
            videoConstraints = { deviceId: { exact: matched.deviceId } };
          }
        }
      } catch {}

      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: true });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
      }
      if (videoEl) {
        videoEl.srcObject = stream;
        await videoEl.play().catch(() => {});
      }
    } catch (err) {
      cameraError = "Нет доступа к камере";
    }
  }

  function stopCamera() {
    clearTimeout(holdTimer);
    clearInterval(recordTimer);
    holdTimer = null;
    recordTimer = null;
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
      try { mediaRecorder.stop(); } catch {}
    }
    mediaRecorder = null;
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
    if (isRecording || isCapturing) return;
    facingMode = facingMode === "environment" ? "user" : "environment";
    startCamera();
  }

  function startVideoRecording() {
    if (!stream || isRecording || isCapturing || typeof MediaRecorder === "undefined") return;
    recordedChunks = [];
    const mimeCandidates = ["video/mp4", "video/webm;codecs=vp8,opus", "video/webm"];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported?.(m)) || "";
    try {
      mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      mediaRecorder = new MediaRecorder(stream);
    }
    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
    };
    mediaRecorder.onstop = async () => {
      clearInterval(recordTimer);
      recordTimer = null;
      const usedMime = mediaRecorder?.mimeType || mimeType || "video/webm";
      const ext = usedMime.includes("mp4") ? "mp4" : "webm";
      const blob = new Blob(recordedChunks, { type: usedMime });
      recordedChunks = [];
      isRecording = false;
      recordingSec = 0;
      if (!blob.size) return;
      isCapturing = true;
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const name = `camera_${Date.now()}.${ext}`;
        const path = await invoke("save_temp_media", {
          bytes: Array.from(bytes),
          extension: ext,
          isVideo: true,
        });
        stopCamera();
        if (typeof close === "function") close();
        if (typeof onCapture === "function") {
          onCapture({
            path,
            name,
            size: bytes.length,
            mime: usedMime,
            is_video: true,
          });
        }
      } catch {
        showAlert("Не удалось сохранить видео");
      } finally {
        isCapturing = false;
      }
    };
    isRecording = true;
    recordingSec = 0;
    recordTimer = setInterval(() => {
      recordingSec += 1;
    }, 1000);
    mediaRecorder.start(250);
  }

  function onShutterPointerDown() {
    if (Boolean(cameraError) || isCapturing || isRecording) return;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      holdTimer = null;
      startVideoRecording();
    }, 260);
  }

  function onShutterPointerUp() {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
      takePhoto();
      return;
    }
    if (isRecording && mediaRecorder && mediaRecorder.state !== "inactive") {
      mediaRecorder.stop();
    }
  }

  function onShutterPointerCancel() {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (isRecording && mediaRecorder && mediaRecorder.state !== "inactive") {
      mediaRecorder.stop();
    }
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
      if (facingMode === "user") {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(videoEl, 0, 0, w, h);

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      if (!blob) throw new Error("Capture failed");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const name = `camera_${Date.now()}.jpg`;
      const path = await invoke("save_temp_media", {
        bytes: Array.from(bytes),
        extension: "jpg",
        isVideo: false,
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
      const isVideo = (file.type || "").startsWith("video/");
      const extFromName = (file.name || "").split(".").pop()?.toLowerCase();
      const extension = extFromName || (isVideo ? "mp4" : "jpg");
      const path = await invoke("save_temp_media", {
        bytes: Array.from(bytes),
        extension,
        isVideo,
      });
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
    <span class="cam-title">
      {#if isRecording}
        Запись {Math.floor(recordingSec / 60)}:{String(recordingSec % 60).padStart(2, "0")}
      {:else}
        Камера
      {/if}
    </span>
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
      class:is-recording={isRecording}
      disabled={Boolean(cameraError) || isCapturing}
      on:pointerdown={onShutterPointerDown}
      on:pointerup={onShutterPointerUp}
      on:pointercancel={onShutterPointerCancel}
      aria-label="Сделать снимок или удержать для видео"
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

  .shutter-btn.is-recording {
    border-color: var(--status-danger);
    transform: scale(1.1);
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
    transition: border-radius 0.15s ease, transform 0.15s ease, background 0.15s ease;
  }

  .shutter-btn.is-recording .shutter-inner {
    background: var(--status-danger);
    border-radius: 10px;
    transform: scale(0.55);
  }
</style>
