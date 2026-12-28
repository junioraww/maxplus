<script>
  import { onMount, onDestroy, createEventDispatcher, tick } from "svelte";
  import { fade, fly, slide } from "svelte/transition";
  import { invoke } from "@tauri-apps/api/core";
  import { isInvokeError } from "$lib/utils/invoke";
  import { pickFile } from "$lib/utils/filePicker";
  import API, { currentUser } from "$lib/stores/api";
  import { getCachedContacts, getContactDisplayName } from "$lib/stores/contacts";
  import {
    addStoryLocally,
    updateStoryPreviewFromPush,
    refreshStoriesFeed,
    storyComposerState,
    closeStoryComposer
  } from "$lib/stores/stories";
  import StoryPublishSettingsSheet from "./StoryPublishSettingsSheet.svelte";
  import { getProxiedMediaUrl } from "$lib/utils/images";
  import { cropVideoToMp4 } from "$lib/utils/videoEncoder";
  import { registerBackHandler } from "$lib/utils/backButton";
  import { Mp4Encoder, isWebCodecsMp4Available } from "$lib/utils/mp4Encoder";
  import StoryCropOverlay from "./StoryCropOverlay.svelte";
  import {
    createGifDecoder,
    renderGifToVideoBlob,
    renderPhotoToVideoBlob
  } from "$lib/utils/storyMediaConverter";
  import StoryTrimmer from "./StoryTrimmer.svelte";
  import StoryComposerHeader from "./StoryComposerHeader.svelte";
  import StoryDrawer from "./StoryDrawer.svelte";
  import StoryOverlayItem from "./StoryOverlayItem.svelte";
  import StoryDoodleCanvas from "./StoryDoodleCanvas.svelte";
  import ColorPicker from "$components/ChatWindow/input/ColorPicker.svelte";
  import StoryStickerSheet from "./StoryStickerSheet.svelte";
  import { openSheet, dismissLayer } from "$lib/services/layerManager";
  import { getAvailableFonts } from "$lib/utils/fontDetector";
  import { horizontalWheel } from "$lib/utils/horizontalWheel";
  import { showAlert } from "$lib/utils/alert";
  import { extractMediaSource } from "$lib/utils/mediaUtils";
  import { mediaPipeline } from "$lib/services/MediaPipelineHost";
  import { getMountStore } from "$lib/plugins/mount-registry";
  import PluginMountSlot from "$components/plugins/PluginMountSlot.svelte";
  import {
    STORY_FILTERS,
    applyFilterToImageData,
    renderStoryLayersToCanvas
  } from "$lib/utils/storyCompositor";

  export let isOpen = true;
  export let close = null;
  export let setBackHandler = null;

  const pluginStoryActions = getMountStore("story:action");
  const dispatch = createEventDispatcher();

  let mode = "camera";
  let cameraStream = null;

  function dismissCameraPluginOverlays() {
    if (typeof document === "undefined") return;
    const dismissEl = document.querySelector(".plugin-global-modal #mxp-wa-dismiss");
    if (dismissEl instanceof HTMLElement && dismissEl.offsetParent !== null) {
      dismissEl.click();
    }
  }

  $: if (typeof document !== "undefined") {
    document.body.classList.toggle("story-camera-active", Boolean(isOpen && mode === "camera"));
  }
  let videoPreviewEl = null;
  let videoMainEl = null;
  let facingMode = "user";

  let isRecording = false;
  let isStoppingRecord = false;
  let mediaRecorder = null;
  let mp4Encoder = null;
  let recordStartPromise = null;
  let stopRequestedDuringStart = false;
  let recordAttemptId = 0;
  let photoCaptureSeq = 0;
  let recordedChunks = [];
  let recordStartTime = 0;
  let recordTimerId = null;
  let recordDurationSec = 0;
  const MAX_RECORD_SEC = 60;
  let isVideoHold = false;
  let activeShutterPointerId = null;
  let holdTimeout = null;
  let lastRecordEndTime = 0;

  let cropRect = { x: 0, y: 0, w: 1, h: 1 };
  let unregModalBack = null;
  let unregEditBack = null;
  let unregDrawerBack = null;
  let unregLayerBack = null;

  function formatRecordTimer(sec) {
    const m = Math.floor(sec / 60).toString().padStart(2, "0");
    const s = (sec % 60).toString().padStart(2, "0");
    return `${m}:${s}`;
  }

  let capturedMedia = null;
  let mediaType = null;
  let mediaUrl = null;
  let mediaFile = null;
  let mediaNaturalWidth = 0;
  let mediaNaturalHeight = 0;
  let mediaPanX = 0;
  let mediaPanY = 0;
  let mediaZoom = 1.0;
  let isPanningMedia = false;
  let mediaPanStartX = 0;
  let mediaPanStartY = 0;
  let initialMediaPanX = 0;
  let initialMediaPanY = 0;

  let trimStart = 0;
  let trimEnd = 15;
  let videoDuration = 0;
  let videoCurrentTime = 0;
  let isGif = false;
  let isVideoSeeking = false;
  let isAudioMuted = false;
  let gifDecoder = null;
  let gifPreviewCanvas = null;
  let fallbackFileInput = null;
  let lastGifTick = 0;
  let animFrameId = null;

  let layers = [];
  let selectedLayerId = null;
  let nextLayerId = 1;
  let editingLayerId = null;

  let overlayHistory = [[]];
  let overlayHistoryIndex = 0;
  $: canUndoOverlay = overlayHistoryIndex > 0;
  $: canRedoOverlay = overlayHistoryIndex < overlayHistory.length - 1;

  let linkInputUrl = "";

  let selectedTextColor = "#ffffff";
  let selectedTextBg = "rgba(0,0,0,0.7)";
  let selectedFontFamily = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  let availableFonts = [];
  let fontDropdownOpen = false;

  let activeDrawer = "none";
  let cropAspectMode = "free";

  const CROP_ASPECTS = [
    { id: "original", label: "Оригинал" },
    { id: "1:1", label: "1:1" },
    { id: "4:5", label: "4:5" },
    { id: "16:9", label: "16:9" },
    { id: "9:16", label: "9:16" }
  ];

  const TEXT_BG_OPTIONS = [
    { id: "transparent", label: "Без фона", value: "transparent" },
    { id: "dark", label: "Темный", value: "rgba(0, 0, 0, 0.75)" },
    { id: "light", label: "Светлый", value: "rgba(255, 255, 255, 0.9)" }
  ];

  const PRESET_COLORS = [
    "#ffffff",
    "#000000",
    "#ef4444",
    "#f59e0b",
    "#10b981",
    "#3b82f6",
    "#8b5cf6",
    "#ec4899"
  ];

  let doodleCanvas;
  let initialDoodleStrokes = null;
  let doodleColor = "#ff4444";
  let doodleSize = 6;
  let doodleTool = "line";
  let canUndoDoodle = false;
  let canRedoDoodle = false;
  let isColorPickerOpen = false;
  let colorPickerTarget = "doodle";
  let activeStickerSheetLayerId = null;
  let lastLoadedComposerKey = "";
  let mediaPinchStartDist = 0;
  let mediaPinchStartZoom = 1;
  let cropAspectRatio = null;

  let isPhotoToVideo = false;
  let photoVideoDuration = 5;
  let audioTrackFile = null;
  let audioTrackName = "";
  let audioMainEl = null;
  let audioTrackUrl = "";
  let audioTrackUrlSource = null;

  let selectedFilter = "none";
  let filterThumbnailUrl = "";
  const FILTERS = STORY_FILTERS;

  let storyPreviewWrapperEl;
  let previewWidth = 360;
  let previewHeight = 640;
  let resizeObserver = null;

  let audience = 1;
  let storyTtlHours = 24;
  let blacklistIds = [];
  let isTextStory = false;
  let textBgIndex = 0;
  const TEXT_BG_PRESETS = [
    ["#1971ff", "#c640eb"],
    ["#00b9e4", "#1971ff"],
    ["#ff5f6d", "#ffc371"],
    ["#11998e", "#38ef7d"],
    ["#7f00ff", "#e100ff"],
    ["#232526", "#414345"]
  ];
  let isPublishing = false;

  function openAudienceSettingsModal() {
    openSheet(StoryPublishSettingsSheet, {
      audience,
      storyTtlHours,
      blacklistIds,
      onChange: (next) => {
        if (next?.audience != null) audience = next.audience;
        if (next?.storyTtlHours != null) storyTtlHours = next.storyTtlHours;
        if (Array.isArray(next?.blacklistIds)) blacklistIds = next.blacklistIds;
      }
    });
  }

  function enterTextStoryMode() {
    if (isRecording || isStoppingRecord || isProcessingRecord || recordStartPromise) return;
    photoCaptureSeq++;
    dismissCameraPluginOverlays();
    stopCamera();
    stopPlaybackLoop();
    if (mediaUrl && mediaUrl.startsWith("blob:")) {
      URL.revokeObjectURL(mediaUrl);
    }
    isGif = false;
    gifDecoder = null;
    isTextStory = true;
    textBgIndex = 0;
    mediaType = "photo";
    mediaUrl = "";
    mediaFile = null;
    mediaNaturalWidth = 1080;
    mediaNaturalHeight = 1920;
    mediaZoom = 1.0;
    mediaPanX = 0;
    mediaPanY = 0;
    capturedMedia = {
      name: "text_story.jpg",
      isVideo: false,
      isTextStory: true
    };
    mode = "edit";
    toggleDrawer("text");
  }

  function cycleTextStoryBg() {
    textBgIndex = (textBgIndex + 1) % TEXT_BG_PRESETS.length;
  }
  let statusMessage = "";

  let cropOverlayRef = null;
  let currentCropDraft = { x: 0, y: 0, w: 1, h: 1 };
  let isCropModified = false;
  let dismissedOverlayOnPointerDown = false;

  let workspaceWidth = 0;
  let workspaceHeight = 0;

  function observeWorkspaceSize(node) {
    const update = () => {
      const w = node.clientWidth || 0;
      const h = node.clientHeight || 0;
      if (w > 0) workspaceWidth = w;
      if (h > 0) workspaceHeight = h;
    };
    update();
    const rafId = typeof requestAnimationFrame !== "undefined" ? requestAnimationFrame(update) : null;
    const handleWinResize = () => update();
    if (typeof window !== "undefined") {
      window.addEventListener("resize", handleWinResize);
    }
    let ro = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = entry.contentRect.width || node.clientWidth || 0;
          const h = entry.contentRect.height || node.clientHeight || 0;
          if (w > 0) workspaceWidth = w;
          if (h > 0) workspaceHeight = h;
        }
      });
      ro.observe(node);
    }
    return {
      destroy() {
        if (rafId !== null && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(rafId);
        if (typeof window !== "undefined") window.removeEventListener("resize", handleWinResize);
        if (ro) ro.disconnect();
      },
    };
  }

  $: composerState = $storyComposerState;
  $: isAttachmentMode = !!composerState?.onSave;
  $: isMediaReady = mediaNaturalWidth > 0 && mediaNaturalHeight > 0;
  $: mediaAspect = isMediaReady ? mediaNaturalWidth / mediaNaturalHeight : (isAttachmentMode ? 1 : 9 / 16);
  $: effectiveCropAspect = (isAttachmentMode && isCropApplied && activeDrawer !== "crop")
    ? ((cropRect.w * (mediaNaturalWidth || 1)) / Math.max(0.01, cropRect.h * (mediaNaturalHeight || 1)))
    : mediaAspect;
  $: targetAspect = !isAttachmentMode ? 9 / 16 : effectiveCropAspect;
  $: fittedPreviewStyle = (() => {
    if (!isAttachmentMode) {
      return `aspect-ratio: ${targetAspect}; max-width: min(calc(100vh * ${targetAspect} - 120px), 100%);`;
    }
    const aspect = targetAspect || 1;
    if (workspaceWidth > 0 && workspaceHeight > 0) {
      let w = workspaceWidth;
      let h = w / aspect;
      if (h > workspaceHeight) {
        h = workspaceHeight;
        w = h * aspect;
      }
      return `width: ${Math.max(1, Math.floor(w))}px; height: ${Math.max(1, Math.floor(h))}px;`;
    }
    return `width: 100%; height: 100%; max-width: 100%; max-height: 100%; aspect-ratio: ${aspect};`;
  })();
  $: isNon916 = !isAttachmentMode && Math.abs(mediaAspect - 9 / 16) > 0.03;

  $: isCropApplied = (cropRect.w < 0.999 || cropRect.h < 0.999 || cropRect.x > 0.001 || cropRect.y > 0.001);
  $: croppedStageTransform = (() => {
    if (isAttachmentMode && isCropApplied && activeDrawer !== "crop") {
      const sw = 1 / Math.max(0.05, cropRect.w);
      const sh = 1 / Math.max(0.05, cropRect.h);
      const cxOffset = (0.5 - (cropRect.x + cropRect.w / 2)) * 100 * sw;
      const cyOffset = (0.5 - (cropRect.y + cropRect.h / 2)) * 100 * sh;
      return `transform: translate(${mediaPanX}px, ${mediaPanY}px) scale(${mediaZoom}) translate(${cxOffset}%, ${cyOffset}%) scale(${sw}, ${sh});`;
    }
    return `transform: translate(${mediaPanX}px, ${mediaPanY}px) scale(${mediaZoom});`;
  })();
  $: mediaClipStyle = (isCropApplied && activeDrawer !== "crop" && !isAttachmentMode)
    ? `clip-path: inset(${cropRect.y * 100}% ${(1 - cropRect.x - cropRect.w) * 100}% ${(1 - cropRect.y - cropRect.h) * 100}% ${cropRect.x * 100}%);`
    : "";

  $: imgBounds = (() => {
    const cW = previewWidth || 360;
    const cH = previewHeight || 640;
    const cAspect = cW / (cH || 1);
    const nW = mediaNaturalWidth || 1080;
    const nH = mediaNaturalHeight || 1920;
    const mAspect = nW / (nH || 1);

    if (isAttachmentMode) {
      if (mAspect > cAspect + 0.01) {
        const w = cW;
        const h = w / mAspect;
        return { x: 0, y: Math.round((cH - h) / 2), w: Math.round(w), h: Math.round(h) };
      } else if (mAspect < cAspect - 0.01) {
        const h = cH;
        const w = h * mAspect;
        return { x: Math.round((cW - w) / 2), y: 0, w: Math.round(w), h: Math.round(h) };
      }
      return { x: 0, y: 0, w: cW, h: cH };
    }

    let w = cW;
    let h = cH;
    let x = 0;
    let y = 0;

    if (mAspect > cAspect) {
      w = cW;
      h = cW / mAspect;
      y = (cH - h) / 2;
    } else {
      h = cH;
      w = cH * mAspect;
      x = (cW - w) / 2;
    }
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
  })();

  $: isDrawingMode = activeDrawer === "drawing";
  $: isFilterDrawerOpen = activeDrawer === "filters";
  $: isStickerPickerOpen = activeDrawer === "stickers";
  $: linkModalOpen = activeDrawer === "link";
  $: hasTrimmer = (mediaType === "video" || isGif || isPhotoToVideo);

  function handleEditorBackStep() {
    if (isColorPickerOpen) {
      isColorPickerOpen = false;
      return false;
    }
    if (activeDrawer !== "none") {
      if (activeDrawer === "crop") {
        currentCropDraft = { ...cropRect };
      } else if (activeDrawer === "text") {
        finishTextEditing();
        return false;
      }
      activeDrawer = "none";
      return false;
    }
    if (selectedLayerId) {
      selectedLayerId = null;
      return false;
    }
    if (mode === "edit" && !(composerState?.file || composerState?.attach || isAttachmentMode)) {
      isTextStory = false;
      capturedMedia = null;
      mode = "camera";
      startCamera();
      return false;
    }
    handleClose();
    return false;
  }

  $: if (typeof setBackHandler === "function") {
    setBackHandler(handleEditorBackStep);
  }

  $: if (typeof setBackHandler !== "function" && isOpen && !unregModalBack) {
    unregModalBack = registerBackHandler(() => {
      handleEditorBackStep();
    });
  } else if (!isOpen && unregModalBack) {
    unregModalBack();
    unregModalBack = null;
  }

  $: if (typeof setBackHandler !== "function" && isOpen && mode === "edit" && !unregEditBack) {
    unregEditBack = registerBackHandler(() => {
      if (composerState?.file || composerState?.attach || isAttachmentMode) {
        handleClose();
      } else {
        isTextStory = false;
        capturedMedia = null;
        mode = "camera";
        startCamera();
      }
    });
  } else if ((!isOpen || mode !== "edit") && unregEditBack) {
    unregEditBack();
    unregEditBack = null;
  }

  $: if (typeof setBackHandler !== "function" && isOpen && activeDrawer !== "none" && !unregDrawerBack) {
    unregDrawerBack = registerBackHandler(() => {
      currentCropDraft = { ...cropRect };
      activeDrawer = "none";
    });
  } else if ((!isOpen || activeDrawer === "none") && unregDrawerBack) {
    unregDrawerBack();
    unregDrawerBack = null;
  }

  $: if (typeof setBackHandler !== "function" && isOpen && selectedLayerId && !unregLayerBack) {
    unregLayerBack = registerBackHandler(() => {
      selectedLayerId = null;
    });
  } else if ((!isOpen || !selectedLayerId) && unregLayerBack) {
    unregLayerBack();
    unregLayerBack = null;
  }

  $: if (isOpen && composerState?.isOpen && (composerState.file || composerState.attach)) {
    const srcKey = `${composerState.attach?.path || composerState.attach?.localPath || composerState.file?.name || ""}:${composerState.initialDrawer || ""}`;
    if (srcKey && srcKey !== lastLoadedComposerKey) {
      lastLoadedComposerKey = srcKey;
      openComposerMedia(composerState);
    }
  } else if (!composerState?.isOpen) {
    lastLoadedComposerKey = "";
  }

  async function openComposerMedia(state) {
    await loadExternalMedia(state.file, state.attach);
    if (state.existingEditMeta) {
      applyExistingEditMeta(state.existingEditMeta);
    }
    if (state.audioFile) {
      audioTrackFile = state.audioFile;
      audioTrackName = state.audioFile.name || "audio";
      if (mediaType === "photo") {
        isPhotoToVideo = true;
        if (!videoDuration || videoDuration <= 0) {
          videoDuration = photoVideoDuration || 5;
          trimStart = 0;
          trimEnd = videoDuration;
        }
      }
    }
    if (state.initialDrawer && state.initialDrawer !== "none") {
      await tick();
      toggleDrawer(state.initialDrawer);
    }
  }

  function applyExistingEditMeta(meta) {
    if (!meta || typeof meta !== "object") return;
    if (meta.cropRect) {
      cropRect = { ...meta.cropRect };
      currentCropDraft = { ...meta.cropRect };
      isCropModified =
        cropRect.x > 0.001 || cropRect.y > 0.001 || cropRect.w < 0.999 || cropRect.h < 0.999;
    }
    if (meta.filterId) {
      selectedFilter = meta.filterId;
    }
    if (typeof meta.muted === "boolean") {
      isAudioMuted = meta.muted;
      if (videoMainEl) videoMainEl.muted = isAudioMuted;
    }
    if (typeof meta.trimStart === "number" && meta.trimStart >= 0) {
      trimStart = meta.trimStart;
    }
    if (typeof meta.trimEnd === "number" && meta.trimEnd > 0) {
      trimEnd = meta.trimEnd;
    }
    if (Array.isArray(meta.layers) && meta.layers.length > 0) {
      layers = meta.layers.map((l) => ({ ...l }));
      const maxId = layers.reduce((acc, l) => Math.max(acc, Number(l.id) || 0), 0);
      nextLayerId = Math.max(nextLayerId, maxId + 1);
      overlayHistory = [[], JSON.parse(JSON.stringify(layers))];
      overlayHistoryIndex = 1;
    }
    if (Array.isArray(meta.doodleStrokes) && meta.doodleStrokes.length > 0) {
      initialDoodleStrokes = meta.doodleStrokes.map((s) => ({
        ...s,
        points: (s.points || []).map((p) => ({ ...p })),
      }));
      canUndoDoodle = true;
    }
    if (meta.audioBlob instanceof Blob) {
      audioTrackFile = meta.audioBlob;
      audioTrackName = meta.audioName || "audio";
    }
  }

  $: if (isOpen && mode === "camera") {
    startCamera();
  }

  $: if (videoPreviewEl && cameraStream && videoPreviewEl.srcObject !== cameraStream) {
    videoPreviewEl.srcObject = cameraStream;
    videoPreviewEl.play().catch(() => {});
    mediaPipeline.setActiveVideoElement?.(videoPreviewEl);
  }

  let unsubPipeline = null;
  let effectsCanvasEl = null;
  let isEffectsActive = false;

  $: if (effectsCanvasEl && isEffectsActive) {
    mediaPipeline.setOutputCanvas?.(effectsCanvasEl);
    mediaPipeline.setOutputProfile?.({ maxLongEdge: 1280, maxShortEdge: 720, fps: 30 });
  } else {
    mediaPipeline.setOutputCanvas?.(null);
    mediaPipeline.clearOutputProfile?.();
  }

  onMount(async () => {
    isEffectsActive = mediaPipeline.hasActiveVideoEffects?.() || false;
    unsubPipeline = mediaPipeline.addEffectsChangeListener?.((active) => {
      isEffectsActive = active;
    });
    try {
      availableFonts = await getAvailableFonts();
      if (availableFonts.length > 0) {
        selectedFontFamily = availableFonts[0].family;
      }
    } catch {}

    if (storyPreviewWrapperEl && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const cr = entry.contentRect;
          if (cr.width > 0 && cr.height > 0) {
            previewWidth = Math.round(cr.width);
            previewHeight = Math.round(cr.height);
          }
        }
      });
      resizeObserver.observe(storyPreviewWrapperEl);
    }
  });

  onDestroy(() => {
    if (typeof window !== "undefined") {
      window.removeEventListener("pointerup", handleShutterPointerUp);
      window.removeEventListener("pointercancel", handleShutterPointerUp);
    }
    if (holdTimeout) {
      clearTimeout(holdTimeout);
      holdTimeout = null;
    }
    if (typeof document !== "undefined") {
      document.body.classList.remove("story-camera-active");
    }
    dismissCameraPluginOverlays();
    if (unsubPipeline) {
      unsubPipeline();
      unsubPipeline = null;
    }
    stopCamera();
    recordAttemptId++;
    photoCaptureSeq++;
    stopVideoRecording();
    isVideoHold = false;
    activeShutterPointerId = null;
    recordStartPromise = null;
    stopPlaybackLoop();
    if (mediaUrl && mediaUrl.startsWith("blob:")) {
      URL.revokeObjectURL(mediaUrl);
    }
    syncMusicPlayback(false);
    if (audioTrackUrl) {
      URL.revokeObjectURL(audioTrackUrl);
      audioTrackUrl = "";
      audioTrackUrlSource = null;
    }
    if (unregLayerBack) {
      unregLayerBack();
      unregLayerBack = null;
    }
    if (unregDrawerBack) {
      unregDrawerBack();
      unregDrawerBack = null;
    }
    if (unregEditBack) {
      unregEditBack();
      unregEditBack = null;
    }
    if (unregModalBack) {
      unregModalBack();
      unregModalBack = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
  });

  function observeCanvasSize(node) {
    storyPreviewWrapperEl = node;
    const rect = node.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      previewWidth = Math.round(rect.width);
      previewHeight = Math.round(rect.height);
    }
    if (typeof ResizeObserver !== "undefined") {
      if (resizeObserver) resizeObserver.disconnect();
      resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const cr = entry.contentRect;
          if (cr.width > 0 && cr.height > 0) {
            previewWidth = Math.round(cr.width);
            previewHeight = Math.round(cr.height);
          }
        }
      });
      resizeObserver.observe(node);
    }
    return {
      destroy() {
        if (resizeObserver) {
          resizeObserver.disconnect();
          resizeObserver = null;
        }
      }
    };
  }

  async function loadMediaSource(source) {
    if (!source) return;
    stopCamera();
    recordAttemptId++;
    photoCaptureSeq++;
    stopVideoRecording();

    const target = source?.attach || source;
    const file = target instanceof Blob ? target : (target?.file || target?.blob || null);
    const meta = extractMediaSource(file || target);
    if (!meta) return;

    isGif = meta.isGif;
    isTextStory = false;
    mediaType = meta.mediaType;
    mediaFile = file;
    mediaNaturalWidth = Number(target?.width) > 0 ? Number(target.width) : 0;
    mediaNaturalHeight = Number(target?.height) > 0 ? Number(target.height) : 0;
    isVideoFrameReady = false;
    filterThumbnailUrl = target?.thumbnail || "";
    initialDoodleStrokes = null;
    layers = [];
    overlayHistory = [[]];
    overlayHistoryIndex = 0;
    selectedLayerId = null;
    editingLayerId = null;
    selectedFilter = "none";
    cropAspectMode = "free";
    cropAspectRatio = null;

    const path = target?.path || (typeof source === "string" ? source : meta.path);
    capturedMedia = {
      blob: file,
      path: path && !path.startsWith("blob:") ? path : undefined,
      name: meta.name || (meta.isVideo ? (meta.isGif ? "media.gif" : "media.mp4") : "media.jpg"),
      isVideo: meta.isVideo,
      isGif: meta.isGif
    };

    if (file) {
      mediaUrl = URL.createObjectURL(file);
    } else if (path) {
      mediaUrl = getProxiedMediaUrl(path);
    } else if (target?.url || target?.baseUrl) {
      mediaUrl = target.url || target.baseUrl;
    }

    if (meta.isGif) {
      try {
        const buf = file
          ? await file.arrayBuffer()
          : await (await fetch(getProxiedMediaUrl(mediaUrl))).arrayBuffer();
        await initGifDecoder(buf);
      } catch (err) {
        console.warn("Failed to decode GIF:", err);
      }
    } else if (meta.isVideo) {
      if (target?.duration && !isNaN(target.duration) && isFinite(target.duration) && target.duration > 0) {
        videoDuration = Number(target.duration);
        trimStart = 0;
        trimEnd = Math.min(videoDuration, 60);
      } else {
        videoDuration = 0;
        trimStart = 0;
        trimEnd = 0;
      }
      videoCurrentTime = 0;
    }

    cropRect = { x: 0, y: 0, w: 1, h: 1 };
    currentCropDraft = { ...cropRect };
    isCropModified = false;

    resetFraming();
    mode = "edit";
  }

  async function loadExternalMedia(file, attach) {
    await loadMediaSource(attach || file);
  }

  let cameraSeq = 0;

  async function startCamera(forceRestart = false) {
    if (!forceRestart && cameraStream && cameraStream.getVideoTracks().some((t) => t.readyState === "live")) {
      if (videoPreviewEl && videoPreviewEl.srcObject !== cameraStream) {
        videoPreviewEl.srcObject = cameraStream;
        videoPreviewEl.play().catch(() => {});
        mediaPipeline.setActiveVideoElement?.(videoPreviewEl);
      }
      return;
    }
    const prevDeviceId = cameraStream?.getVideoTracks()?.[0]?.getSettings?.()?.deviceId || null;
    const targetFacing = facingMode;
    stopCamera();
    const currentSeq = ++cameraSeq;

    let nextDev = null;
    let videoConstraint = { facingMode: { exact: targetFacing } };
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === "videoinput");
      if (videoInputs.length > 1) {
        const wantFront = targetFacing === "user";
        const byLabel = videoInputs.find((d) => {
          const lbl = (d.label || "").toLowerCase();
          return wantFront
            ? lbl.includes("front") || lbl.includes("user") || lbl.includes("selfie") || lbl.includes("facing front")
            : lbl.includes("back") || lbl.includes("rear") || lbl.includes("environment") || lbl.includes("facing back");
        });
        if (byLabel && byLabel.deviceId && byLabel.deviceId !== prevDeviceId) {
          nextDev = byLabel;
        } else if (prevDeviceId) {
          const idx = videoInputs.findIndex((d) => d.deviceId === prevDeviceId);
          if (idx !== -1) {
            nextDev = videoInputs[(idx + 1) % videoInputs.length];
          }
        }
        if (!nextDev) {
          nextDev = videoInputs.find((d) => d.deviceId && d.deviceId !== prevDeviceId) || null;
        }
        if (nextDev?.deviceId) {
          videoConstraint = { deviceId: { exact: nextDev.deviceId } };
        }
      }
    } catch {}

    const tryGetStream = async (video, audio) => {
      try {
        return await navigator.mediaDevices.getUserMedia({ video, audio });
      } catch {
        return null;
      }
    };

    let stream =
      (await tryGetStream({ ...videoConstraint, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, true)) ||
      (await tryGetStream({ ...videoConstraint, frameRate: { ideal: 30 } }, true)) ||
      (await tryGetStream(videoConstraint, true)) ||
      (await tryGetStream({ ...videoConstraint, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, false)) ||
      (await tryGetStream({ ...videoConstraint, frameRate: { ideal: 30 } }, false)) ||
      (await tryGetStream(videoConstraint, false)) ||
      (await tryGetStream({ facingMode: { ideal: targetFacing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, true)) ||
      (await tryGetStream({ facingMode: { ideal: targetFacing }, frameRate: { ideal: 30 } }, false)) ||
      (await tryGetStream({ facingMode: { ideal: targetFacing } }, false)) ||
      (await tryGetStream(true, true)) ||
      (await tryGetStream(true, false));

    if (currentSeq !== cameraSeq || !stream) {
      if (stream) stream.getTracks().forEach((track) => track.stop());
      return;
    }

    const trackSettings = stream.getVideoTracks()?.[0]?.getSettings?.();
    if (trackSettings?.facingMode === "user" || trackSettings?.facingMode === "environment") {
      facingMode = trackSettings.facingMode;
    } else if (nextDev?.label) {
      if (/back|rear|environment/i.test(nextDev.label)) facingMode = "environment";
      else if (/front|user|selfie/i.test(nextDev.label)) facingMode = "user";
    }

    mediaSourceToken++;
    cameraStream = stream;
    cameraFreezeSnapshotUrl = "";
    if (videoPreviewEl) {
      videoPreviewEl.srcObject = cameraStream;
      videoPreviewEl.play().catch(() => {});
      mediaPipeline.setActiveVideoElement?.(videoPreviewEl);
    }
    mediaPipeline.setOutputProfile?.({ maxLongEdge: 1280, maxShortEdge: 720, fps: 30 });
    mediaPipeline.setSourceTracks(
      cameraStream.getVideoTracks()[0] || null,
      cameraStream.getAudioTracks()[0] || null
    );
  }

  let cameraFreezeSnapshotUrl = "";
  let mediaSourceToken = 0;
  let isProcessingRecord = false;

  function stopCamera() {
    cameraSeq++;
    const sourceToken = mediaSourceToken;
    mediaPipeline.setActiveVideoElement?.(null);
    mediaPipeline.setOutputCanvas?.(null);
    mediaPipeline.clearOutputProfile?.();
    const tracksToStop = [];
    if (cameraStream) {
      tracksToStop.push(...cameraStream.getTracks());
      cameraStream = null;
    }
    if (videoPreviewEl) {
      try { videoPreviewEl.pause?.(); } catch {}
      if (videoPreviewEl.srcObject) {
        try {
          tracksToStop.push(...videoPreviewEl.srcObject.getTracks());
        } catch {}
      }
      videoPreviewEl.srcObject = null;
    }
    // Defer track/pipeline teardown past WebKitGTK's synchronous DOM unmount to avoid GStreamer pipeline deadlocks.
    setTimeout(() => {
      if (mediaSourceToken === sourceToken) {
        mediaPipeline.clearSourceTracks();
      }
      for (const track of tracksToStop) {
        try { track.stop(); } catch {}
      }
    }, 0);
  }

  function toggleCamera() {
    if (isRecording) return;
    if (videoPreviewEl && videoPreviewEl.videoWidth > 0) {
      try {
        const freezeCanvas = document.createElement("canvas");
        freezeCanvas.width = videoPreviewEl.videoWidth;
        freezeCanvas.height = videoPreviewEl.videoHeight;
        const freezeCtx = freezeCanvas.getContext("2d");
        freezeCtx.drawImage(videoPreviewEl, 0, 0);
        cameraFreezeSnapshotUrl = freezeCanvas.toDataURL("image/jpeg", 0.7);
      } catch (_) {}
    }
    facingMode = facingMode === "user" ? "environment" : "user";
    startCamera(true);
  }

  async function handleCapturePhoto() {
    if (isVideoHold || isRecording || (performance.now() - lastRecordEndTime < 450)) return;
    const sourceEl = (isEffectsActive && effectsCanvasEl) ? effectsCanvasEl : videoPreviewEl;
    if (!sourceEl) return;
    const captureSeq = ++photoCaptureSeq;
    const canvas = document.createElement("canvas");
    canvas.width = sourceEl.videoWidth || sourceEl.width || 1080;
    canvas.height = sourceEl.videoHeight || sourceEl.height || 1920;
    const ctx = canvas.getContext("2d");

    if (selectedFilter !== "none") {
      const f = FILTERS.find((x) => x.id === selectedFilter);
      if (f && f.css !== "none") ctx.filter = f.css;
    }

    if (facingMode === "user") {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }

    ctx.drawImage(sourceEl, 0, 0, canvas.width, canvas.height);

    canvas.toBlob((blob) => {
      if (!blob || captureSeq !== photoCaptureSeq || isTextStory || mode !== "camera") return;
      dismissCameraPluginOverlays();
      stopCamera();
      capturedMedia = {
        blob,
        name: `photo_${Date.now()}.jpg`,
        isVideo: false
      };
      mediaType = "photo";
      mediaUrl = URL.createObjectURL(blob);
      mediaNaturalWidth = canvas.width;
      mediaNaturalHeight = canvas.height;
      resetFraming();
      generateFilterThumbnail();
      mode = "edit";
    }, "image/jpeg", 0.95);
  }

  function handleShutterPointerDown(e) {
    if (isRecording || isStoppingRecord || isProcessingRecord || recordStartPromise) return;
    isVideoHold = false;
    activeShutterPointerId = e?.pointerId ?? null;
    stopRequestedDuringStart = false;
    if (holdTimeout) clearTimeout(holdTimeout);
    try {
      e?.currentTarget?.setPointerCapture?.(e.pointerId);
    } catch {}
    if (typeof window !== "undefined") {
      window.addEventListener("pointerup", handleShutterPointerUp);
      window.addEventListener("pointercancel", handleShutterPointerUp);
    }
    holdTimeout = setTimeout(() => {
      holdTimeout = null;
      if (isRecording || isStoppingRecord || isProcessingRecord || recordStartPromise) return;
      isVideoHold = true;
      const startPromise = startVideoRecording();
      recordStartPromise = startPromise;
      startPromise.finally(() => {
        if (recordStartPromise === startPromise) recordStartPromise = null;
        if (!isRecording) isVideoHold = false;
      });
    }, 250);
  }

  function handleShutterPointerUp(e) {
    if (activeShutterPointerId != null && e?.pointerId != null && e.pointerId !== activeShutterPointerId) {
      return;
    }
    activeShutterPointerId = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("pointerup", handleShutterPointerUp);
      window.removeEventListener("pointercancel", handleShutterPointerUp);
    }
    if (holdTimeout) {
      clearTimeout(holdTimeout);
      holdTimeout = null;
    }
    if (isVideoHold || isRecording) {
      lastRecordEndTime = performance.now();
      stopVideoRecording();
    }
  }

  async function startVideoRecording() {
    if (isRecording || isStoppingRecord || isProcessingRecord || !cameraStream) return;
    const attemptId = ++recordAttemptId;
    isRecording = true;
    recordStartTime = performance.now();
    recordDurationSec = 0;
    recordTimerId = setInterval(() => {
      recordDurationSec = Math.min(
        MAX_RECORD_SEC,
        Math.floor((performance.now() - recordStartTime) / 1000)
      );
      if (recordDurationSec >= MAX_RECORD_SEC) {
        stopVideoRecording();
      }
    }, 250);

    const effectiveStream = new MediaStream();
    if (isEffectsActive && effectsCanvasEl && typeof effectsCanvasEl.captureStream === 'function') {
      try {
        const fxStream = effectsCanvasEl.captureStream(30);
        fxStream.getVideoTracks().forEach((t) => effectiveStream.addTrack(t));
      } catch {
        cameraStream.getVideoTracks().forEach((t) => effectiveStream.addTrack(t));
      }
    } else {
      cameraStream.getVideoTracks().forEach((t) => effectiveStream.addTrack(t));
    }
    const processedAudio = mediaPipeline.getProcessedAudioTrack();
    if (processedAudio) {
      effectiveStream.addTrack(processedAudio);
    } else {
      cameraStream.getAudioTracks().forEach((t) => effectiveStream.addTrack(t));
    }

    if (isWebCodecsMp4Available()) {
      try {
        const encoder = new Mp4Encoder({
          width: 540,
          height: 960,
          fps: 30,
          mirror: facingMode === "user"
        });
        await encoder.start(effectiveStream);
        if (attemptId !== recordAttemptId || stopRequestedDuringStart || !isRecording) {
          try { encoder.abort(); } catch {}
          return;
        }
        mp4Encoder = encoder;
        return;
      } catch (err) {
        console.warn("[StoryComposerModal] WebCodecs Mp4Encoder failed, falling back to MediaRecorder:", err);
        if (attemptId !== recordAttemptId) return;
        mp4Encoder = null;
        if (stopRequestedDuringStart || !isRecording) return;
      }
    }

    if (typeof MediaRecorder === "undefined") {
      isRecording = false;
      if (recordTimerId) {
        clearInterval(recordTimerId);
        recordTimerId = null;
      }
      showAlert("Запись видео не поддерживается в этом окружении");
      return;
    }

    recordedChunks = [];
    const candidateMimeTypes = [
      "video/mp4;codecs=avc1,mp4a.40.2",
      "video/mp4;codecs=avc1",
      "video/mp4",
      "video/webm;codecs=vp8,opus",
      "video/webm;codecs=vp9,opus",
      "video/webm",
      "video/x-matroska"
    ];
    let mimeType = "";
    if (typeof MediaRecorder.isTypeSupported === "function") {
      mimeType = candidateMimeTypes.find((t) => {
        try {
          return MediaRecorder.isTypeSupported(t);
        } catch {
          return false;
        }
      }) || "";
    }

    try {
      mediaRecorder = new MediaRecorder(effectiveStream, mimeType ? { mimeType } : {});
      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) recordedChunks.push(e.data);
      };
      mediaRecorder.onerror = (e) => {
        console.warn("[StoryComposerModal] MediaRecorder error:", e?.error || e);
        isRecording = false;
        isProcessingRecord = false;
        if (recordTimerId) {
          clearInterval(recordTimerId);
          recordTimerId = null;
        }
        showAlert("Ошибка записи видео");
      };
      mediaRecorder.onstop = () => {
        isProcessingRecord = false;
        const resolvedMime = mediaRecorder?.mimeType || mimeType || "video/webm";
        const fullBlob = new Blob(recordedChunks, { type: resolvedMime });
        mediaRecorder = null;
        if (!fullBlob || fullBlob.size === 0) {
          showAlert("Не удалось записать видео (пустой файл)");
          return;
        }
        if (attemptId !== recordAttemptId || isTextStory || mode !== "camera") return;
        stopCamera();
        const ext = resolvedMime.includes("mp4") ? "mp4" : "webm";
        capturedMedia = {
          blob: fullBlob,
          name: `video_${Date.now()}.${ext}`,
          isVideo: true
        };
        mediaType = "video";
        mediaUrl = URL.createObjectURL(fullBlob);
        resetFraming();
        mode = "edit";
      };
      mediaRecorder.start(250);
    } catch (err) {
      console.warn("[StoryComposerModal] MediaRecorder start failed:", err);
      mediaRecorder = null;
      isRecording = false;
      if (recordTimerId) {
        clearInterval(recordTimerId);
        recordTimerId = null;
      }
      showAlert("Не удалось запустить запись видео");
    }
  }

  async function stopVideoRecording() {
    if (!isRecording || isStoppingRecord) return;
    const attemptId = recordAttemptId;
    isStoppingRecord = true;
    stopRequestedDuringStart = true;
    isRecording = false;
    if (recordTimerId) {
      clearInterval(recordTimerId);
      recordTimerId = null;
    }

    try {
      if (recordStartPromise) {
        try {
          await recordStartPromise;
        } catch {}
        recordStartPromise = null;
      }

      isProcessingRecord = true;
      if (mp4Encoder) {
        try {
          const mp4Blob = await mp4Encoder.stop();
          mp4Encoder = null;
          if (!mp4Blob || mp4Blob.size === 0) {
            showAlert("Не удалось сохранить записанное видео");
            return;
          }
          if (attemptId !== recordAttemptId || isTextStory || mode !== "camera") return;
          stopCamera();
          capturedMedia = {
            blob: mp4Blob,
            name: `video_${Date.now()}.mp4`,
            isVideo: true
          };
          mediaType = "video";
          mediaUrl = URL.createObjectURL(mp4Blob);
          resetFraming();
          mode = "edit";
        } catch (err) {
          console.warn("[StoryComposerModal] Mp4Encoder stop failed:", err);
          mp4Encoder = null;
          showAlert("Ошибка обработки записанного видео");
        } finally {
          isProcessingRecord = false;
        }
        return;
      }

      if (mediaRecorder && mediaRecorder.state !== "inactive") {
        try {
          try { mediaRecorder.requestData?.(); } catch {}
          mediaRecorder.stop();
        } catch (err) {
          console.warn("[StoryComposerModal] MediaRecorder stop failed:", err);
          mediaRecorder = null;
          isProcessingRecord = false;
          showAlert("Не удалось остановить запись видео");
        }
      } else {
        isProcessingRecord = false;
      }
    } finally {
      isStoppingRecord = false;
    }
  }

  function initGifDecoder(arrayBuffer) {
    try {
      gifDecoder = createGifDecoder(arrayBuffer);
      mediaNaturalWidth = gifDecoder.width;
      mediaNaturalHeight = gifDecoder.height;
      videoDuration = gifDecoder.duration;
      trimStart = 0;
      trimEnd = gifDecoder.duration;
      videoCurrentTime = 0;
      if (gifPreviewCanvas) {
        gifPreviewCanvas.width = gifDecoder.width;
        gifPreviewCanvas.height = gifDecoder.height;
      }
      renderCurrentGifFrame();
      generateFilterThumbnail();
      startPlaybackLoop();
    } catch (err) {
      console.warn("Failed to decode GIF metadata:", err);
    }
  }

  function renderCurrentGifFrame() {
    if (!gifPreviewCanvas || !gifDecoder) return;
    const frameMeta = gifDecoder.getMatchingFrame(videoCurrentTime);
    if (!frameMeta) return;
    const frameCanvas = gifDecoder.getFrameCanvas(frameMeta.index);
    if (!frameCanvas) return;
    const ctx = gifPreviewCanvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, gifPreviewCanvas.width, gifPreviewCanvas.height);
    ctx.drawImage(frameCanvas, 0, 0, gifPreviewCanvas.width, gifPreviewCanvas.height);
  }

  async function renderGif(trimStartSec, trimEndSec) {
    if (!gifDecoder) return null;
    return await renderGifToVideoBlob(gifDecoder, layers, {
      trimStartSec,
      trimEndSec,
      previewWidth,
      doodleCanvas,
      targetWidth: composerState?.onSave ? mediaNaturalWidth : 720,
      targetHeight: composerState?.onSave ? mediaNaturalHeight : 1280
    });
  }

  async function handlePickGalleryMedia() {
    try {
      const response = await pickFile({ type: "MEDIA" }).catch(() => null);
      if (response?.path) {
        await loadMediaSource({ path: response.path, mime: response.mime_type });
        return;
      }
    } catch (_) {}
    fallbackFileInput?.click();
  }

  async function processSelectedPath(filePath) {
    await loadMediaSource(filePath);
  }

  async function handleFileSelected(e) {
    const file = e.target.files?.[0];
    if (file) {
      await loadMediaSource(file);
    }
  }

  $: {
    if (audioTrackFile !== audioTrackUrlSource) {
      if (audioTrackUrl) {
        URL.revokeObjectURL(audioTrackUrl);
        audioTrackUrl = "";
      }
      audioTrackUrlSource = audioTrackFile;
      if (audioTrackFile instanceof Blob) {
        audioTrackUrl = URL.createObjectURL(audioTrackFile);
      }
    }
  }

  function syncMusicPlayback(shouldPlay, relSec = null) {
    if (!audioMainEl || !audioTrackUrl) return;
    if (typeof relSec === "number" && Number.isFinite(relSec) && relSec >= 0) {
      const dur = audioMainEl.duration;
      if (Number.isFinite(dur) && dur > 0) {
        try { audioMainEl.currentTime = relSec % dur; } catch {}
      }
    }
    if (shouldPlay) {
      audioMainEl.play().catch(() => {});
    } else {
      try { audioMainEl.pause(); } catch {}
    }
  }

  async function applySelectedAudioFile(file) {
    if (!file) return;
    if (composerState?.disableVideoSwitch && mediaType === "photo") return;
    audioTrackFile = file;
    audioTrackName = file.name || "audio";
    if (mediaType === "photo") {
      isPhotoToVideo = true;
      if (!videoDuration || videoDuration <= 0) {
        videoDuration = photoVideoDuration || 5;
        trimStart = 0;
        trimEnd = videoDuration;
      }
    }
    try {
      const actx = new (window.AudioContext || window.webkitAudioContext)();
      const ab = await file.slice(0).arrayBuffer();
      const decoded = await actx.decodeAudioData(ab);
      actx.close();
      if (decoded?.duration && Number.isFinite(decoded.duration)) {
        photoVideoDuration = Math.max(1, Math.round(decoded.duration));
      }
    } catch (_) {
      const tempAudio = new Audio();
      tempAudio.src = URL.createObjectURL(file);
      tempAudio.onloadedmetadata = () => {
        if (tempAudio.duration && Number.isFinite(tempAudio.duration)) {
          photoVideoDuration = Math.max(1, Math.round(tempAudio.duration));
        }
        URL.revokeObjectURL(tempAudio.src);
      };
    }
    await tick();
    if (!isVideoPaused || mediaType === "photo") {
      syncMusicPlayback(true, 0);
    }
  }

  async function handleAudioSelected(e) {
    const file = e.target.files?.[0];
    if (e.target) e.target.value = "";
    await applySelectedAudioFile(file);
  }

  function removeAudio() {
    syncMusicPlayback(false);
    audioTrackFile = null;
    audioTrackName = "";
  }

  function handleImageLoad(e) {
    const el = e.currentTarget;
    mediaNaturalWidth = el.naturalWidth || 1080;
    mediaNaturalHeight = el.naturalHeight || 1920;
    generateFilterThumbnail();
  }

  function syncVideoNaturalDimensions(el) {
    if (!el) return;
    if (el.videoWidth > 0 && el.videoHeight > 0) {
      mediaNaturalWidth = el.videoWidth;
      mediaNaturalHeight = el.videoHeight;
    } else if (!isAttachmentMode && !mediaNaturalWidth) {
      mediaNaturalWidth = 1080;
      mediaNaturalHeight = 1920;
    }
  }

  function handleVideoLoadedMetadata(e) {
    const el = e.currentTarget || videoMainEl;
    if (!el) return;
    syncVideoNaturalDimensions(el);
    if (el.duration && !isNaN(el.duration) && isFinite(el.duration) && el.duration > 0) {
      videoDuration = el.duration;
      if (!(trimEnd > trimStart && trimEnd <= videoDuration + 0.1)) {
        trimStart = 0;
        trimEnd = Math.min(videoDuration, 60);
        videoCurrentTime = 0;
      } else {
        videoCurrentTime = trimStart;
        try { el.currentTime = trimStart; } catch {}
      }
    }
    isVideoPaused = false;
    generateVideoThumbnail();
    el.play().catch(() => {});
    startPlayheadSync();
  }

  let playheadRaf = null;

  function startPlayheadSync() {
    isVideoPaused = false;
    syncMusicPlayback(true);
    if (playheadRaf) return;
    const step = () => {
      if (videoMainEl && !videoMainEl.paused) {
        videoCurrentTime = videoMainEl.currentTime;
        if (!isVideoSeeking && trimEnd > trimStart && videoCurrentTime >= trimEnd) {
          isVideoSeeking = true;
          videoMainEl.currentTime = trimStart;
          setTimeout(() => {
            isVideoSeeking = false;
          }, 150);
        }
        playheadRaf = requestAnimationFrame(step);
      } else {
        playheadRaf = null;
      }
    };
    playheadRaf = requestAnimationFrame(step);
  }

  function stopPlayheadSync() {
    isVideoPaused = true;
    syncMusicPlayback(false);
    if (playheadRaf) {
      cancelAnimationFrame(playheadRaf);
      playheadRaf = null;
    }
  }

  function startPlaybackLoop() {
    if (!isGif || animFrameId) return;
    lastGifTick = performance.now();
    function tick(now) {
      if (isGif && gifDecoder) {
        const dt = (now - lastGifTick) / 1000;
        lastGifTick = now;
        videoCurrentTime += dt;
        if (trimEnd > trimStart && videoCurrentTime >= trimEnd) {
          videoCurrentTime = trimStart;
        } else if (videoDuration > 0 && videoCurrentTime >= videoDuration) {
          videoCurrentTime = 0;
        }
        renderCurrentGifFrame();
      }
      animFrameId = requestAnimationFrame(tick);
    }
    animFrameId = requestAnimationFrame(tick);
    isVideoPaused = false;
  }

  function stopPlaybackLoop() {
    stopPlayheadSync();
    if (animFrameId) {
      cancelAnimationFrame(animFrameId);
      animFrameId = null;
    }
  }

  function handleVideoCanPlay(e) {
    const el = e.currentTarget || videoMainEl;
    if (!el) return;
    generateVideoThumbnail();
    el.play().catch(() => {});
    startPlayheadSync();
  }

  function handleVideoTimeUpdate(e) {
    const cur = e.currentTarget.currentTime;
    videoCurrentTime = cur;
    if ((!filterThumbnailUrl || filterThumbnailUrl.length < 500) && cur > 0.05) {
      generateVideoThumbnail();
    }
    if (!isVideoSeeking && trimEnd > trimStart && cur >= trimEnd) {
      isVideoSeeking = true;
      e.currentTarget.currentTime = trimStart;
      setTimeout(() => {
        isVideoSeeking = false;
      }, 150);
    }
  }

  function handleVideoEnded() {
    if (videoMainEl) {
      videoMainEl.currentTime = trimStart;
      videoMainEl.play().catch(() => {});
    }
    syncMusicPlayback(true, 0);
  }

  function handleTrimmerChange(e) {
    trimStart = e.detail.trimStart;
    trimEnd = e.detail.trimEnd;
    if (isGif) {
      videoCurrentTime = trimStart;
      renderCurrentGifFrame();
    }
  }

  function handleTrimmerSeek(e) {
    videoCurrentTime = e.detail.time;
    syncMusicPlayback(!isVideoPaused, Math.max(0, e.detail.time - trimStart));
    if (isGif) {
      renderCurrentGifFrame();
    } else if (videoMainEl && !isVideoSeeking) {
      isVideoSeeking = true;
      videoMainEl.currentTime = e.detail.time;
      setTimeout(() => {
        isVideoSeeking = false;
      }, 120);
    }
  }

  function resetFraming() {
    mediaPanX = 0;
    mediaPanY = 0;
    mediaZoom = 1.0;
  }

  let isVideoPaused = false;
  let isVideoFrameReady = false;
  let mediaPointerDownX = 0;
  let mediaPointerDownY = 0;

  function isCanvasBlack(ctx, width, height) {
    try {
      const data = ctx.getImageData(0, 0, Math.min(width, 32), Math.min(height, 32)).data;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 15 || data[i + 1] > 15 || data[i + 2] > 15) {
          return false;
        }
      }
    } catch {}
    return true;
  }

  function generateVideoThumbnail() {
    if (!videoMainEl || videoMainEl.videoWidth === 0) return;
    try {
      const snapCanvas = document.createElement("canvas");
      snapCanvas.width = 120;
      snapCanvas.height = Math.round(120 * (videoMainEl.videoHeight / videoMainEl.videoWidth));
      const snapCtx = snapCanvas.getContext("2d");
      snapCtx.drawImage(videoMainEl, 0, 0, snapCanvas.width, snapCanvas.height);
      if (isCanvasBlack(snapCtx, snapCanvas.width, snapCanvas.height)) {
        return;
      }
      const url = snapCanvas.toDataURL("image/jpeg", 0.75);
      if (url && url.length > 500) {
        filterThumbnailUrl = url;
      }
    } catch (_) {}
  }

  function generateFilterThumbnail() {
    try {
      if (mediaType === "video" && !isGif) {
        generateVideoThumbnail();
        return;
      }
      const snapCanvas = document.createElement("canvas");
      snapCanvas.width = 72;
      snapCanvas.height = 72;
      const snapCtx = snapCanvas.getContext("2d");
      if (mediaUrl) {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.src = mediaUrl;
        img.onload = () => {
          snapCtx.drawImage(img, 0, 0, 72, 72);
          filterThumbnailUrl = snapCanvas.toDataURL("image/jpeg", 0.7);
        };
      }
    } catch (_) {}
  }

  function toggleMediaPlayback() {
    if (mediaType === "video" && videoMainEl) {
      if (videoMainEl.paused) {
        videoMainEl.play().catch(() => {});
        isVideoPaused = false;
        syncMusicPlayback(true);
      } else {
        videoMainEl.pause();
        isVideoPaused = true;
        syncMusicPlayback(false);
      }
    } else if (isGif) {
      if (animFrameId) {
        stopPlaybackLoop();
        syncMusicPlayback(false);
      } else {
        startPlaybackLoop();
        syncMusicPlayback(true);
      }
    } else if (audioTrackUrl) {
      if (audioMainEl && !audioMainEl.paused) {
        syncMusicPlayback(false);
        isVideoPaused = true;
      } else {
        syncMusicPlayback(true);
        isVideoPaused = false;
      }
    }
  }

  let activeTouchPts = new Map();

  function getTouchPairDist(ptsMap) {
    const arr = Array.from(ptsMap.values());
    if (arr.length < 2) return 0;
    return Math.hypot(arr[1].x - arr[0].x, arr[1].y - arr[0].y);
  }

  function handleMediaPointerDown(e) {
    if (e.pointerType === "touch") {
      activeTouchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouchPts.size === 2) {
        isPanningMedia = false;
        mediaPinchStartDist = Math.max(1, getTouchPairDist(activeTouchPts));
        mediaPinchStartZoom = mediaZoom;
        return;
      }
    }
    if (isDrawingMode || activeDrawer === "drawing" || activeDrawer === "crop") return;
    if (e.target.closest(".overlay-item-wrapper") || e.target.closest(".interactive-ctrl")) {
      return;
    }
    const hadActiveSelection = Boolean(selectedLayerId || editingLayerId || activeDrawer === "text");
    selectedLayerId = null;
    editingLayerId = null;
    if (activeDrawer === "text") {
      activeDrawer = "none";
    }
    dismissedOverlayOnPointerDown = hadActiveSelection;

    mediaPointerDownX = e.clientX;
    mediaPointerDownY = e.clientY;

    const canPan = isAttachmentMode ? mediaZoom > 1.02 : (isNon916 || mediaZoom > 1.0);
    if (canPan) {
      isPanningMedia = true;
      mediaPanStartX = e.clientX;
      mediaPanStartY = e.clientY;
      initialMediaPanX = mediaPanX;
      initialMediaPanY = mediaPanY;
      window.addEventListener("pointermove", handleMediaPointerMove);
      window.addEventListener("pointerup", handleMediaPointerUp);
      window.addEventListener("pointercancel", handleMediaPointerUp);
    }
  }

  function handleMediaPointerMove(e) {
    if (e.pointerType === "touch" && activeTouchPts.has(e.pointerId)) {
      activeTouchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouchPts.size >= 2 && mediaPinchStartDist > 0) {
        const dist = getTouchPairDist(activeTouchPts);
        const minZoom = isAttachmentMode ? 1.0 : 0.65;
        mediaZoom = Math.max(minZoom, Math.min(4.0, mediaPinchStartZoom * (dist / mediaPinchStartDist)));
        if (mediaZoom <= 1.001) {
          mediaPanX = 0;
          mediaPanY = 0;
        }
        return;
      }
    }
    if (!isPanningMedia) return;
    const dx = e.clientX - mediaPanStartX;
    const dy = e.clientY - mediaPanStartY;

    const extraPan = !isAttachmentMode && isNon916 ? 120 : 0;
    const maxPanX = Math.max(0, ((previewWidth * mediaZoom) - previewWidth) / 2 + extraPan);
    const maxPanY = Math.max(0, ((previewHeight * mediaZoom) - previewHeight) / 2 + extraPan);

    mediaPanX = Math.max(-maxPanX, Math.min(maxPanX, initialMediaPanX + dx));
    mediaPanY = Math.max(-maxPanY, Math.min(maxPanY, initialMediaPanY + dy));
  }

  function handleMediaPointerUp(e) {
    if (e?.pointerId !== undefined) {
      activeTouchPts.delete(e.pointerId);
    }
    if (activeTouchPts.size < 2) {
      mediaPinchStartDist = 0;
    }
    isPanningMedia = false;
    window.removeEventListener("pointermove", handleMediaPointerMove);
    window.removeEventListener("pointerup", handleMediaPointerUp);
    window.removeEventListener("pointercancel", handleMediaPointerUp);
  }

  function handleMediaClick(e) {
    if (dismissedOverlayOnPointerDown) {
      dismissedOverlayOnPointerDown = false;
      return;
    }
    if (isDrawingMode || activeDrawer === "drawing" || activeDrawer === "crop") return;
    if (e.target.closest(".overlay-item-wrapper") || e.target.closest(".interactive-ctrl")) {
      return;
    }
    const dx = Math.abs(e.clientX - mediaPointerDownX);
    const dy = Math.abs(e.clientY - mediaPointerDownY);
    if (dx > 8 || dy > 8) return;
    toggleMediaPlayback();
  }

  function handleMediaWheel(e) {
    if (e.target.closest(".overlay-item-wrapper") || e.target.closest(".interactive-ctrl")) {
      return;
    }
    e.preventDefault();
    const delta = e.deltaY * -0.0015;
    const minZoom = isAttachmentMode ? 1.0 : 0.65;
    mediaZoom = Math.max(minZoom, Math.min(3.0, mediaZoom + delta));
    if (mediaZoom <= 1.001) {
      mediaPanX = 0;
      mediaPanY = 0;
    }
  }

  function recordHistorySnapshot() {
    const snap = JSON.parse(JSON.stringify(layers));
    if (overlayHistoryIndex < overlayHistory.length - 1) {
      overlayHistory = overlayHistory.slice(0, overlayHistoryIndex + 1);
    }
    overlayHistory.push(snap);
    overlayHistoryIndex = overlayHistory.length - 1;
  }

  function undoOverlay() {
    if (!canUndoOverlay) return;
    overlayHistoryIndex--;
    layers = JSON.parse(JSON.stringify(overlayHistory[overlayHistoryIndex]));
    selectedLayerId = null;
  }

  function redoOverlay() {
    if (!canRedoOverlay) return;
    overlayHistoryIndex++;
    layers = JSON.parse(JSON.stringify(overlayHistory[overlayHistoryIndex]));
    selectedLayerId = null;
  }

  function addLinkLayer() {
    let url = linkInputUrl.trim();
    if (!url) return;
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      url = "https://" + url;
    }

    if (editingLayerId) {
      layers = layers.map((l) => (l.id === editingLayerId ? { ...l, url } : l));
      editingLayerId = null;
    } else {
      const layer = {
        id: nextLayerId++,
        type: "link",
        x: 0.5,
        y: 0.78,
        scale: 1,
        rotation: 0,
        url
      };
      layers = [...layers, layer];
      selectedLayerId = layer.id;
    }

    linkInputUrl = "";
    activeDrawer = "none";
    recordHistorySnapshot();
  }

  function toggleDrawer(name) {
    if (name === "stickers") {
      if (activeDrawer === "text") finishTextEditing();
      activeDrawer = "none";
      const sheetHandle = openSheet(
        StoryStickerSheet,
        {
          initialTab: "emoji",
          onSelectSticker: (detail) => handleStickerSelect({ detail }),
          onSelectEmoji: (detail) => handleEmojiSelect({ detail }),
        },
        {
          onClose: () => {
            activeStickerSheetLayerId = null;
          },
        }
      );
      activeStickerSheetLayerId = sheetHandle?.id || null;
      return;
    }
    if (activeDrawer === name) {
      if (name === "text") finishTextEditing();
      else activeDrawer = "none";
    } else {
      if (activeDrawer === "text") finishTextEditing();
      activeDrawer = name;
      if (name === "text") {
        let activeTextLayer = layers.find((l) => l.id === selectedLayerId && l.type === "text");
        if (!activeTextLayer) {
          const layer = {
            id: nextLayerId++,
            type: "text",
            x: 0.5,
            y: 0.45,
            scale: 1,
            rotation: 0,
            boxWidth: 260,
            text: "Текст",
            color: selectedTextColor,
            bg: selectedTextBg,
            fontFamily: selectedFontFamily
          };
          layers = [...layers, layer];
          selectedLayerId = layer.id;
          editingLayerId = layer.id;
          recordHistorySnapshot();
        } else {
          editingLayerId = activeTextLayer.id;
          selectedTextColor = activeTextLayer.color || "#ffffff";
          selectedTextBg = activeTextLayer.bg || "rgba(0,0,0,0.7)";
          selectedFontFamily = activeTextLayer.fontFamily || "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
        }
      }
    }
  }

  function setTextBg(bgValue) {
    selectedTextBg = bgValue;
    if (editingLayerId) {
      layers = layers.map((l) => (l.id === editingLayerId ? { ...l, bg: bgValue } : l));
    }
  }

  function setTextColor(colorValue) {
    selectedTextColor = colorValue;
    if (editingLayerId) {
      layers = layers.map((l) => (l.id === editingLayerId ? { ...l, color: colorValue } : l));
    }
  }

  function setTextFont(fontVal) {
    selectedFontFamily = fontVal;
    fontDropdownOpen = false;
    if (editingLayerId) {
      layers = layers.map((l) => (l.id === editingLayerId ? { ...l, fontFamily: fontVal } : l));
    }
  }

  function finishTextEditing() {
    activeDrawer = "none";
    editingLayerId = null;
    fontDropdownOpen = false;
    recordHistorySnapshot();
  }

  function selectCropAspect(detail) {
    const id = typeof detail === "string" ? detail : detail?.id || "free";
    cropAspectMode = id;
    if (!detail || detail.ratio === null || id === "free") {
      cropAspectRatio = null;
    } else if (detail.ratio === "original" || id === "original") {
      cropAspectRatio = mediaNaturalWidth && mediaNaturalHeight ? mediaNaturalWidth / mediaNaturalHeight : null;
    } else if (typeof detail.ratio === "number" && detail.ratio > 0) {
      cropAspectRatio = detail.ratio;
    }
  }

  function handleEditOverlay(e) {
    const item = e.detail;
    if (!item) return;
    if (item.type === "text") {
      selectedLayerId = item.id;
      editingLayerId = item.id;
      selectedTextColor = item.color || "#ffffff";
      selectedTextBg = item.bg || "rgba(0,0,0,0.7)";
      selectedFontFamily = item.fontFamily || "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
      activeDrawer = "text";
    } else if (item.type === "link") {
      editingLayerId = item.id;
      linkInputUrl = item.url || "";
      activeDrawer = "link";
    }
  }

  function handleStickerSelect(e) {
    const sticker = e.detail?.sticker || e.detail;
    if (!sticker) return;
    const layer = {
      id: nextLayerId++,
      type: "sticker",
      x: 0.5,
      y: 0.5,
      scale: 1,
      rotation: 0,
      sticker
    };
    layers = [...layers, layer];
    selectedLayerId = layer.id;
    activeDrawer = "none";
    recordHistorySnapshot();
  }

  function handleEmojiSelect(e) {
    const emoji = e.detail?.emoji || e.detail;
    if (!emoji) return;
    const layer = {
      id: nextLayerId++,
      type: "emoji",
      x: 0.5,
      y: 0.5,
      scale: 1,
      rotation: 0,
      emoji
    };
    layers = [...layers, layer];
    selectedLayerId = layer.id;
    activeDrawer = "none";
    recordHistorySnapshot();
  }

  function handleLayerChange(e) {
    const updated = e.detail;
    layers = layers.map((l) => (l.id === updated.id ? updated : l));
  }

  function handleLayerCommit(e) {
    recordHistorySnapshot();
  }

  function handleLayerDelete(e) {
    const id = e.detail;
    layers = layers.filter((l) => l.id !== id);
    if (selectedLayerId === id) {
      selectedLayerId = null;
    }
    recordHistorySnapshot();
  }

  function openColorPicker(target) {
    colorPickerTarget = target;
    isColorPickerOpen = true;
  }

  function handleColorApply(e) {
    const color = e.detail.color;
    if (colorPickerTarget === "doodle") {
      doodleColor = color;
    } else if (colorPickerTarget === "text-color") {
      setTextColor(color);
    } else if (colorPickerTarget === "text-bg") {
      setTextBg(color);
    }
    isColorPickerOpen = false;
  }

  function handleDoodleHistoryChange(e) {
    canUndoDoodle = e.detail.canUndo;
    canRedoDoodle = e.detail.canRedo;
  }

  async function ensureDiskPath(media, defaultExt = "jpg", isVideo = false) {
    if (typeof media === "string" && !media.startsWith("blob:") && !media.startsWith("data:")) {
      return media;
    }
    if (
      media?.path &&
      typeof media.path === "string" &&
      !media.path.startsWith("blob:") &&
      !media.path.startsWith("data:")
    ) {
      return media.path;
    }
    const blob = media instanceof Blob ? media : media?.blob || media;
    if (!blob) throw new Error("Нет медиафайла для сохранения");
    const buffer = await blob.arrayBuffer();
    const bytes = Array.from(new Uint8Array(buffer));
    const ext = media.name?.split(".").pop() || defaultExt;
    return await invoke("save_temp_media", {
      bytes,
      extension: ext,
      isVideo: Boolean(isVideo)
    });
  }

  async function compositePhotoBlob() {
    const canvas = document.createElement("canvas");
    let targetW = 1080;
    let targetH = 1920;

    const origW = mediaNaturalWidth || 1080;
    const origH = mediaNaturalHeight || 1920;

    if (isAttachmentMode) {
      targetW = Math.max(1, Math.round(origW * cropRect.w));
      targetH = Math.max(1, Math.round(origH * cropRect.h));
    }

    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (isTextStory && !mediaUrl) {
      const [c1, c2] = TEXT_BG_PRESETS[textBgIndex] || TEXT_BG_PRESETS[0];
      const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
      grad.addColorStop(0, c1);
      grad.addColorStop(1, c2);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    if (mediaUrl) {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = mediaUrl;
      await new Promise((resolve) => {
        img.onload = resolve;
        img.onerror = resolve;
      });

      if (img.width && img.height) {
        const imgRatio = img.width / img.height;

        if (selectedFilter !== "none") {
          const f = FILTERS.find((x) => x.id === selectedFilter);
          if (f && f.css !== "none") ctx.filter = f.css;
        }

        const scaleRatioX = canvas.width / (previewWidth || 360);
        const scaleRatioY = canvas.height / (previewHeight || 640);
        const exportPanX = mediaPanX * scaleRatioX;
        const exportPanY = mediaPanY * scaleRatioY;
        const exportZoom = mediaZoom || 1.0;

        let baseW = canvas.width;
        let baseH = canvas.width / imgRatio;

        if (isAttachmentMode) {
          const sx = cropRect.x * img.width;
          const sy = cropRect.y * img.height;
          const sw = cropRect.w * img.width;
          const sh = cropRect.h * img.height;
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        } else {
          if (cropRect.w < 0.999 || cropRect.h < 0.999 || cropRect.x > 0.001 || cropRect.y > 0.001) {
            const sx = cropRect.x * img.width;
            const sy = cropRect.y * img.height;
            const sw = cropRect.w * img.width;
            const sh = cropRect.h * img.height;
            const cropRatio = sw / sh;
            let fitW = canvas.width;
            let fitH = canvas.width / cropRatio;
            if (fitH > canvas.height) {
              fitH = canvas.height;
              fitW = canvas.height * cropRatio;
            }
            const posX = (canvas.width - fitW) / 2;
            const posY = (canvas.height - fitH) / 2;
            ctx.drawImage(img, sx, sy, sw, sh, posX, posY, fitW, fitH);
          } else {
            if (baseH < canvas.height && !isNon916) {
              baseH = canvas.height;
              baseW = canvas.height * imgRatio;
            } else if (baseH > canvas.height) {
              baseH = canvas.height;
              baseW = canvas.height * imgRatio;
            }
            const posX = (canvas.width - baseW * exportZoom) / 2 + exportPanX;
            const posY = (canvas.height - baseH * exportZoom) / 2 + exportPanY;
            ctx.drawImage(img, posX, posY, baseW * exportZoom, baseH * exportZoom);
          }
        }
        ctx.filter = "none";

        if (selectedFilter !== "none") {
          try {
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            applyFilterToImageData(imgData, selectedFilter);
            ctx.putImageData(imgData, 0, 0);
          } catch (_) {}
        }
      }
    }

    await renderStoryLayersToCanvas(
      ctx,
      layers,
      canvas.width,
      canvas.height,
      previewWidth,
      doodleCanvas,
      isAttachmentMode ? cropRect : null,
      null,
      doodleCanvas?.getStrokes?.() || null,
    );

    return await new Promise((resolve) => {
      canvas.toBlob(resolve, isAttachmentMode && (mediaUrl || "").endsWith(".png") ? "image/png" : "image/jpeg", 0.96);
    });
  }

  async function renderPhotoVideo(photoBlob, audioFile, durationSec = 5) {
    return await renderPhotoToVideoBlob(photoBlob, audioFile, durationSec, {
      isAttachmentMode: Boolean(composerState?.onSave),
      photoVideoDuration
    });
  }

  async function prepareFinalVideoBlob() {
    if (isGif) {
      statusMessage = "Конвертация анимации...";
      return await renderGif(trimStart, trimEnd);
    }
    if (mediaType === "photo" && (isPhotoToVideo || audioTrackFile)) {
      statusMessage = "Создание видео...";
      const finalPhotoBlob = await compositePhotoBlob();
      return await renderPhotoVideo(
        finalPhotoBlob,
        audioTrackFile,
        photoVideoDuration || 5
      );
    }
    const hasLayers = layers && layers.length > 0;
    const hasDoodle = Boolean(doodleCanvas?.hasContent?.());
    const hasFilter = selectedFilter && selectedFilter !== "none";
    const hasTrim = trimStart > 0.05 || (videoDuration > 0 && trimEnd < videoDuration - 0.05);
    const hasCrop = cropRect.w < 0.999 || cropRect.h < 0.999 || cropRect.x > 0.001 || cropRect.y > 0.001;
    const hasAudio = Boolean(audioTrackFile);

    if (hasTrim || hasCrop || hasLayers || hasDoodle || hasFilter || isAudioMuted || hasAudio) {
      statusMessage = "Обработка видео...";
      if (videoMainEl) {
        try {
          const vw = videoMainEl.videoWidth || 720;
          const vh = videoMainEl.videoHeight || 1280;
          const cx = Math.round(cropRect.x * vw);
          const cy = Math.round(cropRect.y * vh);
          const cw = Math.round(cropRect.w * vw);
          const ch = Math.round(cropRect.h * vh);

          let targetWidth = 720;
          let targetHeight = 1280;
          if (isAttachmentMode) {
            targetWidth = Math.min(1280, cw);
            targetHeight = Math.round(targetWidth * (ch / cw));
            if (targetHeight > 1280) {
              targetHeight = 1280;
              targetWidth = Math.round(targetHeight * (cw / ch));
            }
          }
          targetWidth = Math.round(targetWidth / 2) * 2;
          targetHeight = Math.round(targetHeight / 2) * 2;

          const filterCss = selectedFilter !== "none" ? FILTERS.find(x => x.id === selectedFilter)?.css : "none";

          const cutBytes = await cropVideoToMp4(videoMainEl, {
            startSec: trimStart,
            endSec: trimEnd > 0 ? trimEnd : (videoDuration || 15),
            cropX: cx,
            cropY: cy,
            cropWidth: cw,
            cropHeight: ch,
            targetWidth,
            targetHeight,
            layers,
            doodleCanvas,
            doodleStrokes: doodleCanvas?.getStrokes?.() || null,
            cropRect: isAttachmentMode ? cropRect : null,
            previewWidth,
            filterCss,
            muted: isAudioMuted,
            audioFile: audioTrackFile || null
          });
          return new Blob([cutBytes], { type: "video/mp4" });
        } catch (err) {
          console.error("[StoryComposer] cropVideoToMp4 failed:", err);
          showAlert(err?.message || "Не удалось обработать видео");
          throw err;
        }
      }
    }
    return capturedMedia.blob;
  }

  async function handlePublish() {
    if (isPublishing || (!capturedMedia && !isTextStory)) return;
    isPublishing = true;
    statusMessage = composerState?.onSave ? "Сохранение..." : "Подготовка...";

    try {
      if (composerState?.onSave) {
        if (mediaType === "video") {
          const doodleStrokes = doodleCanvas?.getStrokes?.() || [];
          const hasLayers = layers && layers.length > 0;
          const hasDoodle = doodleStrokes.length > 0 || Boolean(doodleCanvas?.hasContent?.());
          const hasFilter = selectedFilter && selectedFilter !== "none";
          const hasTrim = trimStart > 0.05 || (videoDuration > 0 && trimEnd < videoDuration - 0.05);
          const hasCrop = cropRect.w < 0.999 || cropRect.h < 0.999 || cropRect.x > 0.001 || cropRect.y > 0.001;
          const hasAudio = Boolean(audioTrackFile);
          const hasAnyEdit = hasLayers || hasDoodle || hasFilter || hasTrim || hasCrop || isAudioMuted || hasAudio;

          const doodleDataUrl = hasDoodle && doodleCanvas?.getCanvas?.() ? doodleCanvas.getCanvas().toDataURL("image/png") : null;
          let previewThumbUrl = null;
          try {
            if (videoMainEl && videoMainEl.videoWidth > 0 && videoMainEl.videoHeight > 0) {
              const sc = document.createElement("canvas");
              const scale = Math.min(1, 320 / Math.max(videoMainEl.videoWidth, videoMainEl.videoHeight));
              sc.width = Math.max(1, Math.round(videoMainEl.videoWidth * scale));
              sc.height = Math.max(1, Math.round(videoMainEl.videoHeight * scale));
              const sctx = sc.getContext("2d");
              if (sctx) {
                sctx.drawImage(videoMainEl, 0, 0, sc.width, sc.height);
                if (hasDoodle && doodleCanvas?.getCanvas?.()) {
                  sctx.drawImage(doodleCanvas.getCanvas(), 0, 0, sc.width, sc.height);
                }
                previewThumbUrl = sc.toDataURL("image/jpeg", 0.8);
              }
            }
          } catch {}

          const filterCss = hasFilter ? (FILTERS.find((x) => x.id === selectedFilter)?.css || "none") : "none";
          const editMeta = hasAnyEdit
            ? {
                cropRect: { ...cropRect },
                trimStart,
                trimEnd: trimEnd > 0 ? trimEnd : (videoDuration || 0),
                videoDuration,
                muted: Boolean(isAudioMuted),
                filterId: selectedFilter,
                filterCss,
                layers: layers.map((l) => ({ ...l })),
                doodleStrokes,
                doodleDataUrl,
                audioBlob: audioTrackFile || null,
                audioName: audioTrackName || null,
                previewWidth,
                previewHeight,
                videoWidth: videoMainEl?.videoWidth || mediaNaturalWidth || 0,
                videoHeight: videoMainEl?.videoHeight || mediaNaturalHeight || 0,
              }
            : null;

          const sourcePath = capturedMedia.path || composerState?.attach?.path || composerState?.attach?.localPath;
          composerState.onSave({
            path: sourcePath,
            isVideo: true,
            editMeta,
            previewThumbUrl,
          });
          handleClose();
          return;
        }
        if (mediaType === "photo" && isPhotoToVideo) {
          const finalVideoBlob = await prepareFinalVideoBlob();
          const tempPath = await ensureDiskPath(
            finalVideoBlob || capturedMedia.path,
            "mp4",
            true
          );
          composerState.onSave({ path: tempPath, isVideo: true });
        } else {
          const doodleStrokes = doodleCanvas?.getStrokes?.() || [];
          const hasDoodle = doodleStrokes.length > 0 || Boolean(doodleCanvas?.hasContent?.());
          const hasLayers = layers && layers.length > 0;
          const hasFilter = selectedFilter && selectedFilter !== "none";
          const hasCrop = cropRect.w < 0.999 || cropRect.h < 0.999 || cropRect.x > 0.001 || cropRect.y > 0.001;
          const filterCss = hasFilter ? (FILTERS.find((x) => x.id === selectedFilter)?.css || "none") : "none";
          const photoEditMeta =
            hasDoodle || hasLayers || hasFilter || hasCrop
              ? {
                  cropRect: { ...cropRect },
                  filterId: selectedFilter,
                  filterCss,
                  layers: layers.map((l) => ({ ...l })),
                  doodleStrokes,
                }
              : null;
          const finalPhotoBlob = await compositePhotoBlob();
          const tempPath = await ensureDiskPath(finalPhotoBlob, "jpg", false);
          composerState.onSave({ path: tempPath, isVideo: false, editMeta: photoEditMeta });
        }
        handleClose();
        return;
      }

      const payloadLayers = layers
        .filter((l) => l.type === "link" && l.url)
        .map((l) => ({
          type: 0,
          coordinates: {
            x: l.x,
            y: l.y,
            w: 0.75,
            h: 0.05,
            rotation: l.rotation || 0
          },
          clickableLink: { url: l.url }
        }));

      let publishResp = null;
      const storyExpirationMs = storyTtlHours * 3600000;
      if (mediaType === "video" || (mediaType === "photo" && (isPhotoToVideo || audioTrackFile))) {
        statusMessage = "Обработка видео...";
        const exportBlob = await prepareFinalVideoBlob();
        const tempPath = await ensureDiskPath(
          exportBlob || capturedMedia.path,
          "mp4",
          true
        );
        const isPhotoVideoExport = mediaType === "photo" && (isPhotoToVideo || Boolean(audioTrackFile));
        const durMs = Math.round(
          (isPhotoVideoExport ? (photoVideoDuration || 5) : (trimEnd - trimStart || videoDuration || photoVideoDuration || 15)) * 1000
        );

        statusMessage = "Загрузка видео...";
        const tokenObj = await $API.uploadStoryVideo(tempPath, durMs);
        publishResp = await $API.publishVideoStory({
          videoToken: tokenObj.token,
          durationMs: durMs,
          settings: audience,
          expiration: storyExpirationMs,
          layers: payloadLayers,
          isMuted: isAudioMuted,
          blacklistIds
        });
        if (isInvokeError(publishResp)) {
          throw new Error(publishResp?.error || "Публикация отклонена сервером");
        }
      } else {
        statusMessage = "Создание фото-истории...";
        const finalPhotoBlob = await compositePhotoBlob();
        const tempPath = await ensureDiskPath(finalPhotoBlob, "jpg", false);

        statusMessage = "Загрузка фото...";
        const token = await $API.uploadStoryPhoto(tempPath);
        publishResp = await $API.publishPhotoStory({
          photoToken: token,
          settings: audience,
          expiration: storyExpirationMs,
          layers: payloadLayers,
          blacklistIds
        });
        if (isInvokeError(publishResp)) {
          throw new Error(publishResp?.error || "Публикация отклонена сервером");
        }
        if (!Array.isArray(publishResp?.stories) || !publishResp.stories[0]) {
          publishResp = { ...(publishResp || {}), _fallbackPhotoBlob: finalPhotoBlob };
        }
      }

      const myId = Number($currentUser);
      const isVid = mediaType === "video" || isPhotoToVideo || Boolean(audioTrackFile);
      const serverStory = Array.isArray(publishResp?.stories) ? publishResp.stories[0] : null;
      const fallbackPhotoUrl = !serverStory && !isVid && !mediaUrl && publishResp?._fallbackPhotoBlob
        ? await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
            reader.onerror = () => resolve("");
            reader.readAsDataURL(publishResp._fallbackPhotoBlob);
          })
        : "";
      const newStoryItem = serverStory
        ? {
            ...serverStory,
            settings: serverStory.settings ?? audience,
            expiration: serverStory.expiration ?? storyExpirationMs
          }
        : {
        id: Date.now(),
        cid: Date.now(),
        time: Date.now(),
        media: isVid
          ? {
              _type: "VIDEO",
              path: mediaFile?.path || null,
              thumbnail: filterThumbnailUrl || ""
            }
          : {
              _type: "PHOTO",
              baseUrl: mediaUrl || fallbackPhotoUrl,
              path: mediaFile?.path || null
            },
        layers: payloadLayers,
        settings: audience,
        expiration: storyExpirationMs
      };
      if (myId) {
        addStoryLocally(myId, newStoryItem);
      }

      if (publishResp?.storiesPreview) {
        updateStoryPreviewFromPush(publishResp.storiesPreview);
      }

      await refreshStoriesFeed($API);
      handleClose();
    } catch (err) {
      const errMsg = err?.message || String(err);
      statusMessage = "Ошибка: " + errMsg;
      showAlert("Ошибка при публикации истории: " + errMsg);
    } finally {
      isPublishing = false;
    }
  }

  $: canResetAll =
    canUndoDoodle ||
    layers.length > 0 ||
    selectedFilter !== "none" ||
    isCropApplied ||
    Boolean(audioTrackFile) ||
    isPhotoToVideo ||
    Math.abs(mediaZoom - 1) > 0.01 ||
    Math.abs(mediaPanX) > 1 ||
    Math.abs(mediaPanY) > 1;

  function resetAllEdits() {
    doodleCanvas?.clear?.();
    initialDoodleStrokes = null;
    layers = [];
    overlayHistory = [[]];
    overlayHistoryIndex = 0;
    selectedLayerId = null;
    editingLayerId = null;
    selectedFilter = "none";
    cropRect = { x: 0, y: 0, w: 1, h: 1 };
    currentCropDraft = { ...cropRect };
    cropAspectMode = "free";
    cropAspectRatio = null;
    isCropModified = false;
    cropOverlayRef?.reset?.();
    audioTrackFile = null;
    audioTrackName = "";
    isPhotoToVideo = false;
    mediaZoom = 1.0;
    mediaPanX = 0;
    mediaPanY = 0;
    activeDrawer = "none";
  }

  function handleClose() {
    if (typeof document !== "undefined") {
      document.body.classList.remove("story-camera-active");
    }
    dismissCameraPluginOverlays();
    isTextStory = false;
    if (activeStickerSheetLayerId) {
      dismissLayer(activeStickerSheetLayerId);
      activeStickerSheetLayerId = null;
    }
    stopCamera();
    recordAttemptId++;
    photoCaptureSeq++;
    stopVideoRecording();
    isVideoHold = false;
    activeShutterPointerId = null;
    recordStartPromise = null;
    stopPlaybackLoop();
    if (mediaUrl && mediaUrl.startsWith("blob:")) {
      URL.revokeObjectURL(mediaUrl);
    }
    syncMusicPlayback(false);
    if (audioTrackUrl) {
      URL.revokeObjectURL(audioTrackUrl);
      audioTrackUrl = "";
      audioTrackUrlSource = null;
    }
    if (videoMainEl) {
      try {
        videoMainEl.pause();
      } catch (_) {}
    }
    if (typeof close === "function") {
      close();
    } else {
      closeStoryComposer();
    }
    dispatch("close");
  }
