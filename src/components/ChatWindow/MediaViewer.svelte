<script>
  import { fade, scale as scaleTransition } from "svelte/transition";
  import { invoke as tauriInvoke, Channel } from "@tauri-apps/api/core";
  import { createEventDispatcher, onMount, onDestroy, tick } from "svelte";
  import { registerBackHandler } from "$lib/utils/backButton";

  import { get } from "svelte/store";
  import {
    buildStableMediaKey,
    getAssetUrl,
    getProxiedMediaUrl,
    isProxiedMediaUrl,
    unwrapProxiedMediaUrl,
  } from "$lib/utils/images";
  import { getCurrentAccount } from "$lib/stores/accounts";
  import { getChatSettings } from "$lib/stores/messages";
  import { clientSettings, updateClientSetting } from "$lib/stores/clientSettings";
  import { resolveSenderDisplayName, fetchSenderDisplayName } from "$lib/stores/mediaPlayback";
  import { openStoryComposer } from "$lib/stores/stories";
  import { openDropout, openSheet, layerStack } from "$lib/services/layerManager";
  import MediaViewerMoreMenu from "$components/ChatWindow/MediaViewerMoreMenu.svelte";
  import PlaybackSettingsBottomSheet from "$components/ChatWindow/PlaybackSettingsBottomSheet.svelte";
  import FittedVideo from "$components/common/FittedVideo.svelte";
  import API from "$lib/stores/api";

  export let index = 0;
  export let allMedia;
  export let chatId;
  export let originEl = null;
  export let originRadius = 12;
  export let close = null;
  export let setBackHandler = null;
  export let onForward = null;
  export let onGoToMessage = null;
  export let onEditAndReply = null;
  export let onUpdateUnsentMedia = null;
  export let onIndexChange = null;

  const dispatch = createEventDispatcher();

  let videoElement;
  let movable;
  let mainMediaEl;
  let paused = true;
  let currentTime = 0;
  let duration = 0;
  let isMuted = false;
  let loop = $clientSettings?.loopVideo !== false;
  let rememberSpeed = Boolean($clientSettings?.rememberVideoPlaybackSpeed);
  let basePlaybackRate = (() => {
    const saved = Number($clientSettings?.videoPlaybackSpeed);
    return rememberSpeed && !isNaN(saved) && saved >= 0.2 && saved <= 3.0 ? saved : 1;
  })();
  let playbackRate = basePlaybackRate;
  let showControls = true;
  let controlsTimeout;
  let isMetadataLoaded = false;
  let isVideoReady = false;
  let infoPanelHeight = 0;
  let stageW = 0;
  let stageH = 0;

  let windowWidth = typeof window !== "undefined" ? window.innerWidth : 1000;
  let windowHeight = typeof window !== "undefined" ? window.innerHeight : 800;
  let isSeeking = false;
  let seekValue = 0;
  let currentSenderName = "";

  let showSkipIcon = null;
  let videoCache = {};
  let resolvedMediaMap = {};
  let isLoading = false;
  let videoHasError = false;

  let scale = 1;
  let x = 0;
  let y = 0;

  const MIN_SCALE = 1;
  const MAX_SCALE = 4;

  let slideOffset = 0;
  let isSlideAnimating = false;
  let slideAnimFrame = null;

  let heroPhase = "idle";
  let heroStyle = "";
  let backdropOpacity = 1;
  let uiOpacity = 1;
  let isClosing = false;
  let hiddenOriginEl = null;
  const initialIndex = index;

  let currentIndex = index;
  let lastPropIndex = index;
  $: if (index !== lastPropIndex) {
    lastPropIndex = index;
    currentIndex = index;
  }

  let encryptedVideoSrc = null;
  $: currentMedia = allMedia[currentIndex];
  $: prevMedia = currentIndex > 0 ? allMedia[currentIndex - 1] : null;
  $: nextMedia = currentIndex < allMedia.length - 1 ? allMedia[currentIndex + 1] : null;
  $: effectiveVideoSrc = (currentMedia?.videoId ? videoCache[currentMedia.videoId] : null) || (currentMedia?._type === "VIDEO" ? (getProxiedMediaUrl(currentMedia.localPath || currentMedia.baseUrl) || encryptedVideoSrc) : null);

  let unregisterBack = null;
  if (typeof setBackHandler === "function") {
    setBackHandler(() => {
      requestClose();
      return false;
    });
  } else {
    unregisterBack = registerBackHandler(() => {
      requestClose();
      return false;
    });
  }

  $: if (typeof onIndexChange === "function" && currentIndex !== undefined) {
    onIndexChange(currentIndex);
  }

  function restoreHiddenOrigin(smooth = false) {
    if (!hiddenOriginEl || !hiddenOriginEl.style) return;
    const el = hiddenOriginEl;
    hiddenOriginEl = null;
    if (smooth) {
      el.style.transition = "opacity 220ms ease-out";
      el.style.opacity = "1";
      setTimeout(() => {
        if (el && el.style) {
          el.style.transition = "";
        }
      }, 240);
    } else {
      el.style.transition = "";
      el.style.opacity = "";
    }
  }

  onDestroy(() => {
    restoreHiddenOrigin(false);
    stopAnim();
    stopSlideAnim();
    unregisterBack?.();
  });

  function findElementForSlide(targetIndex) {
    if (targetIndex === initialIndex && originEl && document.body.contains(originEl)) {
      return originEl;
    }
    const item = allMedia?.[targetIndex];
    if (!item?.uid || typeof document === "undefined") return null;
    const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(item.uid)) : String(item.uid).replace(/"/g, '\\"');
    const found = document.querySelector(`[data-media-uid="${escaped}"]`);
    if (found && document.body.contains(found)) {
      return found;
    }
    return null;
  }

  let heroOverlayClipStyle = "";

  function getOriginScrollContainer(el) {
    if (!el || typeof el.closest !== "function") return null;
    return el.closest(".message-list-container, .tg-scroll-content, .content");
  }

  function computeOverlayClip(el) {
    const scroller = getOriginScrollContainer(el);
    if (!scroller || typeof scroller.getBoundingClientRect !== "function" || !document.body.contains(scroller)) {
      return "";
    }
    const sr = scroller.getBoundingClientRect();
    let topInset = Math.max(0, Math.round(sr.top));
    const chatWin = el.closest?.(".chat-window");
    if (chatWin) {
      const pinned = chatWin.querySelector?.(".pinned-message");
      if (pinned) {
        const pr = pinned.getBoundingClientRect();
        if (pr.bottom > topInset && pr.bottom < window.innerHeight * 0.5) {
          topInset = Math.max(topInset, Math.round(pr.bottom));
        }
      }
    }
    const bottomInset = Math.max(0, Math.round(window.innerHeight - sr.bottom));
    if (topInset <= 0 && bottomInset <= 0) return "";
    return `clip-path: inset(${topInset}px 0px ${bottomInset}px 0px);`;
  }

  function getVisibleRect(el) {
    if (!el || typeof el.getBoundingClientRect !== "function" || !document.body.contains(el)) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const scroller = getOriginScrollContainer(el);
    let minTop = 0;
    let maxBottom = window.innerHeight;
    if (scroller && document.body.contains(scroller)) {
      const sr = scroller.getBoundingClientRect();
      minTop = Math.max(0, sr.top);
      maxBottom = Math.min(window.innerHeight, sr.bottom);
    }
    if (r.bottom > minTop + 8 && r.top < maxBottom - 8 && r.right > 0 && r.left < window.innerWidth) {
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return null;
  }

  function getStageCenter() {
    if (movable && typeof movable.getBoundingClientRect === "function") {
      const mr = movable.getBoundingClientRect();
      if (mr.width > 0 && mr.height > 0) {
        return { cx: mr.left + mr.width / 2, cy: mr.top + mr.height / 2 };
      }
    }
    return { cx: window.innerWidth / 2, cy: window.innerHeight / 2 };
  }

  let videoMetaVersion = 0;

  function computeFittedBox(natW, natH, vw, vh) {
    const maxW = stageW > 0 ? stageW : vw;
    const maxH = stageH > 0 ? stageH : Math.max(120, vh - 98);
    if (natW > 0 && natH > 0) {
      const ratio = Math.min(maxW / natW, maxH / natH);
      return {
        width: Math.max(1, Math.round(natW * ratio)),
        height: Math.max(1, Math.round(natH * ratio)),
      };
    }
    return null;
  }

  function getTargetMediaBox(mediaItem = currentMedia) {
    const { cx, cy } = getStageCenter();
    const activeEl = mainMediaEl || videoElement;
    let natW = (videoElement?.videoWidth || 0) || (activeEl?.naturalWidth || 0) || mediaItem?.width || 0;
    let natH = (videoElement?.videoHeight || 0) || (activeEl?.naturalHeight || 0) || mediaItem?.height || 0;
    const vw = windowWidth || window.innerWidth;
    const vh = windowHeight || window.innerHeight;
    const fitted = computeFittedBox(natW, natH, vw, vh);
    if (fitted) {
      return { ...fitted, cx, cy };
    }
    if (activeEl && activeEl.offsetWidth > 0 && activeEl.offsetHeight > 0) {
      const elFitted = computeFittedBox(activeEl.offsetWidth, activeEl.offsetHeight, vw, vh);
      if (elFitted) return { ...elFitted, cx, cy };
      return { width: activeEl.offsetWidth, height: activeEl.offsetHeight, cx, cy };
    }
    const maxW = vw * 0.95;
    const maxH = vh * 0.80;
    const size = Math.min(maxW, maxH, 540);
    return { width: size, height: size, cx, cy };
  }

  $: fittedVideoSizeStyle = (() => {
    void videoMetaVersion;
    if (currentMedia?._type !== "VIDEO") return "";
    const vw = stageW > 0 ? stageW : (windowWidth || (typeof window !== "undefined" ? window.innerWidth : 800));
    const vh = stageH > 0 ? stageH : (windowHeight || (typeof window !== "undefined" ? window.innerHeight : 600));
    const natW = (videoElement?.videoWidth || 0) || (mainMediaEl?.naturalWidth || 0) || Number(currentMedia?.width || 0);
    const natH = (videoElement?.videoHeight || 0) || (mainMediaEl?.naturalHeight || 0) || Number(currentMedia?.height || 0);
    const box = computeFittedBox(natW, natH, vw, vh);
    if (box) {
      return `width: ${box.width}px; height: ${box.height}px; max-width: none; max-height: none;`;
    }
    return "";
  })();

  function buildHeroTransform(rect, target, radiusPx) {
    const scale = Math.max(
      rect.width / Math.max(target.width, 1),
      rect.height / Math.max(target.height, 1),
      0.04
    );
    const dx = (rect.left + rect.width / 2) - target.cx;
    const dy = (rect.top + rect.height / 2) - target.cy;
    const clipX = Math.max(0, Math.round((target.width - rect.width / scale) / 2));
    const clipY = Math.max(0, Math.round((target.height - rect.height / scale) / 2));
    const rad = Math.round(radiusPx / scale);
    return {
      dx,
      dy,
      scale,
      clipX,
      clipY,
      rad,
    };
  }

  onMount(async () => {
    const el = findElementForSlide(currentIndex);
    if (el && currentMedia) {
      const thumbImg = el.querySelector?.("img, video");
      const key = getMediaKey(currentMedia);
      if (thumbImg?.src && !thumbImg.src.startsWith("data:image/svg") && key && !resolvedMediaMap[key]) {
        resolvedMediaMap = { ...resolvedMediaMap, [key]: thumbImg.src };
      }
      if (currentMedia._type === "PHOTO") {
        await loadMediaUrl(currentMedia);
      }
    }

    const rect = getVisibleRect(el);
    if (rect) {
      hiddenOriginEl = el;
      if (hiddenOriginEl && hiddenOriginEl.style) {
        hiddenOriginEl.style.transition = "none";
        hiddenOriginEl.style.opacity = "0";
      }
      heroPhase = "entering";
      backdropOpacity = 0;
      uiOpacity = 0;
      heroOverlayClipStyle = computeOverlayClip(el);
      heroStyle = "opacity: 0; transition: none;";
      await tick();

      if (mainMediaEl && !mainMediaEl.complete) {
        await new Promise((res) => {
          const done = () => res();
          mainMediaEl.addEventListener("load", done, { once: true });
          mainMediaEl.addEventListener("error", done, { once: true });
          setTimeout(done, 90);
        });
      } else if (currentMedia?._type === "VIDEO" && videoElement && !videoElement.videoWidth) {
        await new Promise((res) => {
          const done = () => res();
          videoElement.addEventListener("loadedmetadata", done, { once: true });
          videoElement.addEventListener("error", done, { once: true });
          setTimeout(done, 120);
        });
        videoMetaVersion++;
      }

      const target = getTargetMediaBox(currentMedia);
      const h = buildHeroTransform(rect, target, originRadius || 12);

      heroStyle = `transform: translate3d(calc(-50% + ${h.dx}px), calc(-50% + ${h.dy}px), 0) scale(${h.scale}); clip-path: inset(${h.clipY}px ${h.clipX}px ${h.clipY}px ${h.clipX}px round ${h.rad}px); border-radius: 0px; opacity: 1; transition: none;`;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          backdropOpacity = 1;
          uiOpacity = 1;
          if (heroOverlayClipStyle) {
            heroOverlayClipStyle = "clip-path: inset(0px 0px 0px 0px); transition: clip-path 260ms cubic-bezier(0.22, 1, 0.36, 1);";
          }
          heroStyle = `transform: translate3d(-50%, -50%, 0) scale(1, 1); clip-path: inset(0px 0px 0px 0px round 0px); border-radius: 0px; opacity: 1; transition: transform 310ms cubic-bezier(0.22, 1, 0.36, 1), clip-path 310ms cubic-bezier(0.22, 1, 0.36, 1);`;
          setTimeout(() => {
            if (heroPhase === "entering") {
              heroPhase = "idle";
              heroStyle = "";
              heroOverlayClipStyle = "";
            }
          }, 320);
        });
      });
    }
  });

  export function requestClose() {
    if (isClosing) return;
    isClosing = true;
    stopAnim();
    stopSlideAnim();

    const targetEl = findElementForSlide(currentIndex);
    const rect = getVisibleRect(targetEl);
    if (rect) {
      if (hiddenOriginEl && hiddenOriginEl !== targetEl) {
        restoreHiddenOrigin(true);
      }
      hiddenOriginEl = targetEl;
      if (hiddenOriginEl && hiddenOriginEl.style) {
        hiddenOriginEl.style.transition = "none";
        hiddenOriginEl.style.opacity = "0";
      }
      heroPhase = "leaving";
      const target = getTargetMediaBox(currentMedia);
      const h = buildHeroTransform(rect, target, originRadius || 12);
      const endClip = computeOverlayClip(targetEl);
      if (endClip) {
        heroOverlayClipStyle = "clip-path: inset(0px 0px 0px 0px);";
      }

      const currentDismissScale = dragDismissScale;
      heroStyle = `transform: translate3d(calc(-50% + ${x}px), calc(-50% + ${y}px), 0) scale(${currentDismissScale}); clip-path: inset(0px 0px 0px 0px round 0px); border-radius: 0px; transition: none;`;
      requestAnimationFrame(() => {
        backdropOpacity = 0;
        uiOpacity = 0;
        if (endClip) {
          heroOverlayClipStyle = `${endClip} transition: clip-path 260ms cubic-bezier(0.22, 1, 0.36, 1);`;
        }
        heroStyle = `transform: translate3d(calc(-50% + ${h.dx}px), calc(-50% + ${h.dy}px), 0) scale(${h.scale}); clip-path: inset(${h.clipY}px ${h.clipX}px ${h.clipY}px ${h.clipX}px round ${h.rad}px); border-radius: 0px; transition: transform 270ms cubic-bezier(0.22, 1, 0.36, 1), clip-path 270ms cubic-bezier(0.22, 1, 0.36, 1);`;
        setTimeout(() => {
          heroOverlayClipStyle = "";
          restoreHiddenOrigin(false);
          if (typeof close === "function") close();
          else dispatch("close");
        }, 270);
      });
    } else {
      heroPhase = "fading";
      restoreHiddenOrigin(true);
      backdropOpacity = 0;
      uiOpacity = 0;
      heroStyle = `transform: translate3d(calc(-50% + ${x}px), calc(-50% + ${y}px), 0) scale(${scale}); opacity: 0; border-radius: 0px; transition: opacity 210ms ease-out;`;
      setTimeout(() => {
        if (typeof close === "function") close();
        else dispatch("close");
      }, 215);
    }
  }

  function getMediaKey(media) {
    if (!media) return "";
    return String(media.uid || media.fileId || media.videoId || media.baseUrl || media.localPath || media.name || "");
  }

  async function ensureEncryptedMediaUrl(media) {
    if (!media || !media.isEncryptedMedia) return media?.baseUrl || null;
    if (media.baseUrl && (media._type === "PHOTO" || isProxiedMediaUrl(media.baseUrl))) {
      return media.baseUrl;
    }
    if (media.localPath) {
      const url = getProxiedMediaUrl(media.localPath);
      media.baseUrl = url;
      return url;
    }
    const fid = media.fileId || media.encryptedAttach?.fileId;
    if (!fid) return null;

    try {
      const account = await getCurrentAccount().catch(() => null);
      const accountId = Number(account?.id || 0);
      const cached = await tauriInvoke("get_cached_file", {
        account: accountId,
        src: `enc_media_${fid}`
      }).catch(() => null);

      if (cached) {
        media.localPath = cached;
        const url = getProxiedMediaUrl(cached);
        media.baseUrl = url;
        return url;
      }

      const fileRes = await $API.getFileById(chatId, media.messageId, fid);
      if (fileRes?.url) {
        const settingsStore = chatId ? getChatSettings(chatId) : null;
        const settings = settingsStore ? get(settingsStore) : null;
        const cachedPath = await tauriInvoke("cache_encrypted_media", {
          account: accountId,
          chatId: Number(chatId || 0),
          fileId: Number(fid),
          src: fileRes.url,
          password: settings?.password || null,
        });
        if (cachedPath) {
          media.localPath = cachedPath;
          const url = getProxiedMediaUrl(cachedPath);
          media.baseUrl = url;
          return url;
        }
      }
    } catch (e) {
      console.error("[MediaViewer] Failed to ensureEncryptedMediaUrl:", e);
    }
    return null;
  }

  function ensureSlideResolved(media) {
    if (!media) return;
    const key = getMediaKey(media);
    if (!key || resolvedMediaMap[key]) return;
    if (media._type === "PHOTO") {
      loadMediaUrl(media).then((url) => {
        if (url) {
          resolvedMediaMap = { ...resolvedMediaMap, [key]: url };
        }
      }).catch(() => {});
    } else if (media._type === "VIDEO") {
      const thumb = media.thumbnail || media.baseUrl;
      const vthumbKey = buildStableMediaKey(media, "vthumb");
      if (thumb) {
        if (thumb.startsWith("data:") || thumb.startsWith("blob:") || isProxiedMediaUrl(thumb)) {
          resolvedMediaMap = { ...resolvedMediaMap, [key]: thumb };
        } else {
          getAssetUrl(thumb, null, vthumbKey).then((url) => {
            resolvedMediaMap = { ...resolvedMediaMap, [key]: url || getProxiedMediaUrl(thumb) };
          }).catch(() => {
            resolvedMediaMap = { ...resolvedMediaMap, [key]: getProxiedMediaUrl(thumb) };
          });
        }
      }
    }
  }

  $: {
    if (currentMedia) ensureSlideResolved(currentMedia);
    if (prevMedia) ensureSlideResolved(prevMedia);
    if (nextMedia) ensureSlideResolved(nextMedia);
  }

  $: if (hiddenOriginEl && currentIndex !== initialIndex) {
    restoreHiddenOrigin(true);
    const nextEl = findElementForSlide(currentIndex);
    if (nextEl && getVisibleRect(nextEl)) {
      hiddenOriginEl = nextEl;
      if (hiddenOriginEl.style) {
        hiddenOriginEl.style.transition = "none";
        hiddenOriginEl.style.opacity = "0";
      }
    }
  } else if (!hiddenOriginEl && heroPhase === "idle") {
    const curEl = findElementForSlide(currentIndex);
    if (curEl && getVisibleRect(curEl)) {
      hiddenOriginEl = curEl;
      if (hiddenOriginEl.style) {
        hiddenOriginEl.style.transition = "none";
        hiddenOriginEl.style.opacity = "0";
      }
    }
  }

  let resolvingVideo = false;
  function resolveEncryptedVideo(media) {
    if (media?._type === "VIDEO" && media?.isEncryptedMedia && !effectiveVideoSrc && !resolvingVideo) {
      resolvingVideo = true;
      ensureEncryptedMediaUrl(media).then((url) => {
        resolvingVideo = false;
        if (url) {
          media.baseUrl = url;
          if (currentMedia === media) {
            encryptedVideoSrc = getProxiedMediaUrl(url);
          }
        }
      }).catch((e) => {
        console.error("[MediaViewer] resolveEncryptedVideo error:", e);
        resolvingVideo = false;
      });
    }
  }

  $: {
    encryptedVideoSrc = null;
    resolveEncryptedVideo(currentMedia);
  }

  let resolvedPoster = null;
  $: {
    const posterSrc = currentMedia?.thumbnail;
    if (posterSrc) {
      if (posterSrc.startsWith("data:") || posterSrc.startsWith("blob:") || isProxiedMediaUrl(posterSrc)) {
        resolvedPoster = posterSrc;
      } else if (posterSrc.startsWith("http")) {
        getAssetUrl(posterSrc).then((url) => {
          if (url) resolvedPoster = url;
          else resolvedPoster = getProxiedMediaUrl(posterSrc);
        }).catch(() => {
          resolvedPoster = getProxiedMediaUrl(posterSrc);
        });
      } else {
        resolvedPoster = getProxiedMediaUrl(posterSrc);
      }
    } else {
      resolvedPoster = null;
    }
  }

  let retriedVideoError = false;

  $: if (currentIndex !== undefined) {
    isMetadataLoaded = false;
    isVideoReady = false;
    videoHasError = false;
    retriedVideoError = false;
    duration = currentMedia?.duration
      ? (currentMedia.duration > 1000 ? currentMedia.duration / 1000 : currentMedia.duration)
      : 0;
    currentTime = 0;
    playbackRate = basePlaybackRate;
    showControls = true;
    paused = currentMedia?._type === "VIDEO" ? false : true;
    scale = 1;
    x = 0;
    y = 0;
  }

  $: {
    const sId = currentMedia?.senderId || currentMedia?.sender;
    const initial = resolveSenderDisplayName(sId, currentMedia?.senderName);
    if (initial) {
      currentSenderName = initial;
    } else if (sId) {
      fetchSenderDisplayName(sId, currentMedia?.senderName).then((name) => {
        if (name) currentSenderName = name;
      });
    } else {
      currentSenderName = currentMedia?.senderName || "";
    }
  }

  function formatMediaDate(timestamp) {
    if (!timestamp) return "";
    const d = new Date(Number(timestamp) < 1e12 ? Number(timestamp) * 1000 : Number(timestamp));
    const now = new Date();
    const timeStr = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    if (d.toDateString() === now.toDateString()) {
      return `сегодня в ${timeStr}`;
    }
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) {
      return `вчера в ${timeStr}`;
    }
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const year = d.getFullYear();
    return `${day}.${month}.${year} в ${timeStr}`;
  }

  function getMediaTypeName(media) {
    if (!media) return "";
    const vType = Number(media.videoType ?? media.video_type);
    if (media._type === "PHOTO" || media.type === "PHOTO") {
      return "Фото";
    }
    if (vType === 1 || media.isNote) {
      return "Видеосообщение";
    }
    return "Видео";
  }

  async function loadVideo(videoId) {
    if (!videoId) return;
    if (videoCache[videoId] || isLoading) return;
    isLoading = true;
    try {
      const targetChatId = currentMedia?.chatId || chatId;
      const targetToken = currentMedia?.videoToken || currentMedia?.token || null;
      const response = await $API.getVideoById(
        targetChatId,
        currentMedia.messageId,
        videoId,
        targetToken,
      );
      const qualityPriority = ["MP4_1080", "MP4_720", "MP4_480", "MP4_360", "MP4_240", "MP4_144", "EXTERNAL", "url", "baseUrl", "fileUrl"];
      let videoUrl = null;
      for (const quality of qualityPriority) {
        if (response && response[quality]) {
          videoUrl = response[quality];
          break;
        }
      }
      if (!videoUrl && response?.HLS) videoUrl = response.HLS;
      if (!videoUrl && response && typeof response === "object") {
        videoUrl = Object.values(response).find(
          (v) => typeof v === "string" && (v.startsWith("http://") || v.startsWith("https://")) && !v.endsWith(".jpg") && !v.endsWith(".png") && !v.endsWith(".webp")
        ) || null;
      }

      if (videoUrl) {
        videoCache[videoId] = getProxiedMediaUrl(videoUrl);
        videoCache = { ...videoCache };
      }
    } catch (error) {
      console.error("Ошибка загрузки:", error);
    } finally {
      isLoading = false;
    }
  }

  $: if (currentMedia?._type === "VIDEO" && currentMedia?.videoId && !videoCache[currentMedia.videoId] && !isLoading) {
    loadVideo(currentMedia.videoId);
  }

  function toggleMute() {
    isMuted = !isMuted;
    if (videoElement) {
      videoElement.muted = isMuted;
      if (!isMuted && videoElement.volume === 0) {
        videoElement.volume = 1;
      }
    }
  }

  function formatSpeedChip(val) {
    return `${String(Number(val.toFixed(2))).replace(".", ",")}×`;
  }

  function openPlaybackSettings() {
    openSheet(PlaybackSettingsBottomSheet, {
      speed: basePlaybackRate,
      rememberSpeed,
      loop,
      onSpeedChange: (nextSpeed) => {
        basePlaybackRate = nextSpeed;
        playbackRate = nextSpeed;
        if (videoElement) {
          videoElement.playbackRate = nextSpeed;
        }
        if (rememberSpeed) {
          updateClientSetting("videoPlaybackSpeed", nextSpeed);
        }
      },
      onRememberChange: (remember, currentSpeed) => {
        rememberSpeed = Boolean(remember);
        updateClientSetting("rememberVideoPlaybackSpeed", rememberSpeed);
        if (rememberSpeed) {
          updateClientSetting("videoPlaybackSpeed", currentSpeed ?? basePlaybackRate);
        }
      },
      onLoopChange: (nextLoop) => {
        loop = Boolean(nextLoop);
        updateClientSetting("loopVideo", loop);
        if (videoElement) {
          videoElement.loop = loop;
          if (loop && (videoElement.ended || videoElement.paused)) {
            if (videoElement.ended || (duration > 0 && videoElement.currentTime >= duration - 0.1)) {
              videoElement.currentTime = 0;
              paused = false;
              videoElement.play().catch(() => {});
            }
          }
        }
      },
    });
  }

  function handleVideoEnded() {
    if (loop && videoElement) {
      paused = false;
      videoElement.currentTime = 0;
      videoElement.play().catch(() => {});
    } else {
      paused = true;
      showControls = true;
    }
  }

  function handleSeekStart() {
    isSeeking = true;
    if (videoElement) {
      seekValue = videoElement.currentTime;
    }
  }

  function handleSeekInput(e) {
    seekValue = parseFloat(e.target.value);
    if (!isNaN(seekValue) && videoElement) {
      videoElement.currentTime = seekValue;
      currentTime = seekValue;
    }
  }

  function handleSeekChange(e) {
    const newTime = parseFloat(e.target.value);
    if (!isNaN(newTime) && videoElement) {
      videoElement.currentTime = newTime;
      currentTime = newTime;
    }
    isSeeking = false;
  }

  async function togglePlay() {
    if (!videoElement) return;
    try {
      videoElement.muted = isMuted;
      if (!isMuted && videoElement.volume === 0) videoElement.volume = 1;
      if (videoElement.paused) {
        if (videoElement.ended || (duration > 0 && videoElement.currentTime >= duration - 0.05)) {
          videoElement.currentTime = 0;
        }
        paused = false;
        await videoElement.play();
        resetControlsTimeout();
      } else {
        paused = true;
        videoElement.pause();
        showControls = true;
        clearTimeout(controlsTimeout);
      }
    } catch (e) {
      paused = true;
      console.warn("[MediaViewer] Play interrupted:", e);
    }
  }

  function handleSync(e) {
    const el = e.target;
    if (el.duration && isFinite(el.duration) && el.duration > 0) {
      duration = el.duration;
    } else if (currentMedia?.duration && (!duration || duration <= 0)) {
      duration = currentMedia.duration > 1000 ? currentMedia.duration / 1000 : currentMedia.duration;
    }
    el.muted = isMuted;
    if (!isMuted && el.volume === 0) el.volume = 1;
    playbackRate = basePlaybackRate;
    el.playbackRate = basePlaybackRate;
    isMetadataLoaded = duration > 0 && !isNaN(duration);
    isVideoReady = true;
    videoMetaVersion++;
    if (!paused && el?.paused) {
      el.play().catch(() => {
        paused = true;
      });
    }
  }

  function handleCanPlay() {
    isVideoReady = true;
    if (videoElement) {
      if (!duration || isNaN(duration)) {
        duration = videoElement.duration;
      }
      videoElement.muted = isMuted;
      if (!isMuted && videoElement.volume === 0) videoElement.volume = 1;
      playbackRate = basePlaybackRate;
      videoElement.playbackRate = basePlaybackRate;
    }
    videoMetaVersion++;
    if (!paused && videoElement?.paused) {
      videoElement.play().catch(() => {
        paused = true;
      });
    }
  }

  function formatTime(seconds) {
    if (!isFinite(seconds) || isNaN(seconds) || seconds <= 0) return "0:00";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  }

  function resetControlsTimeout() {
    showControls = true;
    clearTimeout(controlsTimeout);
    if (!paused) {
      controlsTimeout = setTimeout(() => (showControls = false), 2500);
    }
  }

  function handleVideoTouch(side) {
    if (wasGestureMoved) return;
    if (!videoElement) return;
    const now = Date.now();
    if (now - lastTap < 300 && isMetadataLoaded) {
      if (side === "left") {
        videoElement.currentTime = Math.max(0, videoElement.currentTime - 5);
        showSkipIcon = "left";
      } else {
        videoElement.currentTime = Math.min(
          duration,
          videoElement.currentTime + 5,
        );
        showSkipIcon = "right";
      }
      setTimeout(() => (showSkipIcon = null), 500);
    } else {
      if (!showControls) resetControlsTimeout();
      else togglePlay();
    }
    lastTap = now;
  }
  let lastTap = 0;



  let pressTimer;
  function handlePressStart(e) {
    if (e.target.closest(".viewer-info-panel") || e.target.closest(".center-play-btn")) return;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      if (!paused && !wasGestureMoved && activePointers.size <= 1) playbackRate = 2;
    }, 500);
  }

  function handlePressEnd() {
    clearTimeout(pressTimer);
    playbackRate = basePlaybackRate;
  }

  function handleWheel(e) {
    if (isClosing || heroPhase !== "idle") return;
    e.preventDefault();
    const delta = -e.deltaY * 0.0015;
    const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale + delta));
    scale = nextScale;
    if (scale === 1) {
      animateTo(0, 0, 1);
    }
  }

  $: dismissProgress = scale <= 1.02 && slideOffset === 0 ? Math.min(Math.abs(y) / (typeof window !== "undefined" ? window.innerHeight * 0.42 : 340), 1) : 0;
  $: effectiveBackdropOpacity = isClosing ? backdropOpacity : (1 - dismissProgress * 0.58);
  $: effectiveUiOpacity = isClosing ? uiOpacity : (1 - dismissProgress * 0.85);
  $: dragDismissScale = scale <= 1.02 && slideOffset === 0 && y !== 0 ? Math.max(0.84, 1 - dismissProgress * 0.16) : scale;
  let rotationDeg = 0;
  $: if (currentIndex !== undefined) {
    rotationDeg = 0;
  }
  $: transformStyle = `translate3d(calc(-50% + ${x + slideOffset}px), calc(-50% + ${y}px), 0) scale(${dragDismissScale}) rotate(${rotationDeg}deg)`;

  let activePointers = new Map();
  let isDragging = false;
  let dragAxis = null;
  let wasGestureMoved = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let pointerDownX = 0;
  let pointerDownY = 0;
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchStartMidX = 0;
  let pinchStartMidY = 0;
  let pinchOriginX = 0;
  let pinchOriginY = 0;
  let lastPhotoTapTime = 0;
  let lastPhotoTapX = 0;
  let lastPhotoTapY = 0;
  let animFrameId = null;

  function stopAnim() {
    if (animFrameId) {
      cancelAnimationFrame(animFrameId);
      animFrameId = null;
    }
  }

  function stopSlideAnim() {
    if (slideAnimFrame) {
      cancelAnimationFrame(slideAnimFrame);
      slideAnimFrame = null;
    }
    isSlideAnimating = false;
  }

  function animateSlideTransition(dir, fromOffset = 0) {
    if (isSlideAnimating || isClosing) return;
    const nextIdx = currentIndex + dir;
    if (nextIdx < 0 || nextIdx >= allMedia.length) {
      animateSlideSnapBack(fromOffset);
      return;
    }

    stopSlideAnim();
    stopAnim();
    isSlideAnimating = true;

    const vw = window.innerWidth || 400;
    const targetOffset = dir > 0 ? -vw : vw;
    const startOffset = fromOffset;
    const startY = y;
    const startTime = performance.now();
    const animDur = 260;

    function step(now) {
      const p = Math.min((now - startTime) / animDur, 1);
      const ease = 1 - Math.pow(1 - p, 3);
      slideOffset = startOffset + (targetOffset - startOffset) * ease;
      y = startY * (1 - ease);

      if (p < 1) {
        slideAnimFrame = requestAnimationFrame(step);
      } else {
        slideAnimFrame = null;
        isSlideAnimating = false;
        slideOffset = 0;
        x = 0;
        y = 0;
        scale = 1;
        currentIndex = nextIdx;
      }
    }

    slideAnimFrame = requestAnimationFrame(step);
  }

  function animateSlideSnapBack(fromOffset) {
    stopSlideAnim();
    const startOffset = fromOffset;
    const startY = y;
    const startTime = performance.now();
    const animDur = 210;
    isSlideAnimating = true;

    function step(now) {
      const p = Math.min((now - startTime) / animDur, 1);
      const ease = 1 - Math.pow(1 - p, 3);
      slideOffset = startOffset * (1 - ease);
      y = startY * (1 - ease);

      if (p < 1) {
        slideAnimFrame = requestAnimationFrame(step);
      } else {
        slideOffset = 0;
        y = 0;
        slideAnimFrame = null;
        isSlideAnimating = false;
      }
    }

    slideAnimFrame = requestAnimationFrame(step);
  }

  function getPointerPair() {
    const pts = Array.from(activePointers.values());
    if (pts.length < 2) return null;
    const [a, b] = pts;
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    return { dist, midX, midY };
  }

  function handlePointerDown(e) {
    if (isClosing || heroPhase !== "idle") return;
    if (
      e.target.closest(".center-play-btn") ||
      e.target.closest(".nav-btn") ||
      e.target.closest(".viewer-header") ||
      e.target.closest(".viewer-info-panel")
    ) {
      return;
    }
    stopAnim();
    if (isSlideAnimating) {
      stopSlideAnim();
    }
    if (!e.target.closest(".tap-zone")) {
      try {
        e.currentTarget?.setPointerCapture?.(e.pointerId);
      } catch {}
    }
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 1) {
      isDragging = true;
      dragAxis = null;
      wasGestureMoved = false;
      pointerDownX = e.clientX;
      pointerDownY = e.clientY;
      dragStartX = e.clientX - (scale <= 1.02 ? slideOffset : x);
      dragStartY = e.clientY - y;
    } else if (activePointers.size === 2) {
      wasGestureMoved = true;
      dragAxis = null;
      slideOffset = 0;
      clearTimeout(pressTimer);
      playbackRate = basePlaybackRate;
      const pair = getPointerPair();
      if (pair) {
        pinchStartDist = Math.max(pair.dist, 1);
        pinchStartScale = scale;
        pinchStartMidX = pair.midX;
        pinchStartMidY = pair.midY;
        pinchOriginX = x;
        pinchOriginY = y;
      }
    }
  }

  function handlePointerMove(e) {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 2) {
      const pair = getPointerPair();
      if (!pair) return;
      const ratio = pair.dist / pinchStartDist;
      scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, pinchStartScale * ratio));
      x = pinchOriginX + (pair.midX - pinchStartMidX);
      y = pinchOriginY + (pair.midY - pinchStartMidY);
      return;
    }

    if (!isDragging || activePointers.size !== 1) return;

    const dx = e.clientX - pointerDownX;
    const dy = e.clientY - pointerDownY;
    const movedDist = Math.hypot(dx, dy);
    if (movedDist > 6) {
      wasGestureMoved = true;
      clearTimeout(pressTimer);
      playbackRate = basePlaybackRate;
      if (!dragAxis && scale <= 1.02) {
        dragAxis = (allMedia.length > 1 && Math.abs(dx) > Math.abs(dy) * 1.1) ? "x" : "y";
      }
    }

    if (scale <= 1.02) {
      if (dragAxis === "x" && allMedia.length > 1) {
        let rawOffset = e.clientX - dragStartX;
        if ((currentIndex === 0 && rawOffset > 0) || (currentIndex >= allMedia.length - 1 && rawOffset < 0)) {
          rawOffset *= 0.28;
        }
        slideOffset = rawOffset;
        x = 0;
        y = 0;
      } else if (dragAxis === "y") {
        slideOffset = 0;
        x = 0;
        y = e.clientY - dragStartY;
      } else {
        slideOffset = 0;
        x = 0;
        y = 0;
      }
    } else {
      x = e.clientX - dragStartX;
      y = e.clientY - dragStartY;
    }
  }

  function handlePointerUp(e) {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.delete(e.pointerId);

    if (activePointers.size === 1) {
      const remaining = Array.from(activePointers.values())[0];
      dragStartX = remaining.x - (scale <= 1.02 ? slideOffset : x);
      dragStartY = remaining.y - y;
      return;
    }

    if (activePointers.size === 0) {
      isDragging = false;

      if (!wasGestureMoved && currentMedia?._type === "PHOTO") {
        const now = Date.now();
        const tapDist = Math.hypot(e.clientX - lastPhotoTapX, e.clientY - lastPhotoTapY);
        if (now - lastPhotoTapTime < 300 && tapDist < 40) {
          if (scale > 1.05) {
            animateTo(0, 0, 1);
          } else {
            animateTo(0, 0, 2.5);
          }
          lastPhotoTapTime = 0;
          return;
        }
        lastPhotoTapTime = now;
        lastPhotoTapX = e.clientX;
        lastPhotoTapY = e.clientY;
      }

      if (wasGestureMoved) {
        checkDismiss();
      }
      dragAxis = null;
    }
  }

  function animateTo(targetX, targetY, targetScale = scale) {
    stopAnim();
    const startX = x;
    const startY = y;
    const startScale = scale;
    const animDuration = 220;
    const start = performance.now();

    function frame(t) {
      const p = Math.min((t - start) / animDuration, 1);
      const ease = 1 - Math.pow(1 - p, 3);
      x = startX + (targetX - startX) * ease;
      y = startY + (targetY - startY) * ease;
      scale = startScale + (targetScale - startScale) * ease;

      if (p < 1) {
        animFrameId = requestAnimationFrame(frame);
      } else {
        animFrameId = null;
      }
    }

    animFrameId = requestAnimationFrame(frame);
  }

  function animateBack() {
    if (!movable) {
      animateTo(0, 0, scale);
      return;
    }
    const contentWidth = movable.offsetWidth * scale;
    const contentHeight = movable.offsetHeight * scale;

    const maxX = Math.max((contentWidth - window.innerWidth) / 2, 0);
    const maxY = Math.max((contentHeight - window.innerHeight) / 2, 0);

    const targetX = scale <= 1 ? 0 : Math.max(-maxX, Math.min(x, maxX));
    const targetY = scale <= 1 ? 0 : Math.max(-maxY, Math.min(y, maxY));

    animateTo(targetX, targetY, scale);
  }

  function checkDismiss() {
    if (scale <= 1.02) {
      if (dragAxis === "x" || Math.abs(slideOffset) > Math.abs(y)) {
        const threshold = Math.min(window.innerWidth * 0.18, 95);
        if (slideOffset < -threshold && currentIndex < allMedia.length - 1) {
          animateSlideTransition(1, slideOffset);
          return;
        } else if (slideOffset > threshold && currentIndex > 0) {
          animateSlideTransition(-1, slideOffset);
          return;
        }
        animateSlideSnapBack(slideOffset);
        return;
      }

      const dismissY = window.innerHeight * 0.16;
      if (Math.abs(y) > dismissY) {
        requestClose();
      } else {
        slideOffset = 0;
        animateTo(0, 0, 1);
      }
      return;
    }

    animateBack();
  }

  async function loadMediaUrl(media) {
    if (!media) return null;
    let effective = media.baseUrl;
    if (!effective && media.isEncryptedMedia) {
      effective = await ensureEncryptedMediaUrl(media);
    }
    if (!effective) return null;
    const stableKey = buildStableMediaKey(media, media?._type === "VIDEO" ? "vthumb" : "photo");
    const res = await getAssetUrl(effective, null, stableKey);
    const key = getMediaKey(media);
    if (res && key && !resolvedMediaMap[key]) {
      resolvedMediaMap = { ...resolvedMediaMap, [key]: res };
    }
    return res;
  }

  let isDownloadingMedia = false;

  async function downloadCurrentMedia(targetMedia = currentMedia) {
    if (isDownloadingMedia || !targetMedia) return;
    isDownloadingMedia = true;
    try {
      const { downloadRemoteFile } = await import("$lib/utils/fileTransfer");
      if (targetMedia.isEncryptedMedia || (targetMedia._type === "PHOTO" && targetMedia.baseUrl) || (targetMedia._type === "VIDEO" && !targetMedia.videoId && targetMedia.baseUrl)) {
        if (!targetMedia.baseUrl && !targetMedia.localPath) {
          await ensureEncryptedMediaUrl(targetMedia);
        }
        const defaultName = targetMedia.name || (targetMedia._type === "PHOTO" ? `photo_${Date.now()}.jpg` : `video_${Date.now()}.mp4`);
        const target = targetMedia.localPath || targetMedia.baseUrl;
        if (target) {
          await downloadRemoteFile({
            url: target,
            defaultName,
            filters: targetMedia._type === "PHOTO"
              ? [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] }]
              : [{ name: "Videos", extensions: ["mp4", "webm", "mov"] }],
          });
        }
        return;
      }
      if (targetMedia._type === "PHOTO") {
        const url = targetMedia.baseUrl;
        if (!url) return;
        await downloadRemoteFile({
          url,
          defaultName: targetMedia.name || `photo_${Date.now()}.jpg`,
          filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] }],
        });
      } else if (targetMedia._type === "VIDEO") {
        let videoUrl = videoCache[targetMedia.videoId] || targetMedia.baseUrl;
        if (!videoUrl && targetMedia.videoId) {
          const targetChatId = targetMedia?.chatId || chatId;
          const targetToken = targetMedia?.videoToken || targetMedia?.token || null;
          const response = await $API.getVideoById(
            targetChatId,
            targetMedia.messageId,
            targetMedia.videoId,
            targetToken,
          );
          const qualityPriority = ["MP4_1080", "MP4_720", "MP4_480", "MP4_360", "MP4_240", "MP4_144", "EXTERNAL", "url", "baseUrl", "fileUrl"];
          for (const quality of qualityPriority) {
            if (response && response[quality]) {
              videoUrl = response[quality];
              break;
            }
          }
          if (!videoUrl && response?.HLS) videoUrl = response.HLS;
          if (!videoUrl && response && typeof response === "object") {
            videoUrl = Object.values(response).find(
              (v) => typeof v === "string" && (v.startsWith("http://") || v.startsWith("https://")) && !v.endsWith(".jpg") && !v.endsWith(".png") && !v.endsWith(".webp")
            ) || null;
          }
        } else if (videoUrl && isProxiedMediaUrl(videoUrl)) {
          videoUrl = unwrapProxiedMediaUrl(videoUrl);
        }
        if (!videoUrl) return;
        await downloadRemoteFile({
          url: videoUrl,
          defaultName: targetMedia.name || `video_${Date.now()}.mp4`,
          filters: [{ name: "Videos", extensions: ["mp4", "webm", "mov"] }],
        });
      }
    } catch (e) {
      console.error("Media download error:", e);
    } finally {
      isDownloadingMedia = false;
    }
  }

  async function openCurrentPhotoEditor() {
    const media = currentMedia;
    if (!media || media._type !== "PHOTO") return;
    const key = getMediaKey(media);
    const src = resolvedMediaMap[key] || (await loadMediaUrl(media));
    if (!src) return;
    openStoryComposer({
      attach: {
        path: media.localPath || src,
        localPath: media.localPath || "",
        baseUrl: src,
        url: src,
        type: "PHOTO",
        _type: "PHOTO",
        mime: media.mime || "image/jpeg",
        name: media.name || "photo.jpg",
      },
      disableVideoSwitch: true,
      onSave: async ({ path, isVideo }) => {
        if (!path || !key) return;
        if (typeof onEditAndReply === "function") {
          onEditAndReply(media, { path, isVideo });
          return;
        }
        if (typeof onUpdateUnsentMedia === "function") {
          onUpdateUnsentMedia(media, { path, isVideo });
        }
        const nextUrl = getProxiedMediaUrl(path) || path;
        const nextType = isVideo ? "VIDEO" : "PHOTO";
        resolvedMediaMap = { ...resolvedMediaMap, [key]: nextUrl };
        allMedia = allMedia.map((item) =>
          getMediaKey(item) === key
            ? { ...item, localPath: path, baseUrl: nextUrl, _type: nextType }
            : item
        );
        if (currentMedia && getMediaKey(currentMedia) === key) {
          currentMedia = {
            ...currentMedia,
            localPath: path,
            baseUrl: nextUrl,
            _type: nextType,
          };
        }
      },
    });
  }

  function handleForward() {
    if (!currentMedia) return;
    if (typeof onForward === "function") {
      onForward(currentMedia);
    }
  }

  function handleGoToMessage() {
    if (!currentMedia?.messageId) return;
    if (typeof onGoToMessage === "function") {
      onGoToMessage(currentMedia);
    }
  }

  async function handleShare() {
    const media = currentMedia;
    if (!media) return;
    const key = getMediaKey(media);
    const resolvedUrl =
      media._type === "VIDEO"
        ? (videoCache[media.videoId] || resolvedMediaMap[key] || getProxiedMediaUrl(media.localPath || media.baseUrl))
        : (resolvedMediaMap[key] || (await loadMediaUrl(media)) || getProxiedMediaUrl(media.localPath || media.baseUrl));

    if (typeof navigator !== "undefined" && navigator.share && resolvedUrl) {
      try {
        const res = await fetch(resolvedUrl);
        if (res.ok) {
          const blob = await res.blob();
          const fallbackName = media._type === "VIDEO" ? "video.mp4" : "photo.jpg";
          const file = new File([blob], media.name || fallbackName, {
            type: blob.type || (media._type === "VIDEO" ? "video/mp4" : "image/jpeg"),
          });
          if (navigator.canShare?.({ files: [file] })) {
            await navigator.share({ files: [file] });
            return;
          }
        }
      } catch (e) {
        if (e?.name === "AbortError") return;
      }
      if (resolvedUrl.startsWith("http")) {
        try {
          await navigator.share({ url: resolvedUrl });
          return;
        } catch (e) {
          if (e?.name === "AbortError") return;
        }
      }
    }

    await downloadCurrentMedia(media);
  }

  function handlePointerCancelAll() {
    handlePressEnd();
    if (activePointers.size === 0 && !isDragging) return;
    activePointers.clear();
    isDragging = false;
    if (wasGestureMoved) {
      checkDismiss();
    }
    dragAxis = null;
  }

  function openMoreMenu(e) {
    const rect = e?.currentTarget?.getBoundingClientRect?.();
    const vw = typeof window !== "undefined" ? window.innerWidth : 360;
    const x = rect ? Math.max(12, Math.min(rect.right - 210, vw - 216)) : vw - 216;
    const y = rect ? rect.bottom + 6 : 62;
    openDropout(
      MediaViewerMoreMenu,
      {
        mediaType: currentMedia?._type,
        hasMessageId: Boolean(currentMedia?.messageId),
        canGoToMessage: typeof onGoToMessage === "function",
        canForward: typeof onForward === "function",
        onShare: handleShare,
        onGoToMessage: handleGoToMessage,
        onForward: handleForward,
      },
      {
        coords: { x, y },
        dimOpacity: 0.15,
      }
    );
  }

  function handleKeydown(e) {
    const stack = get(layerStack);
    const top = stack[stack.length - 1];
    if (top && top.type !== "viewer") return;
    if (e.key === "Escape") {
      requestClose();
    } else if (e.key === "ArrowLeft" && currentIndex > 0) {
      animateSlideTransition(-1, 0);
    } else if (e.key === "ArrowRight" && currentIndex < allMedia.length - 1) {
      animateSlideTransition(1, 0);
    }
  }
