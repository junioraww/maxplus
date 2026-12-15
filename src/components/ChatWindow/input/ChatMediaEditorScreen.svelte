<script>
  import { onDestroy, onMount, tick } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { type as getOsType } from "@tauri-apps/plugin-os";
  import { getCurrentAccount } from "$lib/stores/accounts";
  import { sanitizeAndBakeWallpaper } from "$lib/utils/wallpaperImage";
  import { horizontalWheel } from "$lib/utils/horizontalWheel";
  import { getProxiedVideoThumbUrl, extractVideoFrameThumb } from "$lib/utils/images";
  import { resolveMediaFileDeduped } from "$lib/utils/mediaAttachments";
  import { openSheet } from "$lib/services/layerManager";
  import { STORY_FILTERS } from "$lib/utils/storyCompositor";
  import { getAvailableFonts } from "$lib/utils/fontDetector";
  import StoryOverlayItem from "$components/stories/StoryOverlayItem.svelte";
  import StoryDoodleCanvas from "$components/stories/StoryDoodleCanvas.svelte";
  import StoryCropOverlay from "$components/stories/StoryCropOverlay.svelte";
  import StoryDrawer from "$components/stories/StoryDrawer.svelte";
  import StoryStickerSheet from "$components/stories/StoryStickerSheet.svelte";
  import StoryTrimmer from "$components/stories/StoryTrimmer.svelte";
  import ColorPicker from "$components/ChatWindow/input/ColorPicker.svelte";

  let isAndroid = false;
  try {
    isAndroid = getOsType() === "android";
  } catch {}

  export let close = null;
  export let items = [];
  export let initialIndex = 0;
  export let selectedItems = [];
  export let sendAsFiles = false;
  export let getMediaUrl = (p) => p;
  export let onToggleSendAsFiles = null;
  export let onSelectionChange = null;
  export let onItemEdited = null;
  export let onSend = null;

  let localItems = [...items];
  let localSelected = [...selectedItems];
  let localSendAsFiles = sendAsFiles;
  let setAsBackground = false;
  let currentIndex = Math.max(0, Math.min(localItems.length - 1, initialIndex));
  let caption = "";

  let dragStartX = 0;
  let dragDeltaX = 0;
  let isSwiping = false;
  let mutedMap = {};
  let generatedThumbs = {};
  let failedProxyThumbPaths = {};
  let pagerVideoReadyPath = "";
  const pendingThumbPaths = new Set();
  let resolvedPreviewPaths = {};
  const resolvingPreviewPaths = new Set();

  async function ensurePreviewPathResolved(item) {
    const rawPath = item?.path;
    if (!rawPath || !String(rawPath).startsWith("phasset://")) return;
    if (item.originalPath || resolvedPreviewPaths[rawPath] || resolvingPreviewPaths.has(rawPath)) return;
    resolvingPreviewPaths.add(rawPath);
    try {
      const resolved = await resolveMediaFileDeduped({
        id: item.id || null,
        path: rawPath,
        preserveOriginal: false,
      });
      if (resolved?.path) {
        resolvedPreviewPaths = { ...resolvedPreviewPaths, [rawPath]: resolved.path };
      }
    } catch {} finally {
      resolvingPreviewPaths.delete(rawPath);
    }
  }

  function getEditorPreviewSrc(item, previewMap = resolvedPreviewPaths) {
    if (!item) return "";
    const direct = item.originalPath || previewMap?.[item.path];
    if (direct) return getMediaUrl(direct);
    if (String(item.path || "").startsWith("phasset://")) return "";
    return getMediaUrl(item.path);
  }

  $: if (currentItem?.path && String(currentItem.path).startsWith("phasset://")) {
    ensurePreviewPathResolved(currentItem);
  }

  function getStripThumbSrc(sel) {
    if (!sel) return "";
    if (sel.thumb_path && sel.thumb_path !== sel.path) {
      return getMediaUrl(sel.thumb_path);
    }
    if (sel.is_video) {
      if (generatedThumbs[sel.path]) return generatedThumbs[sel.path];
      if (!failedProxyThumbPaths[sel.path]) {
        return getProxiedVideoThumbUrl(sel.path) || "";
      }
      return "";
    }
    return getMediaUrl(sel.path);
  }

  function captureVideoElementThumb(item, videoEl) {
    if (!item?.is_video || !item?.path || !videoEl || !videoEl.videoWidth || !videoEl.videoHeight) return;
    if (generatedThumbs[item.path]) return;
    try {
      const maxSide = 320;
      const scale = Math.min(1, maxSide / Math.max(videoEl.videoWidth, videoEl.videoHeight));
      const cw = Math.max(1, Math.round(videoEl.videoWidth * scale));
      const ch = Math.max(1, Math.round(videoEl.videoHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(videoEl, 0, 0, cw, ch);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
      if (dataUrl && dataUrl.length > 500) {
        generatedThumbs = { ...generatedThumbs, [item.path]: dataUrl };
      }
    } catch {}
  }

  async function ensureVideoThumb(item) {
    if (!item?.is_video || !item?.path) return;
    if (generatedThumbs[item.path] || pendingThumbPaths.has(item.path)) return;
    pendingThumbPaths.add(item.path);
    try {
      const dataUrl = await extractVideoFrameThumb(getMediaUrl(item.path));
      if (dataUrl) {
        generatedThumbs = { ...generatedThumbs, [item.path]: dataUrl };
      }
    } finally {
      pendingThumbPaths.delete(item.path);
    }
  }

  $: currentItem = localItems[currentIndex] || null;
  $: currentSelNum = currentItem ? getSelectionIndex(currentItem, localSelected) : 0;

  $: if (currentItem?.is_video && (!currentItem.thumb_path || currentItem.thumb_path === currentItem.path)) {
    ensureVideoThumb(currentItem);
  }

  $: if (localSelected?.length) {
    for (const sel of localSelected) {
      if (sel?.is_video && !sel.thumb_path && !generatedThumbs[sel.path]) {
        ensureVideoThumb(sel);
      }
    }
  }

  function getSelectionIndex(item, selList = localSelected) {
    const idx = selList.findIndex((s) => s.path === item.path);
    return idx >= 0 ? idx + 1 : 0;
  }

  function syncSelection(next) {
    localSelected = next;
    if (typeof onSelectionChange === "function") {
      onSelectionChange(next);
    }
  }

  function toggleCurrentSelection() {
    if (!currentItem) return;
    if (currentSelNum > 0) {
      syncSelection(localSelected.filter((s) => s.path !== currentItem.path));
    } else {
      syncSelection([...localSelected, currentItem]);
    }
  }

  function clearSelection() {
    syncSelection([]);
    if (typeof close === "function") close();
  }

  function handleToggleFileMode() {
    localSendAsFiles = !localSendAsFiles;
    if (typeof onToggleSendAsFiles === "function") {
      onToggleSendAsFiles(localSendAsFiles);
    }
  }

  let pagerVideoEl = null;
  let pagerAudioEl = null;
  let isVideoPlaying = false;
  let pagerStageW = 0;
  let pagerStageH = 0;
  let mediaDimMap = {};
  let pagerAudioUrl = "";
  let pagerAudioBlobRef = null;

  function observePagerStage(node) {
    const update = () => {
      pagerStageW = node.clientWidth || 0;
      pagerStageH = node.clientHeight || 0;
    };
    update();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(update);
      ro.observe(node);
      return {
        destroy() {
          ro.disconnect();
        },
      };
    }
    return {};
  }

  function recordMediaDim(path, w, h, duration = 0) {
    if (!path || !w || !h) return;
    const prev = mediaDimMap[path];
    const nextDur = Number.isFinite(duration) && duration > 0 ? duration : (prev?.duration || 0);
    if (prev && prev.w === w && prev.h === h && prev.duration === nextDur) return;
    mediaDimMap = { ...mediaDimMap, [path]: { w, h, ...(nextDur > 0 ? { duration: nextDur } : {}) } };
  }

  function computePagerFrameSize(item, stageW, stageH, dimsMap, ignoreCrop = false) {
    if (!item || stageW <= 0 || stageH <= 0) return null;
    const meta = item.editMeta;
    const dims = dimsMap[item.path] || (item.originalPath ? dimsMap[item.originalPath] : null);
    const natW = dims?.w || meta?.videoWidth || item.width || 0;
    const natH = dims?.h || meta?.videoHeight || item.height || 0;
    if (natW <= 0 || natH <= 0) return null;
    const cr = ignoreCrop ? null : meta?.cropRect;
    const hasCrop = Boolean(cr && (cr.w < 0.999 || cr.h < 0.999 || cr.x > 0.001 || cr.y > 0.001));
    const aspect = hasCrop
      ? (cr.w * natW) / Math.max(0.01, cr.h * natH)
      : natW / natH;
    let w = stageW;
    let h = w / aspect;
    if (h > stageH) {
      h = stageH;
      w = h * aspect;
    }
    return { w: Math.max(1, Math.floor(w)), h: Math.max(1, Math.floor(h)) };
  }

  function buildCroppedMediaTransform(cr) {
    if (!cr || !(cr.w < 0.999 || cr.h < 0.999 || cr.x > 0.001 || cr.y > 0.001)) return "";
    const sw = 1 / Math.max(0.05, cr.w);
    const sh = 1 / Math.max(0.05, cr.h);
    const cxOffset = (0.5 - (cr.x + cr.w / 2)) * 100 * sw;
    const cyOffset = (0.5 - (cr.y + cr.h / 2)) * 100 * sh;
    return `transform: translate(${cxOffset}%, ${cyOffset}%) scale(${sw}, ${sh}); transform-origin: center center;`;
  }

  $: pagerFrameSize = computePagerFrameSize(currentItem, pagerStageW, pagerStageH, mediaDimMap, activeDrawer === "crop");
  $: {
    const nextBlob = currentItem?.editMeta?.audioBlob || null;
    if (nextBlob !== pagerAudioBlobRef) {
      if (pagerAudioUrl) {
        URL.revokeObjectURL(pagerAudioUrl);
        pagerAudioUrl = "";
      }
      pagerAudioBlobRef = nextBlob;
      if (nextBlob instanceof Blob) {
        pagerAudioUrl = URL.createObjectURL(nextBlob);
      }
    }
  }

  onDestroy(() => {
    if (pagerAudioUrl) {
      URL.revokeObjectURL(pagerAudioUrl);
      pagerAudioUrl = "";
    }
  });

  function syncPagerAudioPlayback(playing) {
    if (!pagerAudioEl || !pagerAudioUrl) return;
    if (playing) {
      pagerAudioEl.play().catch(() => {});
    } else {
      pagerAudioEl.pause();
    }
  }

  function toggleVideoPlayback() {
    if (!pagerVideoEl) return;
    if (pagerVideoEl.paused) {
      pagerVideoEl.play().catch(() => {});
      syncPagerAudioPlayback(true);
    } else {
      pagerVideoEl.pause();
      syncPagerAudioPlayback(false);
    }
  }

  function resetActiveToolState() {
    if (activeDrawer === "drawing") commitDoodleFromCanvas();
    if (activeDrawer === "text") finishTextEditing();
    activeDrawer = "none";
    selectedLayerId = null;
    editingLayerId = null;
    isColorPickerOpen = false;
  }

  let activeDrawer = "none";
  let doodleCanvas = null;
  let doodleColor = "#ff4444";
  let doodleSize = 6;
  let doodleTool = "line";
  let canUndoDoodle = false;

  let cropOverlayRef = null;
  let currentCropDraft = { x: 0, y: 0, w: 1, h: 1 };
  let cropAspectMode = "free";
  let cropAspectRatio = null;
  let isCropModified = false;

  const TEXT_BG_OPTIONS = [
    { id: "transparent", label: "Без фона", value: "transparent" },
    { id: "dark", label: "Темный", value: "rgba(0, 0, 0, 0.75)" },
    { id: "light", label: "Светлый", value: "rgba(255, 255, 255, 0.9)" },
  ];

  const PRESET_COLORS = [
    "#ffffff",
    "#000000",
    "#ef4444",
    "#f59e0b",
    "#10b981",
    "#3b82f6",
    "#8b5cf6",
    "#ec4899",
  ];

  let selectedLayerId = null;
  let editingLayerId = null;
  let nextLayerId = 1;
  let selectedTextColor = "#ffffff";
  let selectedTextBg = "rgba(0,0,0,0.7)";
  let availableFonts = [];
  let selectedFontFamily = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  let fontDropdownOpen = false;

  onMount(async () => {
    try {
      availableFonts = await getAvailableFonts();
      if (availableFonts.length > 0) {
        selectedFontFamily = availableFonts[0].family;
      }
    } catch {}
  });

  let isColorPickerOpen = false;
  let colorPickerTarget = "doodle";

  function patchCurrentEditMeta(patch) {
    if (!currentItem) return;
    const item = currentItem;
    const prevMeta = item.editMeta || {};
    const nextMeta = { ...prevMeta, ...patch };
    const dims = mediaDimMap[item.path] || (item.originalPath ? mediaDimMap[item.originalPath] : null);
    if (dims?.w > 0 && dims?.h > 0 && !nextMeta.videoWidth) {
      nextMeta.videoWidth = dims.w;
      nextMeta.videoHeight = dims.h;
    }
    if (dims?.duration > 0 && !nextMeta.videoDuration) {
      nextMeta.videoDuration = dims.duration;
    }
    if (pagerFrameSize?.w > 0) {
      nextMeta.previewWidth = pagerFrameSize.w;
    }
    const editedItem = { ...item, editMeta: nextMeta };
    localItems = localItems.map((m) => (m.path === item.path ? editedItem : m));
    if (typeof onItemEdited === "function") {
      onItemEdited(item.path, editedItem);
    }
    const wasSelected = localSelected.some((s) => s.path === item.path);
    if (wasSelected) {
      syncSelection(localSelected.map((s) => (s.path === item.path ? editedItem : s)));
    } else {
      syncSelection([...localSelected, editedItem]);
    }
  }

  function commitDoodleFromCanvas() {
    if (!doodleCanvas) return;
    const strokes = doodleCanvas.getStrokes?.() || [];
    const hasDoodle = strokes.length > 0 || Boolean(doodleCanvas.hasContent?.());
    const doodleDataUrl = hasDoodle && doodleCanvas.getCanvas?.()
      ? doodleCanvas.getCanvas().toDataURL("image/png")
      : null;
    patchCurrentEditMeta({
      doodleStrokes: hasDoodle ? strokes : null,
      doodleDataUrl,
    });
  }

  function finishTextEditing() {
    editingLayerId = null;
    if (activeDrawer === "text") activeDrawer = "none";
  }

  function addOverlayLayer(layerBase) {
    const existing = currentItem?.editMeta?.layers || [];
    const maxId = existing.reduce((acc, l) => Math.max(acc, Number(l.id) || 0), 0);
    nextLayerId = Math.max(nextLayerId, maxId + 1);
    const layer = {
      id: nextLayerId++,
      x: 0.5,
      y: 0.5,
      scale: 1,
      rotation: 0,
      ...layerBase,
    };
    patchCurrentEditMeta({ layers: [...existing, layer] });
    selectedLayerId = layer.id;
    return layer;
  }

  function handleStickerSelect(detail) {
    const sticker = detail?.sticker || detail;
    if (!sticker) return;
    addOverlayLayer({
      type: "sticker",
      sticker,
    });
  }

  function handleEmojiSelect(detail) {
    const emoji = detail?.emoji || detail;
    if (!emoji || typeof emoji !== "string") return;
    addOverlayLayer({
      type: "emoji",
      emoji,
    });
  }

  function handleLayerChange(e) {
    const updated = e.detail;
    const existing = currentItem?.editMeta?.layers || [];
    patchCurrentEditMeta({
      layers: existing.map((l) => (l.id === updated.id ? { ...l, ...updated } : l)),
    });
  }

  function handleLayerDelete(e) {
    const id = e.detail;
    const existing = currentItem?.editMeta?.layers || [];
    patchCurrentEditMeta({
      layers: existing.filter((l) => l.id !== id),
    });
    if (selectedLayerId === id) selectedLayerId = null;
    if (editingLayerId === id) editingLayerId = null;
  }

  function selectCropAspect(detail) {
    const modeId = detail?.id || detail;
    cropAspectMode = modeId;
    if (modeId === "free" || detail?.ratio === null) {
      cropAspectRatio = null;
    } else if (modeId === "orig" || detail?.ratio === "original") {
      const dims = mediaDimMap[currentItem?.path] || {};
      cropAspectRatio = dims.w && dims.h ? dims.w / dims.h : null;
    } else if (typeof detail?.ratio === "number" && detail.ratio > 0) {
      cropAspectRatio = detail.ratio;
    } else if (modeId === "1:1") cropAspectRatio = 1;
    else if (modeId === "4:5") cropAspectRatio = 4 / 5;
    else if (modeId === "16:9") cropAspectRatio = 16 / 9;
    else if (modeId === "9:16") cropAspectRatio = 9 / 16;
  }

  function openColorPicker(target) {
    colorPickerTarget = target || "doodle";
    isColorPickerOpen = true;
  }

  function handleColorPick(color) {
    if (colorPickerTarget === "doodle") {
      doodleColor = color;
    } else if (colorPickerTarget === "textColor") {
      selectedTextColor = color;
      if (selectedLayerId) {
        const existing = currentItem?.editMeta?.layers || [];
        patchCurrentEditMeta({
          layers: existing.map((l) => (l.id === selectedLayerId && l.type === "text" ? { ...l, color } : l)),
        });
      }
    } else if (colorPickerTarget === "textBg") {
      selectedTextBg = color;
      if (selectedLayerId) {
        const existing = currentItem?.editMeta?.layers || [];
        patchCurrentEditMeta({
          layers: existing.map((l) => (l.id === selectedLayerId && l.type === "text" ? { ...l, bg: color } : l)),
        });
      }
    }
    isColorPickerOpen = false;
  }

  async function toggleDrawer(name) {
    if (activeDrawer === "drawing" && name !== "drawing") {
      commitDoodleFromCanvas();
    }
    if (name === "stickers") {
      if (activeDrawer === "text") finishTextEditing();
      activeDrawer = "none";
      openSheet(StoryStickerSheet, {
        initialTab: "emoji",
        onSelectSticker: handleStickerSelect,
        onSelectEmoji: handleEmojiSelect,
      });
      return;
    }
    if (activeDrawer === name) {
      if (name === "drawing") commitDoodleFromCanvas();
      if (name === "text") finishTextEditing();
      activeDrawer = "none";
      return;
    }
    if (activeDrawer === "text") finishTextEditing();
    activeDrawer = name;
    if (name === "crop") {
      const cr = currentItem?.editMeta?.cropRect || { x: 0, y: 0, w: 1, h: 1 };
      currentCropDraft = { ...cr };
      isCropModified = cr.w < 0.999 || cr.h < 0.999 || cr.x > 0.001 || cr.y > 0.001;
    } else if (name === "text") {
      const existing = currentItem?.editMeta?.layers || [];
      let activeText = existing.find((l) => l.id === selectedLayerId && l.type === "text");
      if (!activeText) {
        activeText = addOverlayLayer({
          type: "text",
          y: 0.45,
          boxWidth: 260,
          text: "Текст",
          color: selectedTextColor,
          bg: selectedTextBg,
          fontFamily: selectedFontFamily,
        });
      }
      editingLayerId = activeText.id;
      await tick();
    }
  }

  function handleMusicSelected(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    patchCurrentEditMeta({
      audioBlob: file,
      audioName: file.name || "audio",
    });
  }

  let isSendingBg = false;

  async function handleSendClick() {
    if (isSendingBg) return;
    resetActiveToolState();
    let toSend = (localSelected.length > 0 ? localSelected : currentItem ? [currentItem] : []).map((it) => {
      let nextIt = it;
      if (it?.is_video && !it.thumb_path && generatedThumbs[it.path]) {
        nextIt = { ...nextIt, thumb_path: generatedThumbs[it.path] };
      }
      if (it?.is_video && Object.prototype.hasOwnProperty.call(mutedMap, it.path)) {
        const nextMuted = Boolean(mutedMap[it.path]);
        if (nextMuted || nextIt.editMeta) {
          nextIt = { ...nextIt, editMeta: { ...(nextIt.editMeta || {}), muted: nextMuted } };
        }
      }
      return nextIt;
    });
    if (toSend.length === 0) return;
    const isSinglePhoto = toSend.length === 1 && !toSend[0]?.is_video && !localSendAsFiles;

    if (setAsBackground && isSinglePhoto) {
      isSendingBg = true;
      try {
        const srcUrl = getMediaUrl(toSend[0].path);
        const { origBase64 } = await sanitizeAndBakeWallpaper(srcUrl, { blurPx: 0 });
        const acc = getCurrentAccount();
        const cleanPath = await invoke("chat_wallpaper_save_image", {
          account: Number(acc?.id || 0),
          chatKey: "send_tmp",
          kind: "orig",
          base64Data: origBase64,
        });
        toSend = [{ ...toSend[0], path: cleanPath, thumb_path: cleanPath, mime_type: "image/jpeg" }];
      } catch (e) {
        console.warn("EXIF strip fallback for background photo:", e);
      } finally {
        isSendingBg = false;
      }
    }

    const finalCaption = caption.trim();
    if (typeof close === "function") close();
    if (typeof onSend === "function") {
      onSend({
        items: toSend,
        caption: finalCaption,
        sendAsFiles: localSendAsFiles,
        sendImmediately: true,
        setAsBackground: setAsBackground && isSinglePhoto,
        bgMeta: setAsBackground && isSinglePhoto ? { dim: 0.2, blur: 0, parallax: false, offsetX: 0 } : null,
      });
    }
  }

  function goToIndex(idx) {
    if (idx < 0 || idx >= localItems.length) return;
    resetActiveToolState();
    currentIndex = idx;
    dragDeltaX = 0;
  }

  let activeSwipePointerId = null;
  let swipeStartTime = 0;
  let hasSwipeCaptured = false;
  let suppressSlideTransition = false;
  let swipeCommitTimer = null;
  let videoCurrentTime = 0;

  $: prevSlideItem = currentIndex > 0 ? localItems[currentIndex - 1] : null;
  $: nextSlideItem = currentIndex < localItems.length - 1 ? localItems[currentIndex + 1] : null;
  $: currentVideoDuration = Number(
    mediaDimMap[currentItem?.path]?.duration || currentItem?.editMeta?.videoDuration || currentItem?.duration || 0
  );

  function onPagerPointerDown(e) {
    e.stopPropagation();
    if (activeDrawer !== "none" || e.target?.closest?.(".overlay-item-wrapper, .doodle-canvas, .crop-overlay-root, button, input, label")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    clearTimeout(swipeCommitTimer);
    suppressSlideTransition = false;
    activeSwipePointerId = e.pointerId;
    isSwiping = true;
    hasSwipeCaptured = false;
    dragStartX = e.clientX;
    swipeStartTime = Date.now();
    dragDeltaX = 0;
  }

  function onPagerPointerMove(e) {
    if (!isSwiping || (activeSwipePointerId !== null && e.pointerId !== activeSwipePointerId)) return;
    e.stopPropagation();
    const rawDx = e.clientX - dragStartX;
    if (!hasSwipeCaptured) {
      if (Math.abs(rawDx) <= 6) return;
      hasSwipeCaptured = true;
      try {
        e.currentTarget?.setPointerCapture?.(e.pointerId);
      } catch {}
    }
    dragDeltaX = rawDx;
    if ((currentIndex === 0 && dragDeltaX > 0) || (currentIndex >= localItems.length - 1 && dragDeltaX < 0)) {
      dragDeltaX *= 0.28;
    }
  }

  function onPagerPointerUp(e) {
    if (!isSwiping) return;
    if (activeSwipePointerId !== null && e?.pointerId !== undefined && e.pointerId !== activeSwipePointerId) return;
    e?.stopPropagation?.();
    if (hasSwipeCaptured) {
      try {
        if (e?.currentTarget?.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {}
    }
    activeSwipePointerId = null;
    isSwiping = false;
    hasSwipeCaptured = false;
    const dt = Math.max(1, Date.now() - swipeStartTime);
    const velocity = Math.abs(dragDeltaX) / dt;
    const shouldSwitch = Math.abs(dragDeltaX) > 40 || (velocity > 0.3 && Math.abs(dragDeltaX) > 16);
    const stepW = Math.max(280, pagerStageW || 360);
    if (shouldSwitch && dragDeltaX < 0 && currentIndex < localItems.length - 1) {
      dragDeltaX = -stepW;
      clearTimeout(swipeCommitTimer);
      swipeCommitTimer = setTimeout(() => {
        suppressSlideTransition = true;
        resetActiveToolState();
        currentIndex += 1;
        dragDeltaX = 0;
        requestAnimationFrame(() => {
          suppressSlideTransition = false;
        });
      }, 180);
    } else if (shouldSwitch && dragDeltaX > 0 && currentIndex > 0) {
      dragDeltaX = stepW;
      clearTimeout(swipeCommitTimer);
      swipeCommitTimer = setTimeout(() => {
        suppressSlideTransition = true;
        resetActiveToolState();
        currentIndex -= 1;
        dragDeltaX = 0;
        requestAnimationFrame(() => {
          suppressSlideTransition = false;
        });
      }, 180);
    } else {
      dragDeltaX = 0;
    }
  }

  function handleKeydown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (isColorPickerOpen) {
        isColorPickerOpen = false;
        return;
      }
      if (activeDrawer !== "none") {
        resetActiveToolState();
        return;
      }
      if (typeof close === "function") close();
      return;
    }
    if (activeDrawer !== "none") return;
    if (e.key === "ArrowLeft") goToIndex(currentIndex - 1);
    else if (e.key === "ArrowRight") goToIndex(currentIndex + 1);
  }
</script>

<svelte:window on:keydown={handleKeydown} />

<div class="media-edit-screen" data-no-drag="true">
  <!-- Top bar (matches MediaEditScreen.java OneMeToolbar) -->
  <div class="editor-topbar">
    <button
      type="button"
      class="topbar-btn"
      on:click={() => typeof close === "function" && close()}
      aria-label="Назад"
    >
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M15 18l-6-6 6-6" />
      </svg>
    </button>

    <span class="topbar-counter">
      {#if localItems.length > 0}
        {currentIndex + 1} / {localItems.length}
      {/if}
    </span>

    <button
      type="button"
      class="topbar-btn"
      class:is-file-mode={localSendAsFiles}
      on:click={handleToggleFileMode}
      title={localSendAsFiles ? "Отправится коллажем" : "Отправится отдельными файлами"}
      aria-label={localSendAsFiles ? "Отправится коллажем" : "Отправится отдельными файлами"}
    >
      <span
        class="mask-icon"
        style="-webkit-mask-image: url('/icons/{localSendAsFiles ? 'file' : 'gallery'}.svg'); mask-image: url('/icons/{localSendAsFiles ? 'file' : 'gallery'}.svg'); width: 20px; height: 20px;"
      ></span>
    </button>
  </div>

  <!-- Horizontal Swipeable Pager (matches r6m ViewPager2) -->
  <div
    class="editor-pager"
    data-no-drag="true"
    on:pointerdown={onPagerPointerDown}
    on:pointermove={onPagerPointerMove}
    on:pointerup={onPagerPointerUp}
    on:pointercancel={onPagerPointerUp}
  >
    {#if currentIndex > 0}
      <button
        type="button"
        class="pager-nav prev"
        on:click|stopPropagation={() => goToIndex(currentIndex - 1)}
        aria-label="Предыдущее медиа"
      >
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </button>
    {/if}

    <div
      class="pager-track"
      use:observePagerStage
      style="transform: translate3d({dragDeltaX}px, 0, 0); transition: {isSwiping || suppressSlideTransition ? 'none' : 'transform 180ms ease-out'};"
    >
      {#if prevSlideItem}
        <div class="pager-ghost-slide prev" aria-hidden="true">
          <img
            src={prevSlideItem.is_video
              ? getStripThumbSrc(prevSlideItem)
              : (getEditorPreviewSrc(prevSlideItem, resolvedPreviewPaths) || (prevSlideItem.thumb_path ? getMediaUrl(prevSlideItem.thumb_path) : ""))}
            alt=""
            class="pager-ghost-img"
            draggable="false"
          />
        </div>
      {/if}
      {#if nextSlideItem}
        <div class="pager-ghost-slide next" aria-hidden="true">
          <img
            src={nextSlideItem.is_video
              ? getStripThumbSrc(nextSlideItem)
              : (getEditorPreviewSrc(nextSlideItem, resolvedPreviewPaths) || (nextSlideItem.thumb_path ? getMediaUrl(nextSlideItem.thumb_path) : ""))}
            alt=""
            class="pager-ghost-img"
            draggable="false"
          />
        </div>
      {/if}
      {#if currentItem}
        {#key currentItem.path}
          {@const frameStyle = pagerFrameSize ? `width: ${pagerFrameSize.w}px; height: ${pagerFrameSize.h}px;` : "width: 100%; height: 100%;"}
          {@const cropTransform = activeDrawer === "crop" ? "" : buildCroppedMediaTransform(currentItem.editMeta?.cropRect)}
          <div
            class="pager-video-wrap"
            class:is-cropping={activeDrawer === "crop"}
            style={frameStyle}
            on:click|stopPropagation={() => {
              if (activeDrawer !== "none") return;
              if (currentItem.is_video) toggleVideoPlayback();
            }}
            role="presentation"
          >
            {#if currentItem.is_video}
              {@const posterThumb = getStripThumbSrc(currentItem)}
              {#if posterThumb}
                <img
                  src={posterThumb}
                  alt=""
                  class="pager-media pager-media-fill pager-video-poster"
                  class:is-cropped={Boolean(cropTransform)}
                  draggable="false"
                  on:load={(e) => recordMediaDim(currentItem.path, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
                  style="filter: {currentItem.editMeta?.filterCss || 'none'}; {cropTransform}"
                />
              {/if}
              <!-- svelte-ignore a11y-media-has-caption -->
              <video
                bind:this={pagerVideoEl}
                src={getEditorPreviewSrc(currentItem, resolvedPreviewPaths)}
                crossorigin="anonymous"
                class="pager-media pager-media-fill"
                class:is-cropped={Boolean(cropTransform)}
                preload="auto"
                playsinline
                loop
                muted={Boolean(mutedMap[currentItem.path] ?? currentItem.editMeta?.muted)}
                style="visibility: {pagerVideoReadyPath === currentItem.path && pagerFrameSize ? 'visible' : 'hidden'}; z-index: 2; filter: {currentItem.editMeta?.filterCss || 'none'}; {cropTransform}"
                on:play={() => {
                  isVideoPlaying = true;
                  syncPagerAudioPlayback(true);
                }}
                on:pause={() => {
                  isVideoPlaying = false;
                  syncPagerAudioPlayback(false);
                }}
                on:timeupdate={(e) => {
                  videoCurrentTime = e.currentTarget.currentTime || 0;
                  const trimS = currentItem.editMeta?.trimStart || 0;
                  const trimE = currentItem.editMeta?.trimEnd || 0;
                  if (trimE > trimS && e.currentTarget.currentTime >= trimE) {
                    e.currentTarget.currentTime = trimS;
                    if (pagerAudioEl && pagerAudioUrl) pagerAudioEl.currentTime = 0;
                  }
                }}
                on:canplay={(e) => {
                  if (currentItem?.path) pagerVideoReadyPath = currentItem.path;
                }}
                on:loadeddata={(e) => {
                  const v = e.currentTarget;
                  const targetPath = currentItem.path;
                  recordMediaDim(targetPath, v.videoWidth, v.videoHeight, v.duration);
                  captureVideoElementThumb(currentItem, v);
                  requestAnimationFrame(() => {
                    if (currentItem?.path === targetPath && v.videoWidth > 0) {
                      pagerVideoReadyPath = targetPath;
                    }
                  });
                }}
                on:loadedmetadata={(e) => {
                  isVideoPlaying = false;
                  videoCurrentTime = 0;
                  const v = e.currentTarget;
                  if (currentItem?.path && v.videoWidth > 0) {
                    pagerVideoReadyPath = currentItem.path;
                  }
                  recordMediaDim(currentItem.path, v.videoWidth, v.videoHeight, v.duration);
                  const trimS = currentItem.editMeta?.trimStart || 0;
                  if (trimS > 0 && Number.isFinite(v.duration) && trimS < v.duration) {
                    try { v.currentTime = trimS; } catch {}
                  } else if (v && v.currentTime === 0 && Number.isFinite(v.duration) && v.duration > 0.05) {
                    try { v.currentTime = 0.001; } catch {}
                  }
                }}
              ></video>
              {#if pagerAudioUrl}
                <audio bind:this={pagerAudioEl} src={pagerAudioUrl} loop></audio>
              {/if}
            {:else}
              {@const previewSrc = getEditorPreviewSrc(currentItem, resolvedPreviewPaths)}
              {#if previewSrc}
                <img
                  src={previewSrc}
                  alt={currentItem.name}
                  class="pager-media pager-media-fill"
                  class:is-cropped={Boolean(cropTransform)}
                  on:load={(e) => recordMediaDim(currentItem.path, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
                  style="z-index: 2; filter: {currentItem.editMeta?.filterCss || 'none'}; {cropTransform}"
                  draggable="false"
                />
              {/if}
            {/if}

            <StoryDoodleCanvas
              bind:this={doodleCanvas}
              isEnabled={activeDrawer === "drawing"}
              tool={doodleTool}
              brushColor={doodleColor}
              brushSize={doodleSize}
              width={pagerFrameSize?.w || 360}
              height={pagerFrameSize?.h || 360}
              initialStrokes={currentItem.editMeta?.doodleStrokes || []}
              on:historyChange={(e) => {
                canUndoDoodle = e.detail.canUndo;
              }}
            />

            {#if currentItem.editMeta?.layers?.length && pagerFrameSize}
              <div class="pager-layers-preview" class:interactive={activeDrawer === "none" || activeDrawer === "text"}>
                {#each currentItem.editMeta.layers as layer (layer.id)}
                  <StoryOverlayItem
                    item={layer}
                    isSelected={selectedLayerId === layer.id}
                    isEditing={activeDrawer === "text" && editingLayerId === layer.id}
                    containerWidth={pagerFrameSize.w}
                    containerHeight={pagerFrameSize.h}
                    zoom={1}
                    on:select={(e) => {
                      selectedLayerId = e.detail;
                      editingLayerId = null;
                    }}
                    on:change={handleLayerChange}
                    on:commit={handleLayerChange}
                    on:edit={(e) => {
                      selectedLayerId = e.detail.id;
                      editingLayerId = e.detail.id;
                      activeDrawer = "text";
                    }}
                    on:stopEdit={(e) => {
                      editingLayerId = null;
                      selectedLayerId = e.detail?.id || layer.id;
                    }}
                    on:delete={handleLayerDelete}
                  />
                {/each}
              </div>
            {/if}

            {#if activeDrawer === "crop" && pagerFrameSize}
              <StoryCropOverlay
                bind:this={cropOverlayRef}
                crop={currentCropDraft}
                containerWidth={pagerFrameSize.w}
                containerHeight={pagerFrameSize.h}
                imageBounds={{ x: 0, y: 0, w: pagerFrameSize.w, h: pagerFrameSize.h }}
                aspectRatio={cropAspectRatio}
                on:change={(e) => {
                  currentCropDraft = e.detail.crop;
                  isCropModified = e.detail.isModified;
                }}
              />
            {/if}

            {#if currentItem.is_video && !isVideoPlaying && activeDrawer === "none"}
              <button
                type="button"
                class="pager-play-badge"
                on:click|stopPropagation={toggleVideoPlayback}
                aria-label="Воспроизвести видео"
              >
                <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" class="pager-play-svg">
                  <path d="M8 5v14l11-7z" />
                </svg>
              </button>
            {/if}
          </div>
        {/key}
      {/if}
    </div>

    {#if currentIndex < localItems.length - 1}
      <button
        type="button"
        class="pager-nav next"
        on:click|stopPropagation={() => goToIndex(currentIndex + 1)}
        aria-label="Следующее медиа"
      >
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 18l6-6-6-6" />
        </svg>
      </button>
    {/if}
  </div>

  {#if currentItem?.is_video && currentVideoDuration > 0}
    <div class="editor-trimmer-bar" data-no-drag="true">
      <StoryTrimmer
        videoDuration={currentVideoDuration}
        currentTime={videoCurrentTime}
        trimStart={currentItem.editMeta?.trimStart || 0}
        trimEnd={currentItem.editMeta?.trimEnd || currentVideoDuration}
        on:change={(e) => {
          patchCurrentEditMeta({
            trimStart: e.detail.trimStart,
            trimEnd: e.detail.trimEnd,
          });
        }}
        on:seek={(e) => {
          if (pagerVideoEl) {
            try {
              pagerVideoEl.currentTime = e.detail.time;
              videoCurrentTime = e.detail.time;
            } catch {}
          }
        }}
      />
    </div>
  {/if}

  {#if activeDrawer !== "none"}
    <div class="editor-drawer-dock">
      <StoryDrawer
        {activeDrawer}
        hasTrimmer={Boolean(currentItem?.is_video)}
        disableTransitions={true}
        filters={STORY_FILTERS}
        selectedFilter={currentItem?.editMeta?.filterId || "none"}
        filterThumbnailUrl={getStripThumbSrc(currentItem)}
        mediaUrl={currentItem ? getMediaUrl(currentItem.originalPath || currentItem.path) : ""}
        isVideoStory={Boolean(currentItem?.is_video)}
        textBgOptions={TEXT_BG_OPTIONS}
        selectedTextBg={selectedTextBg}
        presetColors={PRESET_COLORS}
        selectedTextColor={selectedTextColor}
        availableFonts={availableFonts}
        selectedFontFamily={selectedFontFamily}
        bind:fontDropdownOpen
        {doodleColor}
        bind:doodleSize
        bind:doodleTool
        {canUndoDoodle}
        {doodleCanvas}
        cropModified={isCropModified}
        {cropAspectMode}
        on:selectFilter={(e) => {
          const f = STORY_FILTERS.find((x) => x.id === e.detail);
          patchCurrentEditMeta({
            filterId: e.detail,
            filterCss: f ? f.css : "none",
          });
        }}
        on:selectCropAspect={(e) => selectCropAspect(e.detail)}
        on:setTextBg={(e) => {
          selectedTextBg = e.detail;
          if (selectedLayerId) {
            const existing = currentItem?.editMeta?.layers || [];
            patchCurrentEditMeta({
              layers: existing.map((l) => (l.id === selectedLayerId && l.type === "text" ? { ...l, bg: e.detail } : l)),
            });
          }
        }}
        on:setTextColor={(e) => {
          selectedTextColor = e.detail;
          if (selectedLayerId) {
            const existing = currentItem?.editMeta?.layers || [];
            patchCurrentEditMeta({
              layers: existing.map((l) => (l.id === selectedLayerId && l.type === "text" ? { ...l, color: e.detail } : l)),
            });
          }
        }}
        on:setTextFont={(e) => {
          selectedFontFamily = e.detail;
          if (selectedLayerId) {
            const existing = currentItem?.editMeta?.layers || [];
            patchCurrentEditMeta({
              layers: existing.map((l) => (l.id === selectedLayerId && l.type === "text" ? { ...l, fontFamily: e.detail } : l)),
            });
          }
        }}
        on:openColorPicker={(e) => openColorPicker(e.detail)}
        on:finishText={finishTextEditing}
        on:close={() => {
          if (activeDrawer === "drawing") commitDoodleFromCanvas();
          activeDrawer = "none";
        }}
        on:cropApply={() => {
          const prevCr = currentItem?.editMeta?.cropRect || { x: 0, y: 0, w: 1, h: 1 };
          const nextCr = { ...currentCropDraft };
          const relX = (nextCr.x - prevCr.x) / Math.max(0.01, prevCr.w);
          const relY = (nextCr.y - prevCr.y) / Math.max(0.01, prevCr.h);
          const relW = nextCr.w / Math.max(0.01, prevCr.w);
          const relH = nextCr.h / Math.max(0.01, prevCr.h);
          const patch = { cropRect: nextCr };
          const prevLayers = currentItem?.editMeta?.layers;
          if (Array.isArray(prevLayers) && prevLayers.length > 0) {
            patch.layers = prevLayers.map((l) => ({
              ...l,
              x: (l.x - relX) / Math.max(0.01, relW),
              y: (l.y - relY) / Math.max(0.01, relH),
              scale: (l.scale || 1) / Math.max(0.01, relW),
            }));
          }
          const prevStrokes = currentItem?.editMeta?.doodleStrokes;
          if (Array.isArray(prevStrokes) && prevStrokes.length > 0) {
            patch.doodleStrokes = prevStrokes.map((s) => ({
              ...s,
              sizeNorm: (s.sizeNorm || 0.015) / Math.max(0.01, relW),
              points: (s.points || []).map((pt) => ({
                nx: (pt.nx - relX) / Math.max(0.01, relW),
                ny: (pt.ny - relY) / Math.max(0.01, relH),
              })),
            }));
            patch.doodleDataUrl = null;
          }
          patchCurrentEditMeta(patch);
          activeDrawer = "none";
          if (patch.doodleStrokes) {
            requestAnimationFrame(() => commitDoodleFromCanvas());
          }
        }}
        on:cropReset={() => {
          cropOverlayRef?.reset?.();
          const reset = { x: 0, y: 0, w: 1, h: 1 };
          currentCropDraft = { ...reset };
          cropAspectMode = "free";
          cropAspectRatio = null;
          isCropModified = false;
          patchCurrentEditMeta({ cropRect: reset });
        }}
        on:cropCancel={() => {
          activeDrawer = "none";
        }}
      />
    </div>
  {/if}

  <!-- Bottom Container (matches MediaEditScreen.java + SelectedMediaBottomBarWidget.java) -->
  <div class="editor-bottom-container">
    <div class="editor-actions-row">
      <div class="editor-tools-center" use:horizontalWheel>
        <button
          type="button"
          class="tool-circle-btn"
          class:is-active={activeDrawer === "crop"}
          on:click={() => toggleDrawer("crop")}
          title="Кадрировать"
          aria-label="Кадрировать"
        >
          <img src="/icons/stories/crop.svg" alt="" width="20" height="20" />
        </button>

        <button
          type="button"
          class="tool-circle-btn"
          class:is-active={activeDrawer === "drawing"}
          on:click={() => toggleDrawer("drawing")}
          title="Рисовать"
          aria-label="Рисовать"
        >
          <img src="/icons/stories/pencil.svg" alt="" width="20" height="20" />
        </button>

        <button
          type="button"
          class="tool-circle-btn"
          on:click={() => toggleDrawer("stickers")}
          title="Стикеры и эмодзи"
          aria-label="Стикеры и эмодзи"
        >
          <img src="/icons/smile.svg" alt="" width="20" height="20" />
        </button>

        <button
          type="button"
          class="tool-circle-btn"
          class:is-active={activeDrawer === "text"}
          on:click={() => toggleDrawer("text")}
          title="Текст"
          aria-label="Текст"
        >
          <img src="/icons/stories/text.svg" alt="" width="20" height="20" />
        </button>

        <button
          type="button"
          class="tool-circle-btn"
          class:is-active={activeDrawer === "filters"}
          on:click={() => toggleDrawer("filters")}
          title="Фильтры и стили"
          aria-label="Фильтры и стили"
        >
          <img src="/icons/stories/filters.svg" alt="" width="20" height="20" />
        </button>

        <label
          class="tool-circle-btn"
          title="Добавить музыку / видео"
          aria-label="Добавить музыку / видео"
        >
          <img src="/icons/stories/music.svg" alt="" width="20" height="20" />
          <input
            type="file"
            accept="audio/*"
            on:change={handleMusicSelected}
            style="display: none;"
          />
        </label>

        {#if currentItem?.is_video}
          <button
            type="button"
            class="tool-circle-btn"
            class:is-active={Boolean(mutedMap[currentItem.path])}
            on:click={() => (mutedMap = { ...mutedMap, [currentItem.path]: !mutedMap[currentItem.path] })}
            title={mutedMap[currentItem.path] ? "Включить звук" : "Выключить звук"}
            aria-label="Звук"
          >
            <img
              src={mutedMap[currentItem.path] ? "/icons/stories/sound-off.svg" : "/icons/stories/sound-on.svg"}
              alt=""
              width="20"
              height="20"
            />
          </button>
        {/if}
        {#if currentItem && !currentItem.is_video && !localSendAsFiles && localSelected.length <= 1}
          <button
            type="button"
            class="bg-switch-pill"
            class:is-active={setAsBackground}
            on:click={() => (setAsBackground = !setAsBackground)}
            title="Отправить с меткой установки фона чата"
          >
            <span class="bg-switch-dot"></span>
            <span>Установка фона</span>
          </button>
        {/if}
      </div>

      <button
        type="button"
        class="numeric-check-btn"
        class:is-selected={currentSelNum > 0}
        on:click={toggleCurrentSelection}
        aria-label={currentSelNum > 0 ? `Снять выбор (${currentSelNum})` : "Выбрать"}
      >
        {#if currentSelNum > 0}
          <span>{currentSelNum}</span>
        {/if}
      </button>
    </div>

    {#if localSelected.length > 0}
      <div class="selected-strip-row">
        <button
          type="button"
          class="strip-delete-btn"
          on:click={clearSelection}
          title="Очистить выбор"
          aria-label="Очистить выбор"
        >
          <span
            class="mask-icon"
            style="-webkit-mask-image: url('/icons/trash.svg'); mask-image: url('/icons/trash.svg'); width: 18px; height: 18px;"
          ></span>
        </button>

        <div class="selected-strip-scroll" use:horizontalWheel>
          {#each localSelected as sel (sel.path)}
            <button
              type="button"
              class="strip-thumb-btn"
              class:is-current={currentItem?.path === sel.path}
              on:click={() => {
                const idx = localItems.findIndex((x) => x.path === sel.path);
                if (idx >= 0) goToIndex(idx);
              }}
            >
              {#if getStripThumbSrc(sel)}
                <img
                  src={getStripThumbSrc(sel)}
                  alt=""
                  class="strip-thumb-img"
                  on:error={() => {
                    if (sel.is_video) {
                      failedProxyThumbPaths = { ...failedProxyThumbPaths, [sel.path]: true };
                      ensureVideoThumb(sel);
                    }
                  }}
                />
              {:else}
                <span
                  class="mask-icon"
                  style="-webkit-mask-image: url('/icons/video.svg'); mask-image: url('/icons/video.svg'); width: 18px; height: 18px;"
                ></span>
              {/if}
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <div class="caption-send-row">
      <input
        type="text"
        class="caption-input"
        placeholder="Добавить подпись..."
        bind:value={caption}
        on:keydown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSendClick();
          }
        }}
      />

      <button
        type="button"
        class="send-circle-btn"
        on:click={handleSendClick}
        aria-label="Отправить"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 19V5" />
          <path d="M5 12l7-7 7 7" />
        </svg>
      </button>
    </div>
  </div>

  {#if isColorPickerOpen}
    <div
      class="color-picker-portal"
      on:click|self={() => (isColorPickerOpen = false)}
      role="presentation"
    >
      <div class="color-picker-card">
        <ColorPicker
          color={colorPickerTarget === "doodle"
            ? doodleColor
            : colorPickerTarget === "textBg"
              ? selectedTextBg
              : selectedTextColor}
          on:select={(e) => handleColorPick(e.detail)}
          on:close={() => (isColorPickerOpen = false)}
        />
      </div>
    </div>
  {/if}
</div>

<style>
  .media-edit-screen {
    width: 100%;
    height: 100%;
    background: var(--bg-app);
    color: var(--text-primary);
    display: flex;
    flex-direction: column;
    padding-top: var(--safe-top, 0px);
    padding-bottom: var(--safe-bottom, 0px);
    box-sizing: border-box;
    overflow: hidden;
    user-select: none;
  }

  .editor-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 14px;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-subtle);
    flex-shrink: 0;
  }

  .topbar-counter {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    color: var(--text-secondary);
  }

  .topbar-btn {
    width: 38px;
    height: 38px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--text-primary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .topbar-btn:hover {
    background: var(--bg-hover);
  }

  .topbar-btn.is-file-mode {
    background: var(--accent-primary);
    color: var(--accent-contrast);
  }

  .topbar-btn .mask-icon {
    background-color: currentColor;
  }

  .bg-switch-pill {
    margin-left: 6px;
    height: 34px;
    padding: 0 12px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }

  .bg-switch-pill.is-active {
    background: var(--accent-subtle);
    border-color: var(--accent-primary);
    color: var(--accent-primary);
  }

  .bg-switch-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.7;
  }

  .bg-switch-pill.is-active .bg-switch-dot {
    background: var(--accent-primary);
    opacity: 1;
  }

  .editor-pager {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    background: var(--bg-app);
    touch-action: none;
  }

  .pager-track {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }

  .pager-media {
    width: auto;
    height: auto;
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    display: block;
    transition: opacity 0.12s ease;
  }

  .pager-media-fill {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .pager-media-fill.is-cropped {
    object-fit: fill;
  }

  .pager-video-poster {
    position: absolute;
    pointer-events: none;
  }

  .pager-video-wrap {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    caret-color: transparent;
    outline: none;
    cursor: pointer;
    border-radius: 10px;
  }

  .pager-video-wrap.is-cropping {
    overflow: visible;
    border-radius: 0;
  }

  .pager-layers-preview {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
    z-index: 4;
  }

  .pager-layers-preview.interactive {
    pointer-events: auto;
  }

  .editor-drawer-dock {
    width: 100%;
    flex-shrink: 0;
    z-index: var(--z-floating, 5);
  }

  .color-picker-portal {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal, 20);
    background: var(--bg-overlay);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .color-picker-card {
    max-width: 340px;
    width: 100%;
  }

  .pager-play-badge {
    position: absolute;
    z-index: var(--z-floating, 5);
    box-sizing: border-box;
    width: 56px;
    height: 56px;
    border: none;
    border-radius: 50%;
    background: var(--bg-overlay);
    color: var(--accent-contrast);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    pointer-events: auto;
  }

  .pager-ghost-slide {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .pager-ghost-slide.prev {
    transform: translate3d(-100%, 0, 0);
  }

  .pager-ghost-slide.next {
    transform: translate3d(100%, 0, 0);
  }

  .pager-ghost-img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }

  .editor-trimmer-bar {
    padding: 6px 14px;
    background: var(--bg-surface);
    border-top: 1px solid var(--border-subtle);
    flex-shrink: 0;
  }

  .pager-play-svg {
    display: block;
    transform: translateX(1px);
  }

  .pager-nav {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: none;
    background: var(--bg-overlay);
    color: var(--accent-contrast);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    z-index: 2;
  }

  .pager-nav.prev {
    left: 12px;
  }

  .pager-nav.next {
    right: 12px;
  }

  .editor-bottom-container {
    background: var(--bg-surface);
    border-top: 1px solid var(--border-subtle);
    padding: 8px 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex-shrink: 0;
  }

  .editor-actions-row {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 44px;
  }

  .editor-tools-center {
    display: flex;
    align-items: center;
    justify-content: safe center;
    gap: 10px;
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 2px 4px;
  }
  .editor-tools-center::-webkit-scrollbar {
    display: none;
  }

  .tool-circle-btn {
    width: 38px;
    height: 38px;
    flex-shrink: 0;
    border-radius: 50%;
    border: none;
    background: var(--bg-surface-secondary);
    color: var(--text-primary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 0.15s ease, transform 0.15s ease;
  }

  .tool-circle-btn img {
    filter: brightness(0) invert(var(--icon-invert, 1));
    opacity: 0.9;
  }

  .tool-circle-btn:hover {
    background: var(--bg-hover);
    transform: scale(1.05);
  }

  .tool-circle-btn.is-active {
    background: var(--accent-primary);
    color: var(--accent-contrast);
  }

  .tool-circle-btn.is-active img {
    filter: brightness(0) invert(1);
    opacity: 1;
  }

  .numeric-check-btn {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 2px solid var(--text-muted);
    background: transparent;
    color: var(--accent-contrast);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .numeric-check-btn.is-selected {
    background: var(--accent-primary);
    border-color: var(--accent-primary);
  }

  .selected-strip-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .strip-delete-btn {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: none;
    background: var(--bg-surface-secondary);
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
  }

  .strip-delete-btn:hover {
    color: var(--status-danger);
    background: var(--bg-hover);
  }

  .selected-strip-scroll {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    flex: 1;
    min-width: 0;
  }

  .selected-strip-scroll::-webkit-scrollbar {
    display: none;
  }

  .strip-thumb-btn {
    width: 44px;
    height: 44px;
    padding: 0;
    border-radius: 12px;
    overflow: hidden;
    border: 2px solid transparent;
    background: var(--bg-surface-secondary);
    flex-shrink: 0;
    cursor: pointer;
  }

  .strip-thumb-btn.is-current {
    border-color: var(--accent-primary);
  }

  .strip-thumb-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .caption-send-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .caption-input {
    flex: 1;
    min-width: 0;
    height: 40px;
    border-radius: 20px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-input);
    color: var(--text-primary);
    padding: 0 14px;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    outline: none;
  }

  .caption-input::placeholder {
    color: var(--text-muted);
  }

  .send-circle-btn {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: none;
    background: var(--accent-primary);
    color: var(--accent-contrast);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
    transition: opacity 0.15s ease;
  }

  .send-circle-btn:hover {
    opacity: 0.92;
  }
</style>
