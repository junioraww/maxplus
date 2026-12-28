<script>
  import { onMount, onDestroy } from "svelte";
  import { get } from "svelte/store";
  import { fade, slide } from "svelte/transition";
  import {
    activeStoryViewer,
    closeStoriesViewer,
    fetchStoriesForOwner,
    markStoryAsRead,
    removeStoryLocally,
    updateStoryPreviewFromPush,
    updateStoryReactionLocally,
    updateStorySettingsLocally,
    toggleHideStoryOwner,
    toggleStoryAudienceQueued,
    sendStoryReactionQueued,
    isStoryOwnerHidden,
    hiddenStoryOwners,
    sortedStoriesFeed,
    getStoryPreviewForUser,
    lastViewedStories
  } from "$lib/stores/stories";
  import API, { currentUser } from "$lib/stores/api";
  import { showConfirm, openProfile } from "$lib/stores/session";
  import { reactionEmojis, reactionAnimojiIds, ensureReactionsLoaded, getEmojiForAnimojiId } from "$lib/stores/reactions";
  import { openDropout, openSheet, openDialog, layerStack } from "$lib/services/layerManager";
  import StoryViewerMenu from "./StoryViewerMenu.svelte";
  import StoryStatsSheet from "./StoryStatsSheet.svelte";
  import ComplaintModal from "$components/ChatWindow/ComplaintModal.svelte";
  import { showAlert } from "$lib/utils/alert";
  import { isInvokeError } from "$lib/utils/invoke";
  import { getContact, getContactDisplayName, contactsSyncVersion } from "$lib/stores/contacts";
  import { getChat } from "$lib/stores/messages";
  import { getProxiedMediaUrl } from "$lib/utils/images";
  import { openLinkWithPolicy } from "$lib/utils/linkHandler";
  import Avatar from "$components/main/Avatar.svelte";
  import { registerBackHandler } from "$lib/utils/backButton";

  let unregisterViewerBack = null;

  let stories = [];
  let currentIndex = 0;
  let isPaused = false;
  let progressRatio = 0;
  let animFrameId = null;
  let startTime = null;
  let elapsedBeforePause = 0;
  const PHOTO_DURATION = 5000;

  let videoEl = null;
  let isVideoStory = false;
  let videoFailed = false;
  let isVideoBuffering = false;
  let videoDurationMs = 0;

  let dragStartY = 0;
  let currentDragDy = 0;
  let isDragging = false;

  let statsModalOpen = false;
  let storyStatsMap = {};
  let isMuted = false;
  let isSavingStory = false;
  let replyText = "";
  let replyInputEl = null;
  let isSendingReply = false;
  let isLoadingMoreHistory = false;
  let pointerDownTime = 0;
  let wasLongPress = false;
  let holdTimer = null;
  let isHoldPaused = false;
  let generatedPosterUrl = "";

  let videoCache = {};
  let isVideoLoading = false;
  let activeStoryId = null;
  let stageEl = null;
  let selectedReactions = {};
  let requestedVideoIds = new Set();
  let failedVideoIds = new Set();

  $: active = $activeStoryViewer;
  $: isHistoryMode = active?.mode === "history";
  $: ownerId = active?.ownerId;
  $: ownerType = Number(active?.ownerType ?? 0);
  $: isMe = ownerType === 0 && Number(ownerId) === Number($currentUser);
  $: currentStory = stories[currentIndex] || null;
  $: contactStore = ownerId && ownerType === 0 ? getContact(ownerId) : null;
  $: contact = contactStore ? $contactStore : null;
  $: chatStore = ownerId && ownerType !== 0 ? getChat(ownerId)?.chatInfo : null;
  $: chatInfo = chatStore ? $chatStore : null;

  function toMs(val) {
    const n = Number(val || 0);
    if (!n || n <= 0) return 0;
    return n < 1000000000000 ? n * 1000 : n;
  }

  function isStoryExpired(story) {
    if (!story) return false;
    const expMs = Number(story.expiration || 0);
    const created = toMs(story.time || story.createTime || story.updateTime);
    if (!expMs || !created) return false;
    return Date.now() >= created + expMs;
  }

  function formatHistoryDate(story) {
    const ts = toMs(story?.time || story?.createTime || story?.updateTime);
    if (!ts) return "";
    const d = new Date(ts);
    const now = new Date();
    const sameYear = d.getFullYear() === now.getFullYear();
    try {
      const datePart = new Intl.DateTimeFormat("ru-RU", {
        day: "numeric",
        month: "short",
        ...(sameYear ? {} : { year: "numeric" })
      }).format(d).replace(/\.$/, "");
      const timePart = new Intl.DateTimeFormat("ru-RU", {
        hour: "2-digit",
        minute: "2-digit"
      }).format(d);
      return `${datePart} в ${timePart}`;
    } catch {
      return d.toLocaleDateString("ru-RU");
    }
  }

  function formatRelativeTime(story) {
    const ts = toMs(story?.time || story?.createTime || story?.updateTime);
    if (!ts) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return "только что";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} мин. назад`;
    const diffHours = Math.floor(diffMin / 60);
    return `${diffHours} ч. назад`;
  }

  function formatRemainingTtl(story) {
    const expMs = Number(story?.expiration || 0);
    const created = toMs(story?.time || story?.createTime || story?.updateTime);
    if (!expMs || !created) return "";
    const remMs = created + expMs - Date.now();
    if (remMs <= 0) return "";
    const remHours = Math.floor(remMs / 3600000);
    if (remHours >= 1) return `${remHours} ч`;
    const remMins = Math.max(1, Math.floor(remMs / 60000));
    return `${remMins} мин`;
  }

  async function fetchStoryStatsSummary(storyId) {
    if (!storyId || !isMe || isHistoryMode) return;
    try {
      const res = await $API.getStoryStats(storyId);
      const entry = Array.isArray(res?.storyStats)
        ? res.storyStats[0]
        : (Array.isArray(res?.storiesStats)
          ? res.storiesStats[0]
          : (res?.stats?.[0] || (res && typeof res === "object" && ("viewsCount" in res || "views" in res || "reactionsCount" in res || "reactions" in res) ? res : null)));
      if (entry && typeof entry === "object") {
        storyStatsMap = {
          ...storyStatsMap,
          [storyId]: {
            viewsCount: Number(entry.viewsCount ?? entry.views ?? 0),
            reactionsCount: Number(entry.reactionsCount ?? entry.reactions ?? 0)
          }
        };
      }
    } catch (_) {}
  }

  $: storySettingsMask = Number(currentStory?.settings ?? 0);
  $: hasSupportedMedia = Boolean(currentMedia && (currentMedia.src || currentMedia.videoId || currentMedia.poster));
  $: canReactStory = hasSupportedMedia && !isMe && !isHistoryMode && (storySettingsMask & 4) === 0;
  $: canReplyStory = hasSupportedMedia && !isMe && !isHistoryMode && ownerType === 0 && (storySettingsMask & 8) === 0;
  $: canOpenAuthorProfile = !isMe && (storySettingsMask & 16) === 0;
  $: canHideAuthor = !isMe && ownerType === 0 && (storySettingsMask & 32) === 0;
  $: canSaveStory = isMe || (storySettingsMask & 64) === 0;
  $: canReportStory = !isMe && (storySettingsMask & 128) === 0;
  $: hasOverflowMenu = isMe ? (canSaveStory || !isHistoryMode) : (canOpenAuthorProfile || canHideAuthor || canSaveStory || canReportStory);
  $: quickReactions = ($reactionEmojis && $reactionEmojis.length > 0 ? $reactionEmojis : ["❤️", "🔥", "👍", "😂", "😮", "😢"]).slice(0, 8);
  $: ownerTitle = isMe
    ? (isHistoryMode && isStoryExpired(currentStory) ? "Ваше воспоминание" : "Ваша история")
    : ownerType !== 0
      ? (chatInfo?.title || `ID ${ownerId}`)
      : (getContactDisplayName(contact) || contact?.name || `ID ${ownerId}`);
  $: ownerSubtitle = isHistoryMode ? formatHistoryDate(currentStory) : formatRelativeTime(currentStory);
  function describeStoryMedia(story, cache) {
    const m = story?.media;
    if (!m) return null;

    const isVideo = m._type === "VIDEO" || m.mediaType === "VIDEO";
    if (isVideo) {
      const directVideoUrl = m.mp4Url || m.videoUrl || m.MP4_1080 || m.baseUrl || m.url;
      const posterUrl = m.thumbnailUrl || m.previewUrl || m.thumbnail || "";
      const src = m.path
        ? getProxiedMediaUrl(m.path)
        : (directVideoUrl
          ? getProxiedMediaUrl(directVideoUrl)
          : (m.videoId && cache[m.videoId] ? cache[m.videoId] : null));

      return {
        isVideo: true,
        videoId: m.videoId || null,
        token: m.token || null,
        src,
        poster: posterUrl ? getProxiedMediaUrl(posterUrl) : "",
        durationMs: Number(m.duration) || 0
      };
    }

    const photoPath = m.photoUrl || m.baseUrl || m.path || m.url || "";
    return {
      isVideo: false,
      src: photoPath ? getProxiedMediaUrl(photoPath) : "",
      poster: "",
      durationMs: PHOTO_DURATION
    };
  }

  $: currentMedia = describeStoryMedia(currentStory, videoCache);
  $: isVideoStory = Boolean(currentMedia?.isVideo);

  async function resolveStoryVideo(videoId, token = null) {
    if (!videoId || videoCache[videoId] || requestedVideoIds.has(videoId) || failedVideoIds.has(videoId)) return;
    requestedVideoIds.add(videoId);
    isVideoLoading = true;
    try {
      const res = await $API.getVideoById(0, 0, videoId, token);
      const qualityPriority = ["MP4_1080", "MP4_720", "MP4_480", "MP4_360"];
      let url = null;
      for (const q of qualityPriority) {
        if (res && res[q]) {
          url = res[q];
          break;
        }
      }
      if (!url && res?.HLS) {
        url = res.HLS;
      }
      if (url) {
        videoCache[videoId] = getProxiedMediaUrl(url);
        videoCache = { ...videoCache };
      } else {
        failedVideoIds.add(videoId);
        if (currentMedia?.videoId === videoId) {
          handleVideoError();
        }
      }
    } catch (_) {
      failedVideoIds.add(videoId);
      if (currentMedia?.videoId === videoId) {
        handleVideoError();
      }
    } finally {
      isVideoLoading = false;
    }
  }

  $: if (
    currentMedia?.isVideo &&
    currentMedia.videoId &&
    !currentMedia.src &&
    !isVideoLoading &&
    !requestedVideoIds.has(currentMedia.videoId) &&
    !failedVideoIds.has(currentMedia.videoId)
  ) {
    resolveStoryVideo(currentMedia.videoId, currentMedia.token);
  }

  function resolveStoryReactionEmoji(story, animojiMap) {
    const raw = story?.reaction ?? story?.yourReaction ?? null;
    if (!raw) return null;
    if (Number(raw.reactionType ?? 0) === 1) {
      return getEmojiForAnimojiId(raw.id, animojiMap) || null;
    }
    return raw.id || null;
  }

  $: if (currentStory && currentStory.id !== activeStoryId) {
    activeStoryId = currentStory.id;
    const existingReaction = resolveStoryReactionEmoji(currentStory, $reactionAnimojiIds);
    isMuted = Boolean(currentStory?.media?.isMuted || currentStory?.media?.mute);
    if (existingReaction && selectedReactions[currentStory.id] === undefined) {
      selectedReactions = { ...selectedReactions, [currentStory.id]: existingReaction };
    }
    if (isMe && !isHistoryMode) {
      fetchStoryStatsSummary(currentStory.id);
    }
    startCurrentStory();
  }

  let loadGen = 0;
  let lastActiveKey = "";

  $: activeKey = active
    ? `${active.ownerId}:${Number(active.ownerType ?? 0)}:${active.storyId ?? ""}:${active.mode || "default"}`
    : "";

  $: if (active && activeKey !== lastActiveKey) {
    lastActiveKey = activeKey;
    loadOwnerStories(ownerId, ownerType, active?.initialStories || null);
  } else if (!active) {
    lastActiveKey = "";
    loadGen++;
    selectedReactions = {};
    storyStatsMap = {};
  }

  async function loadOwnerStories(oid, oType = 0, preloadedStories = null) {
    const gen = ++loadGen;
    stopPlayback();
    activeStoryId = null;
    stories = [];
    currentIndex = 0;
    requestedVideoIds.clear();
    failedVideoIds.clear();
    let loaded;
    if (Array.isArray(preloadedStories) && preloadedStories.length > 0) {
      loaded = preloadedStories;
    } else if (isHistoryMode) {
      handleClose();
      return;
    } else {
      loaded = await fetchStoriesForOwner($API, oid, oType);
    }
    if (gen !== loadGen) return;
    stories = loaded;
    if (!stories || stories.length === 0) {
      handleClose();
      return;
    }
    const initialStoryId = active?.storyId;
    if (initialStoryId) {
      const idx = stories.findIndex((s) => Number(s.id) === Number(initialStoryId));
      currentIndex = idx !== -1 ? idx : 0;
    } else {
      const viewedMap = get(lastViewedStories) || {};
      const lastId = viewedMap[`${oType}:${oid}`] ?? viewedMap[Number(oid)];
      const lastIdx = lastId ? stories.findIndex((s) => Number(s.id) === Number(lastId)) : -1;
      currentIndex = lastIdx >= 0 && lastIdx + 1 < stories.length ? lastIdx + 1 : 0;
    }
    maybePrefetchHistory();
  }

  function startCurrentStory() {
    stopPlayback();
    generatedPosterUrl = "";
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (!currentStory) return;

    if (!isHistoryMode) {
      markStoryAsRead($API, ownerId, currentStory.id, ownerType);
    }

    progressRatio = 0;
    elapsedBeforePause = 0;
    startTime = performance.now();

    const media = describeStoryMedia(currentStory, videoCache);
    if (!media?.isVideo) {
      videoFailed = false;
      isVideoBuffering = false;
      animFrameId = requestAnimationFrame(runPhotoTimer);
    } else if (media.videoId && failedVideoIds.has(media.videoId)) {
      videoFailed = true;
      isVideoBuffering = false;
      animFrameId = requestAnimationFrame(runPhotoTimer);
    } else {
      videoFailed = false;
      isVideoBuffering = true;
    }
  }

  function handleVideoError() {
    videoFailed = true;
    isVideoBuffering = false;
    startTime = performance.now();
    animFrameId = requestAnimationFrame(runPhotoTimer);
  }

  function handleVideoWaiting() {
    isVideoBuffering = true;
  }

  function handleVideoPlaying() {
    isVideoBuffering = false;
  }

  function handleVideoCanPlay() {
    isVideoBuffering = false;
  }

  function runPhotoTimer() {
    if (isPaused) return;
    const now = performance.now();
    const totalElapsed = elapsedBeforePause + (now - startTime);
    progressRatio = Math.min(1, totalElapsed / PHOTO_DURATION);

    if (progressRatio >= 1) {
      nextStory();
    } else {
      animFrameId = requestAnimationFrame(runPhotoTimer);
    }
  }

  function handleVideoTimeUpdate() {
    if (!videoEl || !isVideoStory) return;
    isVideoBuffering = false;
    const dur = videoEl.duration || (currentMedia?.durationMs ? currentMedia.durationMs / 1000 : 0);
    if (dur > 0 && !isNaN(videoEl.currentTime)) {
      progressRatio = Math.min(1, videoEl.currentTime / dur);
    }
  }

  function handleVideoEnded() {
    isVideoBuffering = false;
    nextStory();
  }

  function stopPlayback() {
    isVideoBuffering = false;
    if (animFrameId) {
      cancelAnimationFrame(animFrameId);
      animFrameId = null;
    }
    if (videoEl) {
      try {
        videoEl.pause();
        videoEl.removeAttribute("src");
        videoEl.load();
      } catch (_) {}
    }
  }

  function pausePlayback() {
    if (isPaused) return;
    isPaused = true;
    if (!isVideoStory) {
      elapsedBeforePause += performance.now() - startTime;
      if (animFrameId) {
        cancelAnimationFrame(animFrameId);
        animFrameId = null;
      }
    } else if (videoEl) {
      videoEl.pause();
    }
  }

  function resumePlayback() {
    if (!isPaused) return;
    isPaused = false;
    if (!isVideoStory) {
      startTime = performance.now();
      animFrameId = requestAnimationFrame(runPhotoTimer);
    } else if (videoEl) {
      videoEl.play().catch(() => {});
    }
  }

  async function maybePrefetchHistory() {
    if (!isHistoryMode || isLoadingMoreHistory || typeof active?.onLoadMoreHistory !== "function") return;
    if (currentIndex < stories.length - 3) return;
    isLoadingMoreHistory = true;
    try {
      const res = await active.onLoadMoreHistory();
      if (Array.isArray(res?.stories) && res.stories.length > stories.length) {
        stories = res.stories;
      }
    } catch (_) {
    } finally {
      isLoadingMoreHistory = false;
    }
  }

  function prevStory() {
    if (currentIndex > 0) {
      currentIndex--;
    } else if (!isHistoryMode) {
      moveToNeighborUser(-1);
    }
  }

  async function nextStory() {
    if (currentIndex < stories.length - 1) {
      currentIndex++;
      maybePrefetchHistory();
    } else if (isHistoryMode && typeof active?.onLoadMoreHistory === "function") {
      const prevActive = active;
      isLoadingMoreHistory = true;
      try {
        const res = await active.onLoadMoreHistory();
        if (isDestroyed || active !== prevActive) return;
        if (Array.isArray(res?.stories) && res.stories.length > stories.length) {
          stories = res.stories;
          currentIndex++;
          return;
        }
      } catch (_) {
        if (isDestroyed || active !== prevActive) return;
      } finally {
        isLoadingMoreHistory = false;
      }
      handleClose();
    } else if (!isHistoryMode) {
      moveToNeighborUser(1);
    } else {
      handleClose();
    }
  }

  function moveToNeighborUser(dir) {
    const feed = $sortedStoriesFeed;
    const currentPos = feed.findIndex(
      (p) => Number(p.owner?.ownerId) === Number(ownerId) && Number(p.owner?.type ?? 0) === ownerType
    );
    if (currentPos === -1) {
      handleClose();
      return;
    }
    const nextPos = currentPos + dir;
    if (nextPos >= 0 && nextPos < feed.length) {
      const nextOwner = feed[nextPos].owner?.ownerId;
      const nextType = Number(feed[nextPos].owner?.type ?? 0);
      if (nextOwner) {
        activeStoryViewer.set({ ownerId: nextOwner, ownerType: nextType, storyId: null });
        return;
      }
    }
    handleClose();
  }

  function handleVideoLoadedMetadata() {
    if (videoEl && videoEl.videoWidth > 0 && !currentMedia?.poster) {
      try {
        const c = document.createElement("canvas");
        c.width = 160;
        c.height = Math.round(160 * (videoEl.videoHeight / videoEl.videoWidth));
        const ctx = c.getContext("2d");
        ctx.drawImage(videoEl, 0, 0, c.width, c.height);
        generatedPosterUrl = c.toDataURL("image/jpeg", 0.7);
      } catch (_) {}
    }
  }

  let isAnimatingDrag = false;
  let dragOpacity = 1;

  function handlePointerDown(e) {
    if (statsModalOpen || isAnimatingDrag) return;
    if (e.target.closest(".interactive-ctrl")) return;
    isDragging = false;
    wasLongPress = false;
    isHoldPaused = false;
    dragStartY = e.clientY;
    pointerDownTime = performance.now();

    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      isHoldPaused = true;
      pausePlayback();
    }, 180);
  }

  function handlePointerMove(e) {
    if (statsModalOpen || !dragStartY || isAnimatingDrag) return;
    const dy = e.clientY - dragStartY;
    if (dy > 8) {
      if (!isDragging) {
        isDragging = true;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
      }
      currentDragDy = dy;
      dragOpacity = Math.max(0.25, 1 - dy / 420);
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
    }
  }

  function handlePointerUp(e) {
    if (statsModalOpen || isAnimatingDrag) return;
    try {
      if (e.currentTarget?.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }

    const dt = Math.max(1, performance.now() - pointerDownTime);
    const velocity = currentDragDy / dt;
    pointerDownTime = 0;

    if (isDragging) {
      const winH = typeof window !== "undefined" ? window.innerHeight : 640;
      const shouldClose = currentDragDy > winH * 0.2 || (velocity > 1.2 && currentDragDy > 28);
      isDragging = false;
      dragStartY = 0;
      isAnimatingDrag = true;
      if (shouldClose) {
        currentDragDy = winH;
        dragOpacity = 0;
        setTimeout(() => {
          isAnimatingDrag = false;
          currentDragDy = 0;
          dragOpacity = 1;
          handleClose();
        }, 160);
      } else {
        currentDragDy = 0;
        dragOpacity = 1;
        setTimeout(() => {
          isAnimatingDrag = false;
          resumePlayback();
        }, 160);
      }
      return;
    }

    if (isHoldPaused) {
      isHoldPaused = false;
      wasLongPress = true;
      resumePlayback();
    }
    dragStartY = 0;
    isDragging = false;
  }

  function handleScreenTap(e) {
    if (wasLongPress) {
      wasLongPress = false;
      return;
    }
    if (statsModalOpen) {
      closeStats();
      return;
    }
    if (isDragging || currentDragDy > 10) return;
    if (e.target.closest(".interactive-ctrl")) return;
    if (!stageEl) return;

    const rect = stageEl.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
      return;
    }
    const relX = e.clientX - rect.left;
    if (relX < rect.width * 0.25) {
      prevStory();
    } else {
      nextStory();
    }
  }

  function handleKeyDown(e) {
    if (!active || statsModalOpen) return;
    if (get(layerStack).some((l) => l.type === "dialog" || l.type === "sheet" || l.type === "dropout")) return;
    const target = e.target;
    if (
      target &&
      (target.isContentEditable ||
        target.closest?.("input, textarea, select, button, a, [contenteditable], [role='button']"))
    ) {
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      prevStory();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      nextStory();
    } else if (e.key === " ") {
      e.preventDefault();
      if (isPaused) {
        resumePlayback();
      } else {
        pausePlayback();
      }
    } else if (e.key === "m" || e.key === "M") {
      if (isVideoStory) {
        e.preventDefault();
        isMuted = !isMuted;
      }
    }
  }

  function toggleMute() {
    isMuted = !isMuted;
  }

  async function handleSaveCurrentStory() {
    if (isSavingStory || !currentMedia) return;
    const url = currentMedia.src;
    if (!url) {
      showAlert("Медиа ещё загружается");
      resumePlayback();
      return;
    }
    isSavingStory = true;
    pausePlayback();
    try {
      const { downloadRemoteFile } = await import("$lib/utils/fileTransfer");
      const ext = currentMedia.isVideo ? "mp4" : "jpg";
      const saveRes = await downloadRemoteFile({
        url,
        defaultName: `story_${currentStory?.id || Date.now()}.${ext}`,
        filters: currentMedia.isVideo
          ? [{ name: "Videos", extensions: ["mp4", "webm", "mov"] }]
          : [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] }]
      });
      if (saveRes?.saved !== false && !saveRes?.cancelled) {
        showAlert("Сохранено");
      }
    } catch (err) {
      console.warn("[StoryViewerModal] save failed:", err);
      showAlert("Не удалось сохранить историю");
    } finally {
      isSavingStory = false;
      resumePlayback();
    }
  }

  async function handleSendReply() {
    const sentRaw = replyText;
    const text = sentRaw.trim();
    if (!text || isSendingReply || !ownerId || ownerType !== 0 || !$currentUser || !currentStory?.id) return;
    isSendingReply = true;
    try {
      const dmChatId = Number(BigInt(ownerId) ^ BigInt($currentUser));
      const res = await $API.sendMessage(text, dmChatId, {
        cid: Date.now(),
        attaches: [
          {
            _type: "STORY_REPLY",
            owner: { ownerId: Number(ownerId), type: ownerType },
            storyId: Number(currentStory.id)
          }
        ]
      });
      if (isInvokeError(res)) {
        throw res;
      }
      if (replyText === sentRaw) {
        replyText = "";
      }
      showAlert("Отправили сообщение");
    } catch (err) {
      console.warn("[StoryViewerModal] reply failed:", err);
      showAlert("Не удалось отправить ответ");
    } finally {
      isSendingReply = false;
      if (typeof document === "undefined" || document.activeElement !== replyInputEl) {
        resumePlayback();
      }
    }
  }

  function handleOpenAuthorProfile() {
    if (!ownerId) return;
    handleClose();
    if (ownerType === 0) {
      openProfile({ userId: Number(ownerId) });
    } else {
      openProfile({ chatId: Number(ownerId) });
    }
  }

  async function handleToggleHideAuthor() {
    if (!ownerId || ownerType !== 0) return;
    const targetOwnerId = ownerId;
    const targetOwnerType = ownerType;
    try {
      const hidden = await toggleHideStoryOwner(targetOwnerId, targetOwnerType, $API);
      showAlert(hidden ? "Истории автора скрыты" : "Истории автора снова видны");
      if (hidden && Number(ownerId) === Number(targetOwnerId) && Number(ownerType) === Number(targetOwnerType)) {
        handleClose();
      }
    } catch (_) {
      showAlert("Не удалось обновить настройки историй");
    }
  }

  async function handleToggleAudience() {
    if (!isMe || isHistoryMode || !currentStory?.id) return;
    const targetStoryId = currentStory.id;
    const targetOwnerId = ownerId;
    const targetOwnerType = ownerType;
    const curSettings = Number(currentStory.settings ?? 1);
    const blacklistIds = currentStory.blacklistIds ?? null;

    return toggleStoryAudienceQueued($API, {
      ownerId: targetOwnerId,
      ownerType: targetOwnerType,
      storyId: targetStoryId,
      curSettings,
      blacklistIds,
      onOptimistic: (nextSettings) => {
        stories = stories.map((s) =>
          Number(s.id) === Number(targetStoryId) ? { ...s, settings: nextSettings } : s
        );
      },
      onSuccess: (nextSettings) => {
        if (Number(ownerId) === Number(targetOwnerId) && Number(ownerType) === Number(targetOwnerType)) {
          stories = stories.map((s) =>
            Number(s.id) === Number(targetStoryId) ? { ...s, settings: nextSettings } : s
          );
        }
        showAlert((nextSettings & 1) !== 0 ? "История видна всем" : "История видна только контактам");
      },
      onRollback: (rollbackSettings) => {
        if (Number(ownerId) === Number(targetOwnerId) && Number(ownerType) === Number(targetOwnerType)) {
          stories = stories.map((s) =>
            Number(s.id) === Number(targetStoryId) ? { ...s, settings: rollbackSettings } : s
          );
        }
        showAlert("Не удалось изменить приватность");
      }
    });
  }

  function handleReportStory() {
    if (!ownerId || !currentStory?.id) return;
    pausePlayback();
    openDialog(
      ComplaintModal,
      {
        messageId: currentStory.id,
        chatId: Number(ownerId),
        typeId: 9,
        subtitle: "Выберите причину жалобы на историю",
        onSuccess: () => showAlert("Жалоба отправлена"),
        onError: () => showAlert("Не удалось отправить жалобу")
      },
      {
        onClose: () => {
          if (!statsModalOpen) resumePlayback();
        }
      }
    );
  }

  function openViewerMenu(e) {
    if (!hasOverflowMenu) return;
    pausePlayback();
    let menuHandedOff = false;
    const rect = e?.currentTarget?.getBoundingClientRect?.();
    const menuWidth = 230;
    const x = Math.max(8, Math.min((window.innerWidth || 400) - menuWidth - 8, (rect?.right ?? 360) - menuWidth));
    const y = (rect?.bottom ?? 72) + 6;
    openDropout(
      StoryViewerMenu,
      {
        isMe,
        isHistoryMode,
        canSave: canSaveStory,
        canDelete: isMe && !isHistoryMode,
        canOpenProfile: canOpenAuthorProfile,
        canHideAuthor,
        isAuthorHidden: isStoryOwnerHidden(ownerId, ownerType, $hiddenStoryOwners, $contactsSyncVersion),
        canReport: canReportStory,
        onSave: () => {
          menuHandedOff = true;
          return handleSaveCurrentStory();
        },
        onDelete: () => {
          menuHandedOff = true;
          return handleDeleteCurrentStory();
        },
        onOpenProfile: () => {
          menuHandedOff = true;
          return handleOpenAuthorProfile();
        },
        onToggleHideAuthor: handleToggleHideAuthor,
        onReport: () => {
          menuHandedOff = true;
          return handleReportStory();
        }
      },
      {
        coords: { x, y },
        onClose: () => {
          if (!statsModalOpen && !menuHandedOff) resumePlayback();
        }
      }
    );
  }

  async function handleSendReaction(emoji) {
    if (!currentStory?.id) return;
    const storyId = currentStory.id;
    const targetOwnerId = ownerId;
    const targetOwnerType = ownerType;
    const baseReaction = resolveStoryReactionEmoji(currentStory, $reactionAnimojiIds);
    const hasLocal = Object.prototype.hasOwnProperty.call(selectedReactions, storyId);
    const prev = hasLocal ? selectedReactions[storyId] : baseReaction;
    const next = prev === emoji ? null : emoji;

    return sendStoryReactionQueued($API, {
      ownerId: targetOwnerId,
      ownerType: targetOwnerType,
      storyId,
      baseReaction,
      nextReaction: next,
      buildPayload: (emo) => {
        if (!emo) return null;
        const animojiId = $reactionAnimojiIds?.get?.(emo);
        return animojiId ? { reactionType: 1, id: String(animojiId) } : { reactionType: 0, id: emo };
      },
      onOptimistic: (nextReaction) => {
        selectedReactions = { ...selectedReactions, [storyId]: nextReaction };
      },
      onRollback: (rollbackReaction) => {
        selectedReactions = { ...selectedReactions, [storyId]: rollbackReaction };
      }
    });
  }

  async function handleDeleteCurrentStory() {
    if (!currentStory?.id || !isMe || isHistoryMode) return;
    const deletedId = currentStory.id;
    const targetOwnerId = ownerId;
    pausePlayback();
    const ok = await showConfirm({
      title: "Удалить историю?",
      message: "Эта история будет удалена без возможности восстановления.",
      confirmText: "Удалить",
      cancelText: "Отмена",
      danger: true
    });
    if (!ok) {
      resumePlayback();
      return;
    }
    try {
      const res = await $API.deleteStories([deletedId]);
      if (isInvokeError(res)) {
        throw res;
      }
      removeStoryLocally(targetOwnerId, deletedId);
      if (res?.storiesPreview) {
        updateStoryPreviewFromPush(res.storiesPreview);
      }
      stories = stories.filter((s) => s.id !== deletedId);
      if (stories.length === 0) {
        handleClose();
      } else {
        currentIndex = Math.min(currentIndex, stories.length - 1);
        isPaused = false;
        startCurrentStory();
      }
    } catch (_) {
      resumePlayback();
    }
  }

  function openStats(initialTab = 0) {
    if (!currentStory?.id || statsModalOpen) return;
    pausePlayback();
    statsModalOpen = true;
    const st = storyStatsMap[currentStory.id] || {
      viewsCount: currentStory.viewsCount ?? 0,
      reactionsCount: currentStory.reactionsCount ?? 0
    };
    openSheet(
      StoryStatsSheet,
      {
        storyId: currentStory.id,
        initialTab,
        viewsCount: st.viewsCount,
        reactionsCount: st.reactionsCount
      },
      {
        onClose: () => {
          statsModalOpen = false;
          resumePlayback();
        }
      }
    );
  }

  function handleClose() {
    stopPlayback();
    isPaused = false;
    activeStoryId = null;
    closeStoriesViewer();
  }

  $: if (active && !unregisterViewerBack) {
    ensureReactionsLoaded().catch(() => {});
    unregisterViewerBack = registerBackHandler(() => {
      handleClose();
    });
  } else if (!active && unregisterViewerBack) {
    unregisterViewerBack();
    unregisterViewerBack = null;
  }

  let isDestroyed = false;

  onDestroy(() => {
    isDestroyed = true;
    stopPlayback();
    activeStoryId = null;
    if (unregisterViewerBack) {
      unregisterViewerBack();
      unregisterViewerBack = null;
    }
  });
</script>

<svelte:window on:keydown={handleKeyDown} />

{#if active}
  <div
    class="viewer-backdrop"
    transition:fade={{ duration: 150 }}
    style="transform: translate3d(0, {currentDragDy}px, 0); opacity: {dragOpacity}; will-change: transform, opacity; {isAnimatingDrag ? 'transition: transform 160ms cubic-bezier(0.2, 0.8, 0.3, 1), opacity 160ms ease;' : 'transition: none;'}"
    on:pointerdown={handlePointerDown}
    on:pointermove={handlePointerMove}
    on:pointerup={handlePointerUp}
    on:pointercancel={handlePointerUp}
    on:click={handleScreenTap}
    role="presentation"
  >
    {#if !currentStory}
      <div class="viewer-loader-center">
        <div class="loader-circle-spinner"></div>
      </div>
    {:else}
      <div class="story-viewer-stage" bind:this={stageEl}>
        <div class="viewer-top-scrim" aria-hidden="true"></div>
        <div class="progress-bar-row interactive-ctrl">
          {#each stories as s, i}
            <div class="progress-track">
              <div
                class="progress-fill"
                style="transform: scaleX({i < currentIndex ? 1 : i === currentIndex ? progressRatio : 0});"
              ></div>
            </div>
          {/each}
        </div>

        <div
          class="viewer-header interactive-ctrl"
          on:pointerdown|stopPropagation
          on:pointerup|stopPropagation
          on:click|stopPropagation
          role="presentation"
        >
          {#if canOpenAuthorProfile && ownerType === 0}
            <button type="button" class="owner-pill owner-pill-clickable" on:click|stopPropagation={handleOpenAuthorProfile}>
              <Avatar
                size={34}
                chat={{}}
                contactId={ownerId}
                userId={ownerId}
                isSelf={false}
              />
              <div class="owner-text-col">
                <span class="owner-title">{ownerTitle}</span>
                {#if ownerSubtitle}
                  <span class="owner-subtitle">{ownerSubtitle}</span>
                {/if}
              </div>
            </button>
          {:else}
            <div class="owner-pill">
              <Avatar
                size={34}
                chat={ownerType !== 0 ? (chatInfo || { id: ownerId, type: ownerType === 2 ? "CHANNEL" : "CHAT" }) : {}}
                contactId={ownerType === 0 ? ownerId : undefined}
                userId={ownerType === 0 ? ownerId : undefined}
                isSelf={isMe}
              />
              <div class="owner-text-col">
                <span class="owner-title">{ownerTitle}</span>
                {#if ownerSubtitle}
                  <span class="owner-subtitle">{ownerSubtitle}</span>
                {/if}
              </div>
            </div>
          {/if}

          <div class="header-actions">
            {#if isVideoStory}
              <button type="button" class="action-circle-btn" on:click|stopPropagation={toggleMute} title={isMuted ? "Включить звук" : "Выключить звук"}>
                {#if isMuted}
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                    <line x1="23" y1="9" x2="17" y2="15"></line>
                    <line x1="17" y1="9" x2="23" y2="15"></line>
                  </svg>
                {:else}
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                  </svg>
                {/if}
              </button>
            {/if}

            {#if isMe && !isHistoryMode}
              {@const isAudienceAll = (storySettingsMask & 1) !== 0}
              <button
                type="button"
                class="action-circle-btn"
                on:click|stopPropagation={handleToggleAudience}
                title={isAudienceAll ? "Видна всем (нажмите, чтобы изменить)" : "Видна контактам (нажмите, чтобы изменить)"}
                aria-label="Приватность истории"
              >
                {#if isAudienceAll}
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3 11l18-5v12L3 14v-3z"></path>
                    <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"></path>
                  </svg>
                {:else}
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
                    <circle cx="9" cy="7" r="4"></circle>
                    <path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>
                    <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
                  </svg>
                {/if}
              </button>
            {/if}

            {#if hasOverflowMenu}
              <button type="button" class="action-circle-btn" on:click|stopPropagation={openViewerMenu} title="Ещё" aria-label="Меню">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <circle cx="12" cy="5" r="2"></circle>
                  <circle cx="12" cy="12" r="2"></circle>
                  <circle cx="12" cy="19" r="2"></circle>
                </svg>
              </button>
            {/if}

            <button type="button" class="action-circle-btn" on:click|stopPropagation={handleClose} title="Закрыть">
              <img src="/icons/close.svg" alt="" width="20" height="20" />
            </button>
          </div>
        </div>

        <div class="media-viewport">
          {#if currentMedia?.poster || generatedPosterUrl || (!currentMedia?.isVideo && currentMedia?.src)}
            <div class="story-viewer-blurred-bg" aria-hidden="true">
              <img
                src={currentMedia?.poster || generatedPosterUrl || currentMedia?.src}
                alt=""
                class="viewer-blurred-img"
              />
            </div>
          {/if}

          {#if currentMedia?.isVideo}
            {#if currentMedia.src && !videoFailed}
              <video
                bind:this={videoEl}
                src={currentMedia.src}
                autoplay
                playsinline
                muted={isMuted}
                poster="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>"
                on:loadeddata={handleVideoLoadedMetadata}
                on:waiting={handleVideoWaiting}
                on:stalled={handleVideoWaiting}
                on:playing={handleVideoPlaying}
                on:canplay={handleVideoCanPlay}
                on:timeupdate={handleVideoTimeUpdate}
                on:ended={handleVideoEnded}
                on:error={handleVideoError}
                class="story-media-player"
              ></video>
              {#if isVideoBuffering}
                <div class="story-spinner-center">
                  <div class="spinner"></div>
                </div>
              {/if}
            {:else if videoFailed}
              {#if currentMedia.poster}
                <img
                  src={currentMedia.poster}
                  alt=""
                  class="story-media-player"
                />
              {/if}
            {:else}
              <div class="video-loading-placeholder">
                {#if currentMedia.poster}
                  <img
                    src={currentMedia.poster}
                    alt=""
                    class="story-media-player"
                  />
                {/if}
                <div class="story-spinner-center">
                  <div class="spinner"></div>
                </div>
              </div>
            {/if}
          {:else if currentMedia?.src}
            <img
              src={currentMedia.src}
              alt=""
              class="story-media-player"
            />
          {/if}

          {#if currentStory.layers && currentStory.layers.length > 0}
            {#each currentStory.layers as layer}
              {#if layer.clickableLink?.url}
                <button
                  type="button"
                  class="interactive-ctrl story-link-layer"
                  style="left: {(layer.coordinates?.x || 0.5) * 100}%; top: {(layer.coordinates?.y || 0.85) * 100}%; transform: translate(-50%, -50%) rotate({layer.coordinates?.rotation || 0}deg);"
                  on:click|stopPropagation={() => {
                    pausePlayback();
                    openLinkWithPolicy(layer.clickableLink.url, {
                      checkResult: layer.clickableLink.checkResult ?? 0
                    }).finally(() => {
                      if (!statsModalOpen) resumePlayback();
                    });
                  }}
                >
                  <img src="/icons/link.svg" alt="" width="16" height="16" />
                  <span>{layer.clickableLink.url.replace(/^https?:\/\//, "")}</span>
                </button>
              {/if}
            {/each}
          {/if}
        </div>

        {#if isMe && !isHistoryMode}
          {@const st = storyStatsMap[currentStory?.id] || { viewsCount: currentStory?.viewsCount ?? 0, reactionsCount: currentStory?.reactionsCount ?? 0 }}
          {@const ttlText = formatRemainingTtl(currentStory)}
          <div class="own-bottom-bar interactive-ctrl" on:pointerdown|stopPropagation on:click|stopPropagation role="presentation">
            {#if st.viewsCount > 0 || st.reactionsCount > 0}
              {#if st.viewsCount > 0}
                <button type="button" class="own-stat-pill" on:click={() => openStats(0)}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                    <circle cx="12" cy="12" r="3"></circle>
                  </svg>
                  <span>{st.viewsCount}</span>
                </button>
              {/if}
              {#if st.reactionsCount > 0}
                <button type="button" class="own-stat-pill" on:click={() => openStats(1)}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>
                  </svg>
                  <span>{st.reactionsCount}</span>
                </button>
              {/if}
            {:else}
              <span class="own-no-views">
                Пока нет просмотров
              </span>
            {/if}
            {#if ttlText}
              <span class="own-ttl-pill">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10"></circle>
                  <polyline points="12 6 12 12 16 14"></polyline>
                </svg>
                <span>{ttlText}</span>
              </span>
            {/if}
          </div>
        {:else if canReactStory || canReplyStory}
          <div class="viewer-bottom-stack interactive-ctrl" on:pointerdown|stopPropagation on:click|stopPropagation role="presentation">
            {#if canReactStory}
              <div class="reaction-tray">
                {#each quickReactions as emo (emo)}
                  {@const hasLocal = Object.prototype.hasOwnProperty.call(selectedReactions, currentStory?.id)}
                  {@const activeEmo = hasLocal ? selectedReactions[currentStory?.id] : resolveStoryReactionEmoji(currentStory, $reactionAnimojiIds)}
                  {@const isSelectedEmo = activeEmo === emo}
                  <button
                    type="button"
                    class="reaction-emo-btn"
                    class:selected={isSelectedEmo}
                    on:click={() => handleSendReaction(emo)}
                  >
                    {emo}
                  </button>
                {/each}
              </div>
            {/if}
            {#if canReplyStory}
              <form class="reply-bar" on:submit|preventDefault={handleSendReply}>
                <input
                  bind:this={replyInputEl}
                  type="text"
                  class="reply-input"
                  placeholder="Ответить на историю..."
                  bind:value={replyText}
                  on:focus={pausePlayback}
                  on:blur={resumePlayback}
                />
                {#if replyText.trim()}
                  <button type="submit" class="reply-send-btn" disabled={isSendingReply} aria-label="Отправить">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                      <line x1="22" y1="2" x2="11" y2="13"></line>
                      <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
                    </svg>
                  </button>
                {/if}
              </form>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .viewer-loader-center {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .loader-circle-spinner {
    width: 44px;
    height: 44px;
    border: 3px solid var(--viewer-control-border);
    border-top-color: var(--accent-primary);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  .viewer-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-viewer, 100);
    background: var(--viewer-bg);
    display: flex;
    align-items: center;
    justify-content: center;
    user-select: none;
    touch-action: none;
  }

  .story-viewer-stage {
    position: relative;
    width: 100%;
    height: 100%;
    max-width: min(calc(100dvh * 9 / 16), 100vw);
    max-height: 100dvh;
    aspect-ratio: 9 / 16;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    overflow: hidden;
    background: var(--viewer-bg);
  }

  .story-viewer-blurred-bg {
    position: absolute;
    inset: -32px;
    z-index: var(--z-base, 1);
    overflow: hidden;
    pointer-events: none;
    background: var(--viewer-bg);
  }

  .viewer-blurred-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    transform: scale(1.25);
    -webkit-filter: blur(28px) brightness(0.65);
    filter: blur(28px) brightness(0.65);
    opacity: 0.85;
  }

  .viewer-top-scrim {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: calc(108px + var(--safe-area-top, var(--safe-top, 0px)));
    background: linear-gradient(to bottom, var(--viewer-control-bg) 0%, transparent 100%);
    pointer-events: none;
    z-index: var(--z-chat, 3);
  }

  .progress-bar-row {
    position: absolute;
    top: calc(10px + var(--safe-area-top, var(--safe-top, 0px)));
    left: 12px;
    right: 12px;
    display: flex;
    gap: 4px;
    z-index: var(--z-header, 4);
  }

  .progress-track {
    flex: 1;
    height: 3px;
    background: var(--viewer-shimmer-mid);
    border-radius: 2px;
    overflow: hidden;
  }

  .progress-fill {
    width: 100%;
    height: 100%;
    background: var(--viewer-text);
    transform-origin: left center;
    will-change: transform;
  }

  .viewer-header {
    position: absolute;
    top: calc(22px + var(--safe-area-top, var(--safe-top, 0px)));
    left: 14px;
    right: 14px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    z-index: var(--z-header, 4);
  }

  .owner-pill {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 2px 4px;
    background: transparent;
    border: none;
    text-align: left;
  }

  .owner-pill-clickable {
    cursor: pointer;
  }

  .owner-text-col {
    display: flex;
    flex-direction: column;
    line-height: 1.15;
  }

  .owner-title {
    color: var(--viewer-text);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
  }

  .owner-subtitle {
    color: var(--viewer-text-muted);
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 400;
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .action-circle-btn {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--viewer-control-bg);
    color: var(--viewer-text);
    border: none;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: transform 0.15s, background 0.15s;
  }

  .action-circle-btn:active {
    transform: scale(0.9);
  }

  .media-viewport {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }

  .video-loading-placeholder {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .story-spinner-center {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    z-index: var(--z-header, 4);
  }

  .story-media-player {
    position: relative;
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    z-index: var(--z-panel, 2);
  }

  .story-link-layer {
    position: absolute;
    display: flex;
    align-items: center;
    gap: 6px;
    background: var(--editor-tool-active-bg);
    color: var(--editor-tool-active-fg);
    border: none;
    cursor: pointer;
    padding: 8px 16px;
    border-radius: 20px;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    text-decoration: none;
    z-index: var(--z-floating, 5);
    transition: transform 0.15s;
  }

  .story-link-layer:hover {
    transform: translate(-50%, -50%) scale(1.05);
  }

  .own-bottom-bar {
    position: absolute;
    bottom: calc(14px + var(--safe-area-bottom, var(--safe-bottom, 0px)));
    left: 16px;
    right: 16px;
    height: 44px;
    display: flex;
    align-items: center;
    gap: 28px;
    z-index: var(--z-floating, 5);
  }

  .own-stat-pill,
  .own-ttl-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 2px;
    border-radius: 8px;
    background: transparent;
    color: var(--viewer-text);
    border: none;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
  }

  .own-stat-pill {
    cursor: pointer;
    transition: opacity 0.15s ease;
  }

  .own-stat-pill:hover {
    opacity: 0.8;
  }

  .own-ttl-pill {
    margin-left: auto;
    color: var(--viewer-text-muted);
    font-weight: 500;
  }

  .own-no-views {
    color: var(--viewer-text);
    opacity: 0.44;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    user-select: none;
  }

  .viewer-bottom-stack {
    position: absolute;
    bottom: calc(16px + var(--safe-area-bottom, var(--safe-bottom, 0px)));
    left: 12px;
    right: 12px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    z-index: var(--z-floating, 5);
  }

  .reaction-tray {
    display: flex;
    align-items: center;
    gap: 10px;
    background: var(--viewer-control-bg);
    padding: 6px 14px;
    border-radius: 32px;
  }

  .reply-bar {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--viewer-pill-bg);
    border: 1px solid var(--viewer-control-border);
    border-radius: 24px;
    padding: 4px 6px 4px 14px;
    box-sizing: border-box;
  }

  .reply-input {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    outline: none;
    color: var(--viewer-text);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    padding: 6px 0;
  }

  .reply-input::placeholder {
    color: var(--viewer-text-muted);
  }

  .reply-send-btn {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: none;
    background: var(--accent-primary);
    color: var(--accent-contrast, var(--viewer-text));
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  .reaction-emo-btn {
    background: transparent;
    border: none;
    font-size: var(--font-size-title-1, 24px);
    cursor: pointer;
    transition: transform 0.15s, background-color 0.15s;
    padding: 4px;
    border-radius: 50%;
  }

  .reaction-emo-btn.selected {
    background: var(--viewer-control-hover);
    transform: scale(1.15);
  }

  .reaction-emo-btn:active {
    transform: scale(1.3);
  }
</style>