</script>

<svelte:window
  on:keydown={handleKeydown}
  on:pointerup={handlePointerUp}
  on:pointercancel={handlePointerUp}
  on:blur={handlePointerCancelAll}
  bind:innerWidth={windowWidth}
  bind:innerHeight={windowHeight}
/>

<div
  class="media-viewer-overlay"
  style="background: rgba(var(--viewer-bg-rgb), {effectiveBackdropOpacity}); {heroOverlayClipStyle}"
  on:click|self={() => requestClose()}
>
  <div class="viewer-header" style="opacity: {effectiveUiOpacity};">
    <div class="header-left">
      <button class="viewer-icon-btn back" on:click={() => requestClose()} title="Назад" aria-label="Назад">
        <img src="/icons/arrow-left.svg" alt="" width="22" height="22" />
      </button>
    </div>

    <div class="header-actions">
      <button
        class="viewer-icon-btn download"
        on:click|stopPropagation={downloadCurrentMedia}
        title={currentMedia?._type === "PHOTO" ? "Скачать фото" : "Скачать видео"}
        aria-label="Скачать"
        disabled={isDownloadingMedia}
      >
        <img src="/icons/download.svg" alt="" width="22" height="22" />
      </button>

      {#if currentMedia?._type === "PHOTO"}
        <button
          class="viewer-icon-btn edit"
          on:click|stopPropagation={openCurrentPhotoEditor}
          title="Редактировать"
          aria-label="Редактировать"
        >
          <img src="/icons/edit.svg" alt="" width="20" height="20" />
        </button>
      {/if}

      <button
        class="viewer-icon-btn more"
        on:click|stopPropagation={openMoreMenu}
        title="Ещё"
        aria-label="Ещё"
      >
        <img src="/icons/more-vertical.svg" alt="" width="22" height="22" />
      </button>
    </div>
  </div>

  {#if allMedia.length > 1}
    <div class="counter-bubble" style="opacity: {effectiveUiOpacity};">
      {currentIndex + 1} из {allMedia.length}
    </div>
  {/if}

  <div class="viewer-content" on:mousemove={resetControlsTimeout}>
    <button
      class="nav-btn prev"
      class:hidden={currentIndex === 0 || effectiveUiOpacity < 0.2}
      style="opacity: {currentIndex === 0 ? 0 : effectiveUiOpacity};"
      on:click|stopPropagation={() => animateSlideTransition(-1, 0)}
    >
      <svg viewBox="0 0 24 24"
        ><path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z" /></svg
      >
    </button>

    <div
      on:wheel|nonpassive={handleWheel}
      on:pointerdown={handlePointerDown}
      on:pointermove={handlePointerMove}
      on:pointerup={handlePointerUp}
      on:pointercancel={handlePointerUp}
      bind:this={movable}
      bind:clientWidth={stageW}
      bind:clientHeight={stageH}
      class="media-container"
    >
      {#if prevMedia && (slideOffset > 0 || isSlideAnimating) && heroPhase === "idle"}
        {@const prevSrc = resolvedMediaMap[getMediaKey(prevMedia)]}
        {#if prevSrc}
          <img
            class="adjacent-slide"
            style="transform: translate3d(calc(-50% - {windowWidth}px + {slideOffset}px), -50%, 0) scale(1);"
            src={prevSrc}
            alt=""
            draggable="false"
          />
        {/if}
      {/if}

      {#key currentIndex}
        {#if currentMedia._type === "PHOTO"}
          {@const cachedPhoto = resolvedMediaMap[getMediaKey(currentMedia)]}
          {#if cachedPhoto}
            <img
              bind:this={mainMediaEl}
              style={heroPhase !== "idle" ? heroStyle : `transform: ${transformStyle};`}
              src={cachedPhoto}
              alt=""
              draggable="false"
            />
          {:else}
            {#await loadMediaUrl(currentMedia)}
              <div class="media-shimmer" style="width: min(80vw, 600px); height: min(70vh, 500px); border-radius: 12px;"></div>
            {:then url}
              {#if url}
                <img
                  bind:this={mainMediaEl}
                  style={heroPhase !== "idle" ? heroStyle : `transform: ${transformStyle};`}
                  src={url}
                  alt=""
                  draggable="false"
                />
              {:else}
                <div class="media-shimmer" style="width: min(80vw, 600px); height: min(70vh, 500px); border-radius: 12px;"></div>
              {/if}
            {/await}
          {/if}
        {:else if currentMedia._type === "VIDEO"}
          <div
            class="tg-video-wrapper"
            on:pointerdown={handlePressStart}
            on:pointerup={handlePressEnd}
            on:pointercancel={handlePressEnd}
          >
            <FittedVideo
              src={effectiveVideoSrc || ""}
              poster={resolvedPoster || currentMedia.thumbnail || ""}
              bind:videoElement
              bind:mainMediaEl
              autoplay={Boolean(effectiveVideoSrc)}
              muted={isMuted}
              {loop}
              bind:paused
              bind:currentTime
              bind:duration
              bind:playbackRate
              mediaStyle="{fittedVideoSizeStyle} {heroPhase !== 'idle' ? heroStyle : `transform: ${transformStyle};`}"
              on:posterload={() => { videoMetaVersion++; }}
              on:loadedmetadata={(e) => handleSync(e.detail)}
              on:loadeddata={() => handleCanPlay()}
              on:durationchange={(e) => handleSync(e.detail)}
              on:canplay={() => handleCanPlay()}
              on:ended={handleVideoEnded}
              on:error={(ev) => {
                const e = ev.detail;
                if (!retriedVideoError) {
                  retriedVideoError = true;
                  if (currentMedia?.isEncryptedMedia && currentMedia?.localPath) {
                    currentMedia.localPath = null;
                    currentMedia.baseUrl = null;
                    encryptedVideoSrc = null;
                    resolveEncryptedVideo(currentMedia);
                    return;
                  }
                  if (currentMedia?.videoId && videoCache[currentMedia.videoId]) {
                    const nextCache = { ...videoCache };
                    delete nextCache[currentMedia.videoId];
                    videoCache = nextCache;
                    loadVideo(currentMedia.videoId);
                    return;
                  }
                }
                videoHasError = true;
                console.error("[MediaViewer] Video element error:", e?.target?.error, "src:", effectiveVideoSrc);
              }}
            />

            {#if effectiveVideoSrc}

              <div class="tap-zones" style={heroPhase !== "idle" ? "display: none;" : `transform: ${transformStyle};`}>
                <div
                  class="tap-zone left"
                  on:click|stopPropagation={() => handleVideoTouch("left")}
                ></div>
                <div
                  class="tap-zone right"
                  on:click|stopPropagation={() => handleVideoTouch("right")}
                ></div>
              </div>

              {#if playbackRate === 2 && !paused}
                <div class="speed-badge" transition:fade>2x Ускорение</div>
              {/if}

              {#if showSkipIcon === "left"}
                <div class="skip-anim left" in:scaleTransition out:fade>
                  <svg viewBox="0 0 24 24"
                    ><path
                      d="M11 18V6l-8.5 6L11 18zm.5-6l8.5 6V6l-8.5 6z"
                    /></svg
                  >
                  <span>-5 сек</span>
                </div>
              {:else if showSkipIcon === "right"}
                <div class="skip-anim right" in:scaleTransition out:fade>
                  <svg viewBox="0 0 24 24"
                    ><path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z" /></svg
                  >
                  <span>+5 сек</span>
                </div>
              {/if}

              {#if (showControls || paused) && heroPhase === "idle"}
                <button
                  type="button"
                  class="center-play-btn"
                  style="opacity: {effectiveUiOpacity};"
                  on:click|stopPropagation={togglePlay}
                  on:pointerdown|stopPropagation
                  on:pointerup|stopPropagation
                  aria-label={paused ? "Воспроизвести" : "Пауза"}
                >
                  {#if paused}
                    <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                  {:else}
                    <svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" /></svg>
                  {/if}
                </button>
              {/if}
            {:else if currentMedia.videoId}
              <div
                class="play-overlay"
                style="opacity: {effectiveUiOpacity};"
                on:click|stopPropagation={() => loadVideo(currentMedia.videoId)}
              >
                {#if isLoading}
                  <div class="loader"></div>
                {:else}
                  <div class="play-button">
                    <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                  </div>
                {/if}
              </div>
            {:else if currentMedia.isEncryptedMedia}
              <div class="play-overlay">
                <div class="loader"></div>
              </div>
            {/if}
          </div>
        {/if}
      {/key}

      {#if nextMedia && (slideOffset < 0 || isSlideAnimating) && heroPhase === "idle"}
        {@const nextSrc = resolvedMediaMap[getMediaKey(nextMedia)]}
        {#if nextSrc}
          <img
            class="adjacent-slide"
            style="transform: translate3d(calc(-50% + {windowWidth}px + {slideOffset}px), -50%, 0) scale(1);"
            src={nextSrc}
            alt=""
            draggable="false"
          />
        {/if}
      {/if}
    </div>

    <button
      class="nav-btn next"
      class:hidden={currentIndex === allMedia.length - 1 || effectiveUiOpacity < 0.2}
      style="opacity: {currentIndex === allMedia.length - 1 ? 0 : effectiveUiOpacity};"
      on:click|stopPropagation={() => animateSlideTransition(1, 0)}
    >
      <svg viewBox="0 0 24 24"
        ><path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" /></svg
      >
    </button>
  </div>

  {#if (currentMedia?._type === "PHOTO" || currentMedia?._type === "VIDEO") && (currentMedia?._type !== "VIDEO" || showControls || paused)}
    <button
      type="button"
      class="viewer-rotate-fab"
      style="opacity: {effectiveUiOpacity}; bottom: calc({infoPanelHeight > 0 ? infoPanelHeight + 12 : (currentMedia?._type === 'VIDEO' ? 116 : 74)}px + var(--safe-bottom, 0px));"
      on:click|stopPropagation={() => { rotationDeg = (rotationDeg + 90) % 360; }}
      title="Повернуть"
      aria-label="Повернуть"
    >
      <img src="/icons/rotate-screen.svg" alt="" width="24" height="24" />
    </button>
  {/if}

  {#if (currentMedia?._type === "VIDEO" && (showControls || paused)) || (currentMedia?._type !== "VIDEO" && (currentSenderName || currentMedia?.time || currentMedia?.text || currentMedia?.caption))}
    {@const seekPercent = duration > 0 ? Math.max(0, Math.min(100, ((isSeeking ? seekValue : currentTime) / duration) * 100)) : 0}
    <div
      class="viewer-info-panel"
      bind:clientHeight={infoPanelHeight}
      style="opacity: {effectiveUiOpacity};"
      on:click|stopPropagation
      on:pointerdown|stopPropagation
      on:pointermove|stopPropagation
      on:pointerup|stopPropagation
      on:mousedown|stopPropagation
      on:touchstart|stopPropagation
      on:touchmove|stopPropagation
      on:touchend|stopPropagation
    >
      {#if currentMedia?.text || currentMedia?.caption}
        <div class="viewer-caption">{currentMedia.text || currentMedia.caption}</div>
      {/if}

      {#if currentMedia?._type === "VIDEO"}
        <div class="viewer-video-seek">
          <div class="viewer-seek-times">
            <span class="seek-time-text">{formatTime(isSeeking ? seekValue : currentTime)}</span>
            <span class="seek-time-text">{formatTime(duration)}</span>
          </div>
          <input
            type="range"
            min="0"
            max={duration > 0 ? duration : 0.1}
            step="any"
            value={isSeeking ? seekValue : currentTime}
            on:pointerdown={handleSeekStart}
            on:input={handleSeekInput}
            on:change={handleSeekChange}
            class="viewer-seek-bar"
            style="--seek-progress: {seekPercent}%;"
            aria-label="Перемотка видео"
          />
        </div>
      {/if}

      <div class="viewer-info-row">
        <div class="viewer-info-left">
          {#if currentMedia?._type === "VIDEO"}
            <button
              type="button"
              class="viewer-panel-btn"
              on:click|stopPropagation={toggleMute}
              title={isMuted ? "Включить звук" : "Выключить звук"}
              aria-label={isMuted ? "Включить звук" : "Выключить звук"}
            >
              <img
                src={isMuted ? "/icons/stories/sound-off.svg" : "/icons/stories/sound-on.svg"}
                alt=""
                width="24"
                height="24"
              />
            </button>
            <button
              type="button"
              class="viewer-panel-btn settings-speed-btn"
              on:click|stopPropagation={openPlaybackSettings}
              title="Настройки воспроизведения"
              aria-label="Настройки воспроизведения"
            >
              <img src="/icons/settings.svg" alt="" width="24" height="24" />
              {#if Math.abs(basePlaybackRate - 1) >= 0.01}
                <span class="speed-chip">{formatSpeedChip(basePlaybackRate)}</span>
              {/if}
            </button>
          {/if}
        </div>

        <div class="viewer-info-meta">
          {#if currentSenderName}
            <span class="sender-name">{currentSenderName}</span>
          {/if}
          {#if currentMedia?.time}
            <span class="media-date">{formatMediaDate(currentMedia.time)}</span>
          {/if}
        </div>

        <div class="viewer-info-actions">
          <button
            type="button"
            class="viewer-panel-btn forward"
            on:click|stopPropagation={handleForward}
            title="Переслать"
            aria-label="Переслать"
          >
            <img src="/icons/forward.svg" alt="" width="24" height="24" />
          </button>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .media-viewer-overlay {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100dvh;
    background: var(--viewer-bg);
    z-index: var(--z-viewer);
    display: flex;
    flex-direction: column;
    user-select: none;
    -webkit-user-select: none;
    touch-action: none;
    overscroll-behavior: none;
    transition: background-color 220ms ease;
  }

  .viewer-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    height: calc(var(--viewer-header-height) + var(--safe-top, 0px));
    padding: var(--safe-top, 0px) calc(12px + var(--safe-right, 0px)) 0 calc(12px + var(--safe-left, 0px));
    box-sizing: border-box;
    background: var(--viewer-bar-bg);
    color: var(--viewer-text);
    z-index: var(--z-header);
    transition: opacity 200ms ease;
    gap: 12px;
    flex-shrink: 0;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .counter-bubble {
    position: fixed;
    top: calc(var(--viewer-header-height) + var(--safe-top, 0px) + 8px);
    left: 50%;
    transform: translateX(-50%);
    background: var(--viewer-pill-bg);
    color: var(--viewer-text);
    padding: 4px 10px;
    border-radius: 999px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 600;
    line-height: 1.2;
    white-space: nowrap;
    flex-shrink: 0;
    z-index: var(--z-header);
    pointer-events: none;
    transition: opacity 200ms ease;
  }

  .sender-name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--viewer-text);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    line-height: 1.25;
  }

  .media-date {
    font-size: var(--font-size-caption-dynamic, 12px);
    line-height: 1.25;
    color: var(--viewer-text-muted);
    white-space: nowrap;
  }

  .viewer-info-panel {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 9px calc(0px + var(--safe-right, 0px)) calc(9px + var(--safe-bottom, 0px)) calc(0px + var(--safe-left, 0px));
    background: var(--viewer-bar-bg);
    color: var(--viewer-text);
    z-index: var(--z-header);
    display: flex;
    flex-direction: column;
    gap: 0;
    transition: opacity 200ms ease;
    pointer-events: auto;
  }

  .viewer-caption {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    line-height: 1.35;
    color: var(--viewer-text);
    max-height: 96px;
    overflow-y: auto;
    word-break: break-word;
    text-align: center;
    padding: 0 14px 8px;
  }

  .viewer-video-seek {
    padding: 0 12px;
    margin-bottom: 9px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .viewer-seek-times {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .seek-time-text {
    font-size: var(--font-size-caption-dynamic, 12px);
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
    color: var(--viewer-text);
  }

  .viewer-seek-bar {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 3px;
    border-radius: 2px;
    outline: none;
    cursor: pointer;
    margin: 2px 0;
    background: linear-gradient(
      to right,
      var(--accent-primary, #3b82f6) 0%,
      var(--accent-primary, #3b82f6) var(--seek-progress, 0%),
      rgba(255, 255, 255, 0.25) var(--seek-progress, 0%),
      rgba(255, 255, 255, 0.25) 100%
    );
  }

  .viewer-seek-bar::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 4px;
    height: 12px;
    border-radius: 100px;
    background: rgba(255, 255, 255, 0.88);
    cursor: pointer;
  }

  .viewer-seek-bar::-moz-range-thumb {
    width: 4px;
    height: 12px;
    border: none;
    border-radius: 100px;
    background: rgba(255, 255, 255, 0.88);
    cursor: pointer;
  }

  .viewer-info-row {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 4px;
    padding: 0 4px;
    min-height: 40px;
  }

  .viewer-info-left {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 4px;
    min-width: 0;
  }

  .viewer-info-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    min-width: 0;
  }

  .viewer-panel-btn {
    position: relative;
    width: 40px;
    height: 40px;
    padding: 8px;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--viewer-text);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color 0.15s ease, transform 0.1s ease;
  }

  .viewer-panel-btn:hover {
    background: rgba(255, 255, 255, 0.1);
  }

  .viewer-panel-btn:active {
    transform: scale(0.92);
  }

  .viewer-panel-btn img {
    display: block;
    pointer-events: none;
  }

  .speed-chip {
    position: absolute;
    right: 2px;
    top: 2px;
    padding: 1px 4px;
    border-radius: 999px;
    background: var(--accent-primary, #3b82f6);
    color: #fff;
    font-size: 9px;
    font-weight: 700;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }

  .viewer-info-meta {
    min-width: 0;
    max-width: 46vw;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    text-align: center;
  }

  .viewer-content {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 34px 0 64px;
    box-sizing: border-box;
    position: relative;
    touch-action: none;
    overflow: hidden;
  }

  .media-container {
    flex: 1;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: center;
    touch-action: none;
    position: relative;
  }

  .media-container :global(img),
  .media-container :global(.video-player),
  .media-container :global(.video-preview) {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate3d(-50%, -50%, 0) scale(1);
    width: auto;
    height: auto;
    object-fit: contain;
    max-width: 100vw;
    max-height: 100%;
    will-change: transform, clip-path, border-radius, opacity;
    touch-action: none;
    -webkit-user-drag: none;
    user-select: none;
  }

  .viewer-rotate-fab {
    position: fixed;
    right: calc(12px + var(--safe-right, 0px));
    bottom: calc(74px + var(--safe-bottom, 0px));
    width: 52px;
    height: 52px;
    border-radius: 50%;
    border: none;
    background: var(--viewer-control-bg);
    color: var(--viewer-text);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    z-index: var(--z-floating);
    transition: background 0.15s ease, transform 0.12s ease, opacity 200ms ease;
  }
  .viewer-rotate-fab:hover {
    background: var(--viewer-control-hover);
  }
  .viewer-rotate-fab:active {
    transform: scale(0.93);
  }
  .viewer-rotate-fab img {
    display: block;
    pointer-events: none;
  }

  .adjacent-slide {
    pointer-events: none;
    opacity: 1;
  }

  .nav-btn {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 48px;
    height: 48px;
    border-radius: 50%;
    background: var(--viewer-control-bg);
    border: 1px solid var(--viewer-control-border);
    color: var(--viewer-text);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 0.2s, opacity 0.2s, transform 0.15s;
    flex-shrink: 0;
    margin: 0;
    z-index: var(--z-floating);
  }
  .nav-btn.prev {
    left: 14px;
  }
  .nav-btn.next {
    right: 14px;
  }
  .nav-btn:hover {
    background: var(--viewer-control-hover);
  }
  .nav-btn:active {
    transform: translateY(-50%) scale(0.93);
  }
  @media (max-width: 768px) {
    .nav-btn {
      display: none;
    }
  }
  .nav-btn svg {
    width: 28px;
    height: 28px;
    fill: currentColor;
  }
  .nav-btn.hidden {
    opacity: 0 !important;
    pointer-events: none;
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .viewer-icon-btn {
    width: 40px;
    height: 40px;
    background: none;
    border: none;
    color: var(--viewer-text);
    cursor: pointer;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    transition: background 0.15s, opacity 0.15s;
  }
  .viewer-icon-btn:hover {
    background: var(--viewer-control-hover);
  }
  .viewer-icon-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .viewer-icon-btn img {
    display: block;
    pointer-events: none;
  }

  .media-shimmer {
    background: linear-gradient(
      90deg,
      var(--viewer-shimmer-base) 0%,
      var(--viewer-shimmer-mid) 35%,
      var(--viewer-shimmer-accent) 50%,
      var(--viewer-shimmer-mid) 65%,
      var(--viewer-shimmer-base) 100%
    );
    background-size: 200% 100%;
    animation: shimmer 1.6s infinite linear;
    max-width: 100vw;
    max-height: calc(100dvh - var(--viewer-header-height) - 72px);
  }

  @keyframes shimmer {
    0% {
      background-position: 200% 0;
    }
    100% {
      background-position: -200% 0;
    }
  }

  .play-overlay {
    position: absolute;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .play-button {
    width: 80px;
    height: 80px;
    background: var(--viewer-control-bg);
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--viewer-text);
    transition: transform 0.2s;
  }
  .play-button svg {
    width: 40px;
    height: 40px;
    fill: currentColor;
    margin-left: 5px;
  }
  .loader {
    width: 50px;
    height: 50px;
    border: 3px solid var(--viewer-text-muted);
    border-radius: 50%;
    border-top-color: var(--viewer-text);
    animation: spin 1s ease-in-out infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .tg-video-wrapper {
    position: relative;
    width: 100%;
    height: 100%;
    cursor: pointer;
  }

  .media-container :global(.video-preview) {
    z-index: 1;
  }

  .media-container :global(.video-player) {
    z-index: 2;
    display: block;
    background: transparent;
    opacity: 1;
  }

  .center-play-btn {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 56px;
    height: 56px;
    border-radius: 50%;
    border: none;
    background: rgba(0, 0, 0, 0.55);
    color: #fff;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    z-index: var(--z-header);
    transition: opacity 0.2s ease, transform 0.15s ease, background-color 0.15s ease;
  }
  .center-play-btn:hover {
    background: rgba(0, 0, 0, 0.72);
  }
  .center-play-btn:active {
    transform: translate(-50%, -50%) scale(0.92);
  }
  .center-play-btn svg {
    width: 28px;
    height: 28px;
    fill: currentColor;
  }

  .tap-zones {
    position: absolute;
    inset: 0;
    display: flex;
    z-index: var(--z-chat);
  }
  .tap-zone {
    flex: 1;
    height: 100%;
  }

  .skip-anim {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    background: var(--viewer-control-bg);
    border-radius: 50%;
    width: 70px;
    height: 70px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: var(--viewer-text);
    z-index: var(--z-chat);
    pointer-events: none;
  }
  .skip-anim.left {
    left: 15%;
  }
  .skip-anim.right {
    right: 15%;
  }
  .skip-anim svg {
    width: 26px;
    fill: currentColor;
  }
  .skip-anim span {
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 600;
  }

  .speed-badge {
    position: absolute;
    top: 15px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--viewer-control-bg);
    color: var(--viewer-text);
    padding: 4px 10px;
    border-radius: 12px;
    font-size: var(--font-size-caption-dynamic, 12px);
    z-index: var(--z-chat);
    pointer-events: none;
  }

  @media (hover: none), (max-width: 768px) {
    .nav-btn {
      display: none;
    }
  }
</style>