</script>

{#if isOpen}
  <div
    class="composer-overlay"
    role="dialog"
    aria-modal="true"
  >
    <StoryComposerHeader
      {mode}
      {canUndoOverlay}
      {canRedoOverlay}
      {canUndoDoodle}
      {canRedoDoodle}
      {activeDrawer}
      {isAttachmentMode}
      {canResetAll}
      {mediaType}
      {isAudioMuted}
      on:close={handleClose}
      on:undo={undoOverlay}
      on:redo={redoOverlay}
      on:undoDoodle={() => doodleCanvas?.undo()}
      on:redoDoodle={() => doodleCanvas?.redo()}
      on:resetAll={resetAllEdits}
      on:toggleDrawer={(e) => toggleDrawer(e.detail)}
      on:toggleMute={() => {
        isAudioMuted = !isAudioMuted;
        if (videoMainEl) videoMainEl.muted = isAudioMuted;
      }}
      on:selectAudio={(e) => {
        applySelectedAudioFile(e.detail?.file);
      }}
    />

    <div
      class="composer-middle-workspace"
      class:is-edit-mode={mode === "edit"}
      on:pointerdown={handleMediaPointerDown}
      on:pointermove={handleMediaPointerMove}
      on:pointerup={handleMediaPointerUp}
      on:pointercancel={handleMediaPointerUp}
      role="presentation"
    >
      {#if mode === "camera"}
        <div class="camera-stream-wrapper">
          <video
            bind:this={videoPreviewEl}
            autoplay
            playsinline
            muted
            poster="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>"
            class="camera-stream-video"
            class:mirror={facingMode === "user"}
            on:playing={() => (cameraFreezeSnapshotUrl = "")}
            style="opacity: {isEffectsActive ? 0 : 1}; pointer-events: {isEffectsActive ? 'none' : 'auto'}; filter: {selectedFilter !== 'none' ? FILTERS.find(x => x.id === selectedFilter)?.css : 'none'};"
          ></video>
          <canvas
            bind:this={effectsCanvasEl}
            class="camera-stream-video camera-effects-canvas"
            class:mirror={facingMode === "user"}
            style="opacity: {isEffectsActive ? 1 : 0}; pointer-events: none;"
          ></canvas>

          {#if cameraFreezeSnapshotUrl}
            <img
              src={cameraFreezeSnapshotUrl}
              alt=""
              class="camera-stream-video camera-freeze-frame"
            />
          {/if}

          {#if isProcessingRecord}
            <div class="camera-processing-overlay" transition:fade={{ duration: 150 }}>
              <div class="processing-spinner"></div>
            </div>
          {/if}

          {#if isRecording}
            <div class="camera-record-badge">
              <div class="record-pulse-dot"></div>
              <span>{formatRecordTimer(recordDurationSec)} / 00:{MAX_RECORD_SEC < 10 ? '0' : ''}{MAX_RECORD_SEC}</span>
            </div>
          {/if}

          <div class="camera-top-actions">
            {#each $pluginStoryActions as item (item.id)}
              <PluginMountSlot {item} context={{}} className="plugin-story-action-wrapper" />
            {/each}

            <button
              type="button"
              class="camera-top-btn"
              disabled={isRecording || isStoppingRecord || isProcessingRecord}
              on:click={enterTextStoryMode}
              title="Текстовая история"
              aria-label="Текстовая история"
            >
              <span class="text-story-mode-icon">Aa</span>
            </button>
          </div>

          <div class="camera-floating-controls">
            <div class="camera-controls-left">
              <button
                type="button"
                class="gallery-picker-btn"
                title="Выбрать файл"
                on:click={handlePickGalleryMedia}
              >
                <img src="/icons/stories/gallery.svg" alt="" width="22" height="22" />
              </button>
              <input
                bind:this={fallbackFileInput}
                type="file"
                accept="image/*,video/*"
                on:change={handleFileSelected}
                style="display: none;"
              />
            </div>

            <button
              type="button"
              class="camera-shutter-btn"
              class:recording={isRecording}
              on:click={handleCapturePhoto}
              on:pointerdown={handleShutterPointerDown}
              on:pointerup={handleShutterPointerUp}
              on:pointercancel={handleShutterPointerUp}
              title="Нажмите для фото, удерживайте для видео"
              aria-label="Сделать снимок или записать видео"
            >
              {#if isRecording}
                <svg class="shutter-progress-ring" viewBox="0 0 80 80">
                  <circle
                    cx="40"
                    cy="40"
                    r="36"
                    class="progress-ring-circle"
                    style="stroke-dashoffset: {226.19 * (1 - recordDurationSec / MAX_RECORD_SEC)};"
                  />
                </svg>
              {/if}
              <div class="shutter-inner-dot"></div>
            </button>

            <div class="camera-floating-side-actions">
              <button
                type="button"
                class="camera-switch-btn"
                on:click={toggleCamera}
                title="Сменить камеру"
                aria-label="Сменить камеру"
              >
                <img src="/icons/flip-camera.svg" alt="" width="22" height="22" />
              </button>
            </div>
          </div>
        </div>
      {:else}
        <div class="workspace-stage" use:observeWorkspaceSize>
        <div
          class="story-preview-wrapper"
          class:attachment-fitted={isAttachmentMode}
          class:is-cropping={activeDrawer === "crop"}
          style={fittedPreviewStyle}
          use:observeCanvasSize
          on:pointerdown={handleMediaPointerDown}
          on:mousedown={handleMediaPointerDown}
          on:click={handleMediaClick}
          on:wheel={handleMediaWheel}
          role="presentation"
        >
          <div
            class="story-transform-stage"
            style={croppedStageTransform}
          >
            {#if isGif}
              <canvas
                bind:this={gifPreviewCanvas}
                width={mediaNaturalWidth || 720}
                height={mediaNaturalHeight || 1280}
                class="story-main-media"
                style="{mediaClipStyle} filter: {selectedFilter !== 'none' ? FILTERS.find(x => x.id === selectedFilter)?.css : 'none'};"
              ></canvas>
            {:else if mediaType === "video"}
              {#if composerState?.attach?.thumbnail || filterThumbnailUrl}
                <img
                  src={composerState?.attach?.thumbnail || filterThumbnailUrl}
                  alt=""
                  class="story-main-media"
                  style="z-index: var(--z-base, 1); {mediaClipStyle} filter: {selectedFilter !== 'none' ? FILTERS.find(x => x.id === selectedFilter)?.css : 'none'};"
                />
              {/if}
              <video
                bind:this={videoMainEl}
                src={mediaUrl}
                crossorigin="anonymous"
                class="story-main-media"
                autoplay
                muted={isAudioMuted}
                playsinline
                preload="auto"
                on:loadedmetadata={handleVideoLoadedMetadata}
                on:loadeddata={(e) => {
                  syncVideoNaturalDimensions(e.currentTarget);
                  if (e.currentTarget.videoWidth > 0) isVideoFrameReady = true;
                  generateVideoThumbnail();
                }}
                on:canplay={(e) => {
                  syncVideoNaturalDimensions(e.currentTarget);
                  if (e.currentTarget.videoWidth > 0) isVideoFrameReady = true;
                  handleVideoCanPlay(e);
                }}
                on:play={startPlayheadSync}
                on:pause={stopPlayheadSync}
                on:ended={handleVideoEnded}
                on:timeupdate={handleVideoTimeUpdate}
                style="z-index: var(--z-panel, 2); visibility: {isVideoFrameReady ? 'visible' : 'hidden'}; {mediaClipStyle} filter: {selectedFilter !== 'none' ? FILTERS.find(x => x.id === selectedFilter)?.css : 'none'};"
              ></video>
            {:else if isTextStory}
              {@const [bg1, bg2] = TEXT_BG_PRESETS[textBgIndex] || TEXT_BG_PRESETS[0]}
              <div
                class="story-main-media text-story-canvas-bg"
                style="background: linear-gradient(135deg, {bg1}, {bg2});"
              ></div>
              <button
                type="button"
                class="text-bg-cycle-pill interactive-ctrl"
                on:click|stopPropagation={cycleTextStoryBg}
                title="Сменить фон"
              >
                Фон
              </button>
            {:else}
              <img
                src={mediaUrl}
                alt=""
                class="story-main-media"
                on:load={handleImageLoad}
                style="{mediaClipStyle} filter: {selectedFilter !== 'none' ? FILTERS.find(x => x.id === selectedFilter)?.css : 'none'};"
              />
            {/if}

            <StoryDoodleCanvas
              bind:this={doodleCanvas}
              isEnabled={isDrawingMode}
              tool={doodleTool}
              brushColor={doodleColor}
              brushSize={doodleSize}
              width={previewWidth}
              height={previewHeight}
              initialStrokes={initialDoodleStrokes}
              on:historyChange={handleDoodleHistoryChange}
            />

            {#each layers as layer (layer.id)}
              <StoryOverlayItem
                item={layer}
                isSelected={selectedLayerId === layer.id}
                isEditing={activeDrawer === "text" && editingLayerId === layer.id}
                containerWidth={previewWidth}
                containerHeight={previewHeight}
                zoom={mediaZoom}
                on:select={(e) => {
                  selectedLayerId = e.detail;
                  editingLayerId = null;
                }}
                on:change={handleLayerChange}
                on:commit={handleLayerCommit}
                on:edit={handleEditOverlay}
                on:stopEdit={(e) => {
                  editingLayerId = null;
                  selectedLayerId = e.detail?.id || layer.id;
                }}
                on:delete={handleLayerDelete}
              />
            {/each}
          </div>

          {#if isNon916 && !isAttachmentMode && activeDrawer !== "crop"}
            <div class="framing-guides-overlay" aria-hidden="true">
              <div class="framing-badge">9:16</div>
            </div>
          {/if}

          {#if (mediaType === "video" || isGif) && isVideoPaused && !isDrawingMode && activeDrawer !== "drawing"}
            <div class="composer-play-badge" on:click|stopPropagation={toggleMediaPlayback} aria-label="Воспроизвести">
              <img src="/icons/stories/play.svg" alt="" width="34" height="34" />
            </div>
          {/if}

          {#if activeDrawer === "crop"}
            <StoryCropOverlay
              bind:this={cropOverlayRef}
              crop={cropRect}
              containerWidth={previewWidth}
              containerHeight={previewHeight}
              imageBounds={imgBounds}
              aspectRatio={cropAspectRatio}
              on:change={(e) => {
                currentCropDraft = e.detail.crop;
                isCropModified = e.detail.isModified;
              }}
            />
          {/if}
        </div>
        </div>
      {/if}
    </div>

    {#if mode === "edit"}
      {#if audioTrackUrl}
        <audio bind:this={audioMainEl} src={audioTrackUrl} loop style="display: none;"></audio>
      {/if}
      <div class="composer-bottom-stack">
        {#if audioTrackName}
          <div class="audio-pill-bar interactive-ctrl" transition:fade={{ duration: 150 }}>
            <div class="audio-info">
              <img src="/icons/stories/music.svg" alt="" width="14" height="14" />
              <span>{audioTrackName}</span>
            </div>
            <button type="button" class="audio-del-btn" on:click={removeAudio}>✕</button>
          </div>
        {/if}

        {#if hasTrimmer}
          <div class="video-trimmer-section interactive-ctrl">
            <StoryTrimmer
              videoDuration={videoDuration || photoVideoDuration || 5}
              currentTime={videoCurrentTime}
              {trimStart}
              {trimEnd}
              on:change={handleTrimmerChange}
              on:seek={handleTrimmerSeek}
            />
          </div>
        {/if}

        <div class:attachment-bottom-slot={isAttachmentMode}>
        {#if isAttachmentMode && activeDrawer === "none"}
          <div class="attachment-bottom-tools">
            <div class="attachment-tools-pill" use:horizontalWheel>
              <button
                type="button"
                class="att-tool-btn"
                on:click={() => toggleDrawer("drawing")}
                title="Рисование"
                aria-label="Рисование"
              >
                <img src="/icons/stories/pencil.svg" alt="" width="20" height="20" />
              </button>

              <button
                type="button"
                class="att-tool-btn"
                on:click={() => toggleDrawer("crop")}
                title="Кадрирование"
                aria-label="Кадрирование"
              >
                <img src="/icons/stories/crop.svg" alt="" width="20" height="20" />
              </button>

              <button
                type="button"
                class="att-tool-btn"
                on:click={() => toggleDrawer("text")}
                title="Текст"
                aria-label="Текст"
              >
                <img src="/icons/stories/text.svg" alt="" width="20" height="20" />
              </button>

              <button
                type="button"
                class="att-tool-btn"
                on:click={() => toggleDrawer("stickers")}
                title="Стикеры и эмодзи"
                aria-label="Стикеры и эмодзи"
              >
                <img src="/icons/smile.svg" alt="" width="20" height="20" />
              </button>

              {#if !isTextStory}
                <button
                  type="button"
                  class="att-tool-btn"
                  on:click={() => toggleDrawer("filters")}
                  title="Фильтры"
                  aria-label="Фильтры"
                >
                  <img src="/icons/stories/filters.svg" alt="" width="20" height="20" />
                </button>
              {/if}

              {#if mediaType === "video"}
                <button
                  type="button"
                  class="att-tool-btn"
                  class:is-active={isAudioMuted}
                  on:click={() => {
                    isAudioMuted = !isAudioMuted;
                    if (videoMainEl) videoMainEl.muted = isAudioMuted;
                  }}
                  title={isAudioMuted ? "Включить звук" : "Выключить звук"}
                  aria-label="Звук"
                >
                  <img src={isAudioMuted ? "/icons/stories/sound-off.svg" : "/icons/stories/sound-on.svg"} alt="" width="20" height="20" />
                </button>
              {/if}

              {#if (mediaType === "photo" || mediaType === "video") && !composerState?.disableVideoSwitch}
                <label class="att-tool-btn" class:is-active={Boolean(audioTrackName)} title="Музыка" aria-label="Добавить музыку">
                  <img src="/icons/stories/music.svg" alt="" width="20" height="20" />
                  <input
                    type="file"
                    accept="audio/*"
                    on:change={handleAudioSelected}
                    style="display: none;"
                  />
                </label>
              {/if}
            </div>
          </div>
        {/if}

        {#if activeDrawer !== "none" && activeDrawer !== "stickers" && activeDrawer !== "link"}
          <div class="composer-drawer-dock" transition:fly={{ y: isAttachmentMode ? 0 : 24, duration: isAttachmentMode ? 0 : 150 }}>
            <StoryDrawer
              {activeDrawer}
              {hasTrimmer}
              disableTransitions={isAttachmentMode}
              filters={FILTERS}
              {selectedFilter}
              {filterThumbnailUrl}
              {mediaUrl}
              isVideoStory={mediaType === "video"}
              textBgOptions={TEXT_BG_OPTIONS}
              {selectedTextBg}
              presetColors={PRESET_COLORS}
              {selectedTextColor}
              {availableFonts}
              {selectedFontFamily}
              bind:fontDropdownOpen
              {doodleColor}
              bind:doodleSize
              bind:doodleTool
              {canUndoDoodle}
              {doodleCanvas}
              cropModified={isCropModified}
              {cropAspectMode}
              on:selectFilter={(e) => (selectedFilter = e.detail)}
              on:selectCropAspect={(e) => selectCropAspect(e.detail)}
              on:setTextBg={(e) => setTextBg(e.detail)}
              on:setTextColor={(e) => setTextColor(e.detail)}
              on:setTextFont={(e) => setTextFont(e.detail)}
              on:openColorPicker={(e) => openColorPicker(e.detail)}
              on:finishText={finishTextEditing}
              on:close={() => (activeDrawer = "none")}
              on:cropApply={() => {
                cropRect = { ...currentCropDraft };
                activeDrawer = "none";
              }}
              on:cropReset={() => {
                cropOverlayRef?.reset?.();
                cropRect = { x: 0, y: 0, w: 1, h: 1 };
                currentCropDraft = { ...cropRect };
                cropAspectMode = "free";
                cropAspectRatio = null;
                isCropModified = false;
              }}
              on:cropCancel={() => {
                currentCropDraft = { ...cropRect };
                activeDrawer = "none";
              }}
            />
          </div>
        {/if}
        </div>
      </div>

      <div class="composer-dedicated-footer" class:is-attachment-footer={Boolean(composerState?.onSave)}>
        {#if composerState?.onSave}
          <button
            type="button"
            class="footer-circle-btn cancel"
            on:click={handleClose}
            title="Отмена"
            aria-label="Отмена"
          >
            <img src="/icons/close.svg" alt="" width="18" height="18" />
          </button>

          <div class="footer-center-slot">
            {#if mediaType === "photo" && !composerState?.disableVideoSwitch}
              <div class="sliding-switch-container">
                <div
                  class="sliding-switch-pill"
                  style="transform: translateX({isPhotoToVideo ? '100%' : '0%'});"
                ></div>
                <button
                  type="button"
                  class="switch-tab-btn"
                  class:active={!isPhotoToVideo}
                  on:click={() => (isPhotoToVideo = false)}
                >
                  Фото
                </button>
                <button
                  type="button"
                  class="switch-tab-btn"
                  class:active={isPhotoToVideo}
                  on:click={() => {
                    isPhotoToVideo = true;
                    if (!videoDuration || videoDuration <= 0) {
                      videoDuration = photoVideoDuration || 5;
                      trimStart = 0;
                      trimEnd = videoDuration;
                    }
                  }}
                >
                  Видео
                </button>
              </div>
            {/if}
          </div>

          <button
            type="button"
            class="footer-circle-btn done"
            disabled={isPublishing}
            on:click|stopPropagation={handlePublish}
            title="Готово"
            aria-label="Готово"
          >
            {#if isPublishing}
              <div class="btn-spinner"></div>
            {:else}
              <img src="/icons/check.svg" alt="" width="19" height="19" />
            {/if}
          </button>
        {:else}
          <div class="footer-control-row">
            {#if mediaType === "photo" && !composerState?.disableVideoSwitch}
              <div class="sliding-switch-container">
                <div
                  class="sliding-switch-pill"
                  style="transform: translateX({isPhotoToVideo ? '100%' : '0%'});"
                ></div>
                <button
                  type="button"
                  class="switch-tab-btn"
                  class:active={!isPhotoToVideo}
                  on:click={() => (isPhotoToVideo = false)}
                >
                  Фото
                </button>
                <button
                  type="button"
                  class="switch-tab-btn"
                  class:active={isPhotoToVideo}
                  on:click={() => {
                    isPhotoToVideo = true;
                    if (!videoDuration || videoDuration <= 0) {
                      videoDuration = photoVideoDuration || 5;
                      trimStart = 0;
                      trimEnd = videoDuration;
                    }
                  }}
                >
                  Видео
                </button>
              </div>
            {/if}

            <button
              type="button"
              class="audience-modal-btn"
              on:click={openAudienceSettingsModal}
              title="Настройки публикации"
            >
              <span>{audience === 2 ? "Контакты" : "Все"} · {storyTtlHours}ч</span>
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
          </div>

          <button
            type="button"
            class="composer-send-btn"
            disabled={isPublishing}
            on:click={handlePublish}
          >
            {#if isPublishing}
              <div class="btn-spinner"></div>
              <span>Залить</span>
            {:else}
              <span>Залить</span>
              <img src="/icons/send.svg" alt="" width="18" height="18" />
            {/if}
          </button>
        {/if}
      </div>
    {/if}

    {#if activeDrawer === "link"}
      <div class="sub-modal-backdrop" transition:fade={{ duration: 150 }} on:click|self={() => (activeDrawer = "none")}>
        <div class="sub-modal-card" transition:fly={{ y: 20, duration: 180 }}>
          <h3>{editingLayerId ? "Редактировать ссылку" : "Добавить ссылку"}</h3>
          <input
            type="url"
            bind:value={linkInputUrl}
            placeholder="https://example.com"
            class="modal-input"
          />
          <div class="sub-modal-buttons">
            <button type="button" class="sub-modal-cancel" on:click={() => (activeDrawer = "none")}>
              Отмена
            </button>
            <button type="button" class="sub-modal-confirm" on:click={addLinkLayer}>
              {editingLayerId ? "Обновить" : "Добавить"}
            </button>
          </div>
        </div>
      </div>
    {/if}

    {#if isColorPickerOpen}
      <div
        class="color-picker-portal"
        transition:fade={{ duration: 140 }}
        on:click|self={() => (isColorPickerOpen = false)}
      >
        <div class="color-picker-card" transition:fly={{ y: 20, duration: 160 }}>
          <ColorPicker
            color={colorPickerTarget === "doodle"
              ? doodleColor
              : colorPickerTarget === "text-color"
              ? selectedTextColor
              : selectedTextBg}
            on:color={handleColorApply}
            on:close={() => (isColorPickerOpen = false)}
          />
        </div>
      </div>
    {/if}
  </div>
{/if}

<style>
  .composer-overlay {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal, 7);
    background: var(--editor-bg);
    display: flex;
    flex-direction: column;
    height: 100%;
    height: 100dvh;
    overflow: hidden;
    user-select: none;
    touch-action: none;
  }

  .composer-middle-workspace {
    flex: 1;
    min-height: 0;
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--editor-bg);
    overflow: hidden;
  }

  .composer-middle-workspace.is-edit-mode {
    padding: 8px 12px 4px;
    box-sizing: border-box;
  }

  .workspace-stage {
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .camera-stream-wrapper {
    width: 100%;
    height: 100%;
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #000000;
  }

  .camera-freeze-frame {
    position: absolute;
    inset: 0;
    opacity: 0.72;
    z-index: var(--z-base, 1);
    pointer-events: none;
  }

  .camera-processing-overlay {
    position: absolute;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: var(--z-floating, 5);
    pointer-events: all;
  }

  .processing-spinner {
    width: 44px;
    height: 44px;
    border: 3px solid rgba(255, 255, 255, 0.2);
    border-top-color: #3b82f6;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  .camera-stream-video {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .camera-stream-video.mirror {
    transform: scaleX(-1);
  }

  .camera-effects-canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    pointer-events: none;
    z-index: var(--z-base, 1);
  }

  .camera-record-badge {
    position: absolute;
    top: calc(62px + var(--safe-area-top, var(--safe-top, 0px)));
    left: 50%;
    transform: translateX(-50%);
    background: rgba(0, 0, 0, 0.65);
    border: 1px solid rgba(255, 255, 255, 0.15);
    padding: 6px 14px;
    border-radius: 20px;
    display: flex;
    align-items: center;
    gap: 8px;
    color: #ffffff;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    z-index: var(--z-header, 4);
  }

  .record-pulse-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #ef4444;
    animation: pulseDot 1s infinite;
  }

  @keyframes pulseDot {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.3; transform: scale(0.85); }
  }

  .camera-top-actions {
    position: absolute;
    top: calc(9px + var(--safe-area-top, var(--safe-top, 0px)));
    right: calc(12px + var(--safe-right, 0px));
    display: flex;
    flex-direction: row-reverse;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    max-width: calc(100% - 76px);
    z-index: calc(var(--z-header, 4) + 1);
    pointer-events: none;
  }

  .camera-top-btn {
    width: 40px;
    height: 40px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--viewer-control-bg);
    border: 1px solid var(--viewer-control-border);
    color: var(--viewer-text);
    display: flex;
    align-items: center;
    justify-content: center;
    outline: none;
    cursor: pointer;
    pointer-events: auto;
    transition: transform 0.15s, background-color 0.15s;
  }
  .camera-top-btn:hover {
    background: var(--viewer-control-hover);
    transform: scale(1.06);
  }

  .camera-floating-controls {
    position: absolute;
    bottom: calc(28px + var(--safe-area-bottom, var(--safe-bottom, 0px)));
    left: 0;
    right: 0;
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 12px;
    padding: 0 24px;
    box-sizing: border-box;
    z-index: var(--z-header, 4);
    pointer-events: none;
  }

  .camera-controls-left {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    min-width: 0;
    pointer-events: none;
  }

  .gallery-picker-btn {
    pointer-events: auto;
  }

  .camera-floating-side-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    min-width: 0;
    pointer-events: auto;
  }

  .camera-shutter-btn {
    position: relative;
    justify-self: center;
    flex-shrink: 0;
    width: 76px;
    height: 76px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border-radius: 50%;
    background: transparent;
    border: 4px solid var(--viewer-text, #ffffff);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    appearance: none;
    -webkit-appearance: none;
    line-height: 0;
    outline: none;
    transition: transform 0.18s cubic-bezier(0.34, 1.56, 0.64, 1);
    pointer-events: auto;
  }
  .camera-shutter-btn:active {
    transform: scale(0.92);
  }
  .camera-shutter-btn.recording {
    border-color: var(--status-danger, #ce4257);
    animation: shutterPulse 1s infinite;
  }
  .shutter-inner-dot {
    width: 60px;
    height: 60px;
    flex-shrink: 0;
    display: block;
    border-radius: 50%;
    background: var(--viewer-text, #ffffff);
    transition: transform 0.18s, border-radius 0.18s, background 0.18s;
  }
  .camera-shutter-btn.recording .shutter-inner-dot {
    background: var(--status-danger, #ce4257);
    transform: scale(0.65);
    border-radius: 8px;
  }

  .shutter-progress-ring {
    position: absolute;
    inset: -6px;
    width: calc(100% + 12px);
    height: calc(100% + 12px);
    transform: rotate(-90deg);
    pointer-events: none;
  }

  .progress-ring-circle {
    fill: none;
    stroke: var(--status-danger, #ce4257);
    stroke-width: 4px;
    stroke-dasharray: 226.19;
    stroke-linecap: round;
    transition: stroke-dashoffset 0.25s linear;
  }

  @keyframes shutterPulse {
    0%, 100% { transform: scale(1); }
    50% { transform: scale(1.08); }
  }

  .gallery-picker-btn {
    width: 48px;
    height: 48px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--viewer-control-bg);
    border: 1px solid var(--viewer-control-border);
    color: var(--viewer-text);
    display: flex;
    align-items: center;
    justify-content: center;
    outline: none;
    cursor: pointer;
  }

  .camera-switch-btn {
    width: 48px;
    height: 48px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--viewer-control-bg);
    border: 1px solid var(--viewer-control-border);
    color: var(--viewer-text);
    display: flex;
    align-items: center;
    justify-content: center;
    outline: none;
    cursor: pointer;
    transition: transform 0.15s, background-color 0.15s;
  }
  .camera-switch-btn:hover {
    background: var(--viewer-control-hover);
    transform: scale(1.08);
  }

  :global(.plugin-story-action-wrapper) {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    pointer-events: auto;
  }

  :global(body.story-camera-active .plugin-global-modal .mxp-wa-backdrop-dismiss) {
    bottom: calc(116px + var(--safe-area-bottom, var(--safe-bottom, 0px)));
  }

  .story-preview-wrapper {
    position: relative;
    aspect-ratio: 9 / 16;
    height: 100%;
    max-width: calc(100vh * 9 / 16);
    background: #000000;
    overflow: hidden;
    touch-action: none;
  }

  .story-preview-wrapper.attachment-fitted {
    aspect-ratio: auto;
    height: auto;
    max-width: 100%;
    max-height: 100%;
    border-radius: 12px;
    background: var(--editor-bg);
    overflow: hidden;
    transition: opacity 0.12s ease;
  }
  .story-preview-wrapper.attachment-fitted.is-cropping {
    border-radius: 0;
    overflow: visible;
  }

  @media (max-width: 768px) {
    .story-preview-wrapper:not(.attachment-fitted) {
      width: 100%;
      height: 100%;
      max-width: 100%;
      border-radius: 0 !important;
    }
  }

  .composer-play-badge {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 64px;
    height: 64px;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.55);
    display: flex;
    align-items: center;
    justify-content: center;
    color: #ffffff;
    cursor: pointer;
    z-index: var(--z-sheet, 7);
    transition: transform 0.15s, background 0.15s;
  }

  .composer-play-badge img {
    display: block;
    transform: translateX(2px);
  }

  .composer-play-badge:hover {
    transform: translate(-50%, -50%) scale(1.08);
    background: rgba(0, 0, 0, 0.7);
  }

  .story-transform-stage {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    transform-origin: center center;
    z-index: var(--z-panel, 2);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .story-main-media {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    z-index: var(--z-panel, 2);
    transform-origin: center center;
    transition: filter 0.35s ease;
  }

  .framing-guides-overlay {
    position: absolute;
    inset: 0;
    z-index: var(--z-chat, 3);
    pointer-events: none;
    border: 1.5px solid rgba(255, 255, 255, 0.35);
  }

  .framing-badge {
    position: absolute;
    top: 10px;
    left: 10px;
    padding: 3px 8px;
    background: rgba(0, 0, 0, 0.65);
    border-radius: 6px;
    color: rgba(255, 255, 255, 0.8);
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 600;
  }

  .composer-bottom-stack {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
    background: var(--editor-bg);
    z-index: var(--z-floating, 5);
    position: relative;
  }

  .video-trimmer-section {
    background: var(--bg-surface);
    padding: 6px 16px;
    border-top: 1px solid var(--border-subtle);
    z-index: var(--z-header, 4);
  }

  .audio-pill-bar {
    align-self: center;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 14px;
    background: var(--bg-surface-elevated);
    color: var(--text-primary);
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
    border-radius: 20px;
    border: 1px solid var(--accent-primary);
    z-index: var(--z-floating, 5);
  }
  .audio-info {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .audio-del-btn {
    background: transparent;
    border: none;
    color: var(--text-muted);
    cursor: pointer;
    font-size: var(--font-size-caption-dynamic, 12px);
    padding: 0 4px;
  }
  .audio-del-btn:hover {
    color: var(--status-danger);
  }

  .attachment-bottom-slot {
    display: grid;
    grid-template-areas: "slot";
    align-items: center;
    min-height: 58px;
  }

  .attachment-bottom-slot > .attachment-bottom-tools,
  .attachment-bottom-slot > .composer-drawer-dock {
    grid-area: slot;
  }

  .composer-drawer-dock {
    position: relative;
    width: 100%;
    background: transparent;
    padding: 4px 12px 6px;
    z-index: var(--z-sheet, 7);
    box-sizing: border-box;
  }

  .attachment-bottom-tools {
    display: flex;
    justify-content: center;
    padding: 4px 12px 6px;
    background: transparent;
    z-index: var(--z-floating, 5);
  }

  .attachment-tools-pill {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border-radius: 999px;
    background: var(--editor-pill-bg);
    border: 1px solid var(--editor-pill-border);
    max-width: 100%;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .attachment-tools-pill::-webkit-scrollbar {
    display: none;
  }

  .att-tool-btn {
    width: 38px;
    height: 38px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--viewer-text);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.14s ease, transform 0.12s ease;
  }
  .att-tool-btn:hover {
    background: var(--viewer-control-hover);
  }
  .att-tool-btn.is-active {
    background: var(--accent-primary);
  }

  .composer-dedicated-footer {
    height: calc(64px + var(--safe-area-bottom, var(--safe-bottom, env(safe-area-inset-bottom, 0px))));
    background: var(--editor-bg);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px calc(14px + var(--safe-right, 0px)) calc(10px + var(--safe-area-bottom, var(--safe-bottom, env(safe-area-inset-bottom, 0px)))) calc(14px + var(--safe-left, 0px));
    z-index: var(--z-header, 4);
    flex-shrink: 0;
    gap: 8px;
    box-sizing: border-box;
  }

  .footer-center-slot {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 0;
  }

  .footer-circle-btn {
    width: 38px;
    height: 38px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
    transition: transform 0.14s ease, opacity 0.15s ease;
  }
  .footer-circle-btn:active {
    transform: scale(0.92);
  }
  .footer-circle-btn.cancel {
    background: transparent;
    border: 2px solid var(--viewer-text);
    color: var(--viewer-text);
  }
  .footer-circle-btn.done {
    background: var(--accent-primary);
    border: none;
    color: var(--accent-contrast);
  }
  .footer-circle-btn:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .footer-control-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1;
    min-width: 0;
  }

  .audience-modal-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 32px;
    padding: 0 12px;
    border-radius: 16px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-hover);
    color: var(--text-primary);
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 500;
    cursor: pointer;
  }

  .audience-options {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .audience-option-btn {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 12px 14px;
    border-radius: 12px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-secondary);
    color: var(--text-primary);
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 500;
    cursor: pointer;
    text-align: left;
  }

  .audience-option-btn.active {
    border-color: var(--accent-primary);
    background: var(--accent-subtle);
  }

  .audience-opt-sub {
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 400;
    color: var(--text-muted);
  }

  .composer-send-btn {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 10px;
    height: 32px;
    background: var(--accent-primary);
    color: var(--accent-contrast);
    border: none;
    border-radius: 16px;
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 600;
    cursor: pointer;
    transition: background 0.18s, transform 0.18s;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .composer-send-btn:hover:not(:disabled) {
    background: var(--accent-primary-hover);
    transform: scale(1.03);
  }
  .composer-send-btn:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .btn-spinner {
    width: 14px;
    height: 14px;
    border: 2px solid var(--viewer-control-border);
    border-top-color: var(--accent-contrast);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  .sub-modal-backdrop {
    position: fixed;
    inset: 0;
    background: var(--bg-overlay);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: var(--z-modal, 7);
    padding: 16px;
    box-sizing: border-box;
  }

  .sub-modal-card {
    background: var(--bg-surface-elevated);
    border-radius: 20px;
    padding: 20px;
    width: 100%;
    max-width: 400px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    border: 1px solid var(--border-subtle);
  }

  .sub-modal-card h3 {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--font-size-toolbar, 18px);
    font-weight: 600;
  }

  .modal-input {
    background: var(--bg-surface-secondary);
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    padding: 12px 14px;
    color: var(--text-primary);
    font-size: var(--font-size-compact-dynamic, 15px);
    outline: none;
    box-sizing: border-box;
  }
  .modal-input:focus {
    border-color: var(--accent-primary);
  }

  .sub-modal-buttons {
    display: flex;
    gap: 10px;
    justify-content: flex-end;
  }
  .sub-modal-cancel {
    padding: 9px 16px;
    background: var(--bg-hover);
    border: none;
    border-radius: 10px;
    color: var(--text-primary);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    cursor: pointer;
  }
  .sub-modal-confirm {
    padding: 9px 18px;
    background: var(--accent-primary);
    border: none;
    border-radius: 10px;
    color: var(--accent-contrast);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    cursor: pointer;
  }

  .color-picker-portal {
    position: fixed;
    inset: 0;
    background: var(--bg-overlay);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: var(--z-picker, 110);
    padding: 16px;
  }
  .color-picker-card {
    background: var(--bg-surface-elevated);
    border-radius: 18px;
    padding: 16px;
    border: 1px solid var(--border-subtle);
  }

  .audience-settings-card {
    max-height: 82dvh;
    overflow-y: auto;
  }

  .audience-section-label {
    margin: 12px 0 6px;
    font-size: var(--font-size-caption-dynamic, 13px);
    font-weight: 600;
    color: var(--text-secondary);
  }

  .ttl-chips-row {
    display: flex;
    gap: 8px;
  }

  .ttl-chip-btn {
    flex: 1;
    padding: 8px 6px;
    border-radius: 10px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-size: var(--font-size-caption-dynamic, 13px);
    font-weight: 600;
    cursor: pointer;
  }

  .ttl-chip-btn.active {
    background: var(--accent-primary);
    color: var(--accent-contrast, var(--viewer-text));
    border-color: var(--accent-primary);
  }

  .blacklist-search-input {
    width: 100%;
    padding: 8px 10px;
    border-radius: 10px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-size: var(--font-size-caption-dynamic, 13px);
    box-sizing: border-box;
    margin-bottom: 6px;
    outline: none;
  }

  .blacklist-contacts-scroll {
    max-height: 150px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 10px;
  }

  .blacklist-contact-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 7px 10px;
    border-radius: 8px;
    border: none;
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-size: var(--font-size-caption-dynamic, 13px);
    cursor: pointer;
    text-align: left;
  }

  .blacklist-contact-row.active {
    background: var(--accent-subtle, var(--bg-tertiary));
    color: var(--accent-primary);
  }

  .blacklist-contact-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .text-story-mode-icon {
    font-size: var(--font-size-subtitle-dynamic, 15px);
    font-weight: 700;
  }

  .text-story-canvas-bg {
    width: 100%;
    height: 100%;
  }

  .text-bg-cycle-pill {
    position: absolute;
    bottom: 14px;
    left: 50%;
    transform: translateX(-50%);
    padding: 6px 14px;
    border-radius: 999px;
    border: 1px solid var(--viewer-control-border);
    background: var(--viewer-pill-bg);
    color: var(--viewer-text);
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
    cursor: pointer;
    z-index: var(--z-floating, 5);
  }
</style>
