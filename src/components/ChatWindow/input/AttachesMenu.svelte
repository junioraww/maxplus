<script>
  import { createEventDispatcher, onMount, onDestroy, tick } from "svelte";
  import { fade } from "svelte/transition";
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { getMountStore } from "$lib/plugins/mount-registry";
  import { openSheet, openScreen, openDropout } from "$lib/services/layerManager";
  import { showAlert } from "$lib/utils/alert";
  import {
    getLocalMediaUrl,
    formatMediaBytes,
    mapMediaItemsToAttaches,
    openMediaEditor,
  } from "$lib/utils/mediaAttachments";
  import { getProxiedVideoThumbUrl, extractVideoFrameThumb } from "$lib/utils/images";
  import FileSendChoiceSheet from "$components/ChatWindow/input/FileSendChoiceSheet.svelte";
  import CameraCaptureModal from "$components/ChatWindow/input/CameraCaptureModal.svelte";
  import GalleryAlbumDropdown from "$components/ChatWindow/input/GalleryAlbumDropdown.svelte";
  import {
    getGalleryGridMetrics,
    computeVirtualGridWindow,
  } from "$components/ChatWindow/input/galleryVirtualGrid.js";

  const pluginAttachActions = getMountStore("attach:action");

  export let chatId = null;
  export let onClose = null;
  export let close = null;
  export let setBackHandler = null;
  export let onSelect = null;

  const dispatch = createEventDispatcher();

  // Check if we are in a mobile environment (Android / iOS)
  const isMobile =
    typeof navigator !== "undefined" &&
    /android|iphone|ipad|ipod/i.test(navigator.userAgent || "");

  const PAGE_SIZE = 36;

  let activeTab = "gallery";
  let sendAsFiles = false;
  let recentMedia = [];
  let loadingRecent = false;
  let loadingMore = false;
  let hasMore = true;
  let offset = 0;
  let albums = [];
  let activeAlbum = { id: "all", name: "Все медиа", media_type: "all" };
  let permissionState = isMobile ? "checking" : "full";
  $: hasMediaPermission = permissionState === "full" || permissionState === "limited";
  $: needsPermissionPrompt = isMobile && (permissionState === "denied" || permissionState === "blocked");

  function handleClose() {
    if (typeof close === "function") close();
    if (typeof onClose === "function") onClose();
    dispatch("close");
  }

  $: if (typeof setBackHandler === "function") {
    setBackHandler(() => {
      handleClose();
      return false;
    });
  }

  let unlistenResumed = null;
  let handleVisibilityRefresh = null;
  let gridEl = null;
  let gridResizeObserver = null;
  let gridScrollTop = 0;
  let gridWidth = typeof window !== "undefined" ? Math.min(window.innerWidth, 540) : 360;
  let gridViewportHeight = 220;
  let viewportWidth = typeof window !== "undefined" ? window.innerWidth : 360;

  let mediaLoadGeneration = 0;
  let loadMoreError = false;

  function syncGridMetrics() {
    if (typeof window !== "undefined") {
      viewportWidth = window.innerWidth;
    }
    if (gridEl) {
      if (gridEl.clientWidth > 0) gridWidth = gridEl.clientWidth;
      if (gridEl.clientHeight > 0) gridViewportHeight = gridEl.clientHeight;
      maybeLoadMoreIfUnderfilled();
    }
  }

  $: if (gridEl && typeof ResizeObserver !== "undefined") {
    if (gridResizeObserver) gridResizeObserver.disconnect();
    gridResizeObserver = new ResizeObserver(() => syncGridMetrics());
    gridResizeObserver.observe(gridEl);
    syncGridMetrics();
  }

  $: galleryGridItems = [
    { kind: "camera", key: "__camera__" },
    ...recentMedia.map((item) => ({ kind: "media", key: item.path, item })),
    ...(loadingMore
      ? Array.from({ length: 3 }, (_, idx) => ({
          kind: "skeleton",
          key: `__skel_${offset}_${idx}`,
        }))
      : []),
  ];

  $: gridMetrics = getGalleryGridMetrics(gridWidth, viewportWidth);
  $: virtualWindow = computeVirtualGridWindow({
    totalItems: galleryGridItems.length,
    columns: gridMetrics.columns,
    cellSize: gridMetrics.cellSize,
    gap: gridMetrics.gap,
    padding: gridMetrics.padding,
    scrollTop: gridScrollTop,
    viewportHeight: gridViewportHeight,
    overscanRows: 1,
  });
  $: visibleGalleryItems = galleryGridItems.slice(virtualWindow.startIndex, virtualWindow.endIndex);

  onDestroy(() => {
    if (unlistenResumed) unlistenResumed();
    if (gridResizeObserver) gridResizeObserver.disconnect();
    if (handleVisibilityRefresh && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibilityRefresh);
      window.removeEventListener("focus", handleVisibilityRefresh);
    }
  });

  // Local drag-to-dismiss controller for the handle
  let isDragging = false;
  let startY = 0;
  let currentDy = 0;
  let startTime = 0;
  let isClosing = false;
  let isExpanded = false;
  let hasEntered = false;
  let gridTouchStartY = 0;
  let gridPullingDown = false;

  function onHandlePointerDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    isDragging = true;
    startY = e.clientY;
    startTime = Date.now();
    currentDy = 0;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
  }

  function onHandlePointerMove(e) {
    if (!isDragging) return;
    const dy = e.clientY - startY;
    currentDy = Math.max(-100, dy);
  }

  function onHandlePointerUp(e) {
    if (!isDragging) return;
    isDragging = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    const dt = Date.now() - startTime;
    const velocity = currentDy / Math.max(dt, 1);
    if (currentDy < -32 || (velocity < -0.35 && currentDy < -15)) {
      isExpanded = true;
      currentDy = 0;
    } else if (isExpanded && (currentDy > 200 || (velocity > 0.7 && currentDy > 100))) {
      triggerDismiss();
    } else if (isExpanded && (currentDy > 45 || (velocity > 0.35 && currentDy > 20))) {
      isExpanded = false;
      currentDy = 0;
    } else if (!isExpanded && (currentDy > 85 || (velocity > 0.35 && currentDy > 25))) {
      triggerDismiss();
    } else if (Math.abs(currentDy) < 5 && dt < 250 && activeTab === "gallery") {
      isExpanded = !isExpanded;
      currentDy = 0;
    } else {
      currentDy = 0;
    }
  }

  function maybeLoadMoreIfUnderfilled() {
    if (!gridEl || loadingMore || loadingRecent || !hasMore || loadMoreError) return;
    if (gridEl.scrollTop + gridEl.clientHeight >= gridEl.scrollHeight - 240) {
      loadMoreMedia();
    }
  }

  function onGalleryScroll(e) {
    const el = e.currentTarget;
    gridScrollTop = el.scrollTop;
    if (el.clientHeight > 0) gridViewportHeight = el.clientHeight;
    if (!isExpanded && el.scrollTop > 16) {
      isExpanded = true;
    }
    loadMoreError = false;
    if (
      hasMore &&
      !loadingMore &&
      !loadingRecent &&
      el.scrollTop + el.clientHeight >= el.scrollHeight - 240
    ) {
      loadMoreMedia();
    }
  }

  function onGridTouchStart(e) {
    const el = e.currentTarget;
    if (el.scrollTop <= 0 && e.touches?.[0]) {
      gridTouchStartY = e.touches[0].clientY;
      gridPullingDown = true;
    } else {
      gridPullingDown = false;
    }
  }

  function onGridTouchMove(e) {
    if (!gridPullingDown || !e.touches?.[0]) return;
    const dy = e.touches[0].clientY - gridTouchStartY;
    if (dy > 14 && e.currentTarget.scrollTop <= 0) {
      if (e.cancelable) e.preventDefault();
      currentDy = Math.max(0, dy - 14);
      isDragging = true;
    }
  }

  function onGridTouchEnd() {
    if (!gridPullingDown) return;
    gridPullingDown = false;
    if (!isDragging) return;
    isDragging = false;
    if (isExpanded && currentDy > 200) {
      triggerDismiss();
    } else if (isExpanded && currentDy > 36) {
      isExpanded = false;
      currentDy = 0;
    } else if (!isExpanded && currentDy > 80) {
      triggerDismiss();
    } else {
      currentDy = 0;
    }
  }

  function onTabsWheel(e) {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      e.currentTarget.scrollLeft += e.deltaY;
    }
  }

  function triggerDismiss() {
    isClosing = true;
    currentDy = 450;
    setTimeout(() => {
      handleClose();
    }, 180);
  }

  const getMediaUrl = getLocalMediaUrl;
  const formatBytes = formatMediaBytes;

  let fallbackImagePaths = new Set();
  let failedImagePaths = new Set();
  let generatedVideoThumbs = {};
  const pendingVideoThumbs = new Set();

  function getImageTileSrc(item) {
    if (!item || failedImagePaths.has(item.path)) return "";
    if (fallbackImagePaths.has(item.path)) {
      return getMediaUrl(item.path);
    }
    return getMediaUrl(item.thumb_path || item.path);
  }

  function getVideoTileThumbSrc(item) {
    if (!item) return "";
    if (generatedVideoThumbs[item.path]) return generatedVideoThumbs[item.path];
    if (item.thumb_path) return getMediaUrl(item.thumb_path);
    return getProxiedVideoThumbUrl(item.path) || "";
  }

  async function handleVideoThumbError(e, item) {
    if (!item?.path || pendingVideoThumbs.has(item.path)) {
      if (e?.currentTarget) {
        e.currentTarget.style.display = "none";
        e.currentTarget.parentElement?.classList.add("has-load-error");
      }
      return;
    }
    pendingVideoThumbs.add(item.path);
    try {
      const dataUrl = await extractVideoFrameThumb(getMediaUrl(item.path));
      if (dataUrl) {
        generatedVideoThumbs = { ...generatedVideoThumbs, [item.path]: dataUrl };
        if (e?.currentTarget) {
          e.currentTarget.style.display = "block";
        }
        return;
      }
    } catch {}
    if (e?.currentTarget) {
      e.currentTarget.style.display = "none";
      e.currentTarget.parentElement?.classList.add("has-load-error");
    }
  }

  function handleImageError(e, item) {
    if (!fallbackImagePaths.has(item.path) && item.thumb_path && item.path && item.path !== item.thumb_path) {
      fallbackImagePaths.add(item.path);
      fallbackImagePaths = fallbackImagePaths;
      e.currentTarget.src = getLocalMediaUrl(item.path);
      return;
    }
    failedImagePaths.add(item.path);
    failedImagePaths = failedImagePaths;
    e.currentTarget.style.display = "none";
    if (e.currentTarget.parentElement) {
      e.currentTarget.parentElement.classList.add("has-load-error");
    }
  }

  function getTauriInvoke() {
    return typeof invoke === "function"
      ? invoke
      : window?.__TAURI_INTERNALS__?.invoke || (async () => null);
  }

  async function resolveMediaPermissionState() {
    if (!isMobile) {
      permissionState = "full";
      return "full";
    }
    const invokeFn = getTauriInvoke();
    const state = await invokeFn("check_media_permission_state").catch((err) => {
      console.error("[AttachesMenu] check_media_permission_state failed:", err);
      return null;
    });
    if (state === "full" || state === "limited") {
      permissionState = state;
      return state;
    }
    if (state === "denied") {
      if (permissionState !== "blocked") {
        permissionState = "denied";
      }
      return permissionState;
    }
    const ok = await invokeFn("check_media_permission").catch((err) => {
      console.error("[AttachesMenu] check_media_permission failed:", err);
      return false;
    });
    if (ok === true) {
      permissionState = "full";
    } else if (permissionState !== "blocked") {
      permissionState = "denied";
    }
    return permissionState;
  }

  async function fetchMediaPage(nextOffset) {
    const res = await getTauriInvoke()("get_recent_media", {
      limit: PAGE_SIZE,
      offset: nextOffset,
      albumId: activeAlbum?.id || "all",
      mediaType: activeAlbum?.media_type || "all",
    });
    if (!Array.isArray(res)) {
      throw new Error("Unexpected get_recent_media response");
    }
    return res;
  }

  async function loadAlbums(gen = mediaLoadGeneration) {
    try {
      const res = await getTauriInvoke()("get_media_albums");
      if (gen !== mediaLoadGeneration) return false;
      if (!Array.isArray(res)) {
        return false;
      }
      albums = res;
      return true;
    } catch (err) {
      console.error("[AttachesMenu] get_media_albums failed:", err);
      return false;
    }
  }

  async function loadRecentMedia({ skipPermissionCheck = false, refreshAlbums = false } = {}) {
    const gen = ++mediaLoadGeneration;
    let shouldCheckUnderfill = false;
    loadingRecent = true;
    loadingMore = false;
    loadMoreError = false;
    try {
      if (!skipPermissionCheck) {
        const perm = await resolveMediaPermissionState();
        if (gen !== mediaLoadGeneration) return;
        if (perm !== "full" && perm !== "limited") {
          recentMedia = [];
          albums = [];
          return;
        }
      }
      offset = 0;
      hasMore = true;
      gridScrollTop = 0;
      if (gridEl) gridEl.scrollTop = 0;

      if (refreshAlbums || albums.length === 0) {
        const albumsLoaded = await loadAlbums(gen);
        if (gen !== mediaLoadGeneration) return;
        if (
          albumsLoaded &&
          activeAlbum?.id &&
          activeAlbum.id !== "all" &&
          !albums.some((a) => a.id === activeAlbum.id)
        ) {
          activeAlbum = { id: "all", name: "Все медиа", media_type: "all" };
        }
      }

      const page = await fetchMediaPage(0);
      if (gen !== mediaLoadGeneration) return;
      recentMedia = page;
      offset = page.length;
      hasMore = page.length >= PAGE_SIZE;
      shouldCheckUnderfill = true;
    } catch (err) {
      if (gen !== mediaLoadGeneration) return;
      console.error("[AttachesMenu] loadRecentMedia failed:", err);
      recentMedia = [];
      hasMore = false;
    } finally {
      if (gen === mediaLoadGeneration) {
        loadingRecent = false;
      }
    }
    if (shouldCheckUnderfill && gen === mediaLoadGeneration) {
      await tick();
      maybeLoadMoreIfUnderfilled();
    }
  }

  async function loadMoreMedia() {
    if (loadingMore || !hasMore || loadingRecent) return;
    const gen = mediaLoadGeneration;
    loadingMore = true;
    loadMoreError = false;
    let shouldCheckUnderfill = false;
    try {
      const page = await fetchMediaPage(offset);
      if (gen !== mediaLoadGeneration) return;
      if (page.length === 0) {
        hasMore = false;
        return;
      }
      const existing = new Set(recentMedia.map((m) => m.path));
      const unique = page.filter((m) => m?.path && !existing.has(m.path));
      if (unique.length > 0) {
        recentMedia = [...recentMedia, ...unique];
      }
      offset += page.length;
      hasMore = page.length >= PAGE_SIZE;
      shouldCheckUnderfill = true;
    } catch (err) {
      if (gen !== mediaLoadGeneration) return;
      console.error("[AttachesMenu] loadMoreMedia failed:", err);
      loadMoreError = true;
    } finally {
      if (gen === mediaLoadGeneration) {
        loadingMore = false;
      }
    }
    if (shouldCheckUnderfill && gen === mediaLoadGeneration) {
      await tick();
      maybeLoadMoreIfUnderfilled();
    }
  }

  function openAlbumSelector(e) {
    if (!albums || albums.length === 0) return;
    const rect = e?.currentTarget?.getBoundingClientRect?.();
    const x = rect ? Math.max(12, Math.min(rect.left, (window.innerWidth || 360) - 272)) : 16;
    const y = rect ? rect.bottom + 6 : 120;
    openDropout(
      GalleryAlbumDropdown,
      {
        albums,
        activeAlbumId: activeAlbum?.id || "all",
        returnFocusEl: e?.currentTarget || null,
        onSelect: async (album) => {
          if (!album || album.id === activeAlbum?.id) return;
          activeAlbum = album;
          await loadRecentMedia({ skipPermissionCheck: true });
        },
      },
      { coords: { x, y } },
    );
  }

  async function handleRequestMediaPermission() {
    try {
      const invokeFn = getTauriInvoke();
      let nextState = null;
      let permError = false;
      try {
        nextState = await invokeFn("request_media_permission_state");
      } catch (err) {
        console.error("[AttachesMenu] request_media_permission_state failed:", err);
        permError = true;
      }
      if (nextState !== "full" && nextState !== "limited" && nextState !== "denied" && nextState !== "blocked") {
        console.warn("[AttachesMenu] request_media_permission_state fallback:", nextState);
        try {
          const ok = await invokeFn("request_media_permission");
          nextState = ok === true ? "full" : "denied";
        } catch (err2) {
          console.error("[AttachesMenu] request_media_permission failed:", err2);
          permError = true;
          nextState = "blocked";
        }
      }
      permissionState = nextState;
      if (permissionState === "full" || permissionState === "limited") {
        await loadRecentMedia({ skipPermissionCheck: true, refreshAlbums: true });
      } else if (permissionState === "blocked" || permError) {
        await handleOpenMediaSettings();
      }
    } catch (err) {
      console.error("[AttachesMenu] handleRequestMediaPermission failed:", err);
      await handleOpenMediaSettings();
    }
  }

  async function handleOpenMediaSettings() {
    try {
      const opened = await getTauriInvoke()("open_media_settings");
      if (!opened) {
        console.error("[AttachesMenu] open_media_settings returned false");
      }
    } catch (err) {
      console.error("[AttachesMenu] handleOpenMediaSettings failed:", err);
    }
  }

  onMount(async () => {
    await loadRecentMedia();
    if (!isMobile) return;

    unlistenResumed = await listen("app-resumed", () => {
      loadRecentMedia({ refreshAlbums: true });
    }).catch(() => null);

    handleVisibilityRefresh = () => {
      if (typeof document === "undefined" || !document.hidden) {
        loadRecentMedia({ refreshAlbums: true });
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityRefresh);
      window.addEventListener("focus", handleVisibilityRefresh);
    }
  });

  function handleSelect(type) {
    if (typeof onSelect === "function") {
      onSelect({ type });
    }
    dispatch("select", { type });
  }

  let selectedItems = [];

  function setSendAsFiles(nextVal) {
    if (sendAsFiles === nextVal) return;
    sendAsFiles = nextVal;
    showAlert(
      sendAsFiles ? "Отправится отдельными файлами" : "Отправится коллажем",
      undefined,
      undefined,
      2500,
    );
  }

  function getSelectionIndex(item, selList = selectedItems) {
    const idx = selList.findIndex((s) => s.path === item.path);
    return idx >= 0 ? idx + 1 : 0;
  }

  function toggleSelectItem(item) {
    const exists = selectedItems.some((s) => s.path === item.path);
    if (exists) {
      selectedItems = selectedItems.filter((s) => s.path !== item.path);
    } else {
      selectedItems = [...selectedItems, item];
    }
  }

  function sendSelectedItems() {
    if (selectedItems.length === 0) return;
    const mapped = mapMediaItemsToAttaches(selectedItems, sendAsFiles);
    const payload = { items: mapped, sendImmediately: true };
    selectedItems = [];
    if (typeof close === "function") close();
    if (typeof onSelect === "function") onSelect(payload);
    dispatch("select", payload);
  }

  function openEditorForItem(item) {
    const initialIndex = Math.max(
      0,
      recentMedia.findIndex((m) => m.path === item.path),
    );
    openMediaEditor({
      items: recentMedia,
      initialIndex,
      selectedItems,
      sendAsFiles,
      onToggleSendAsFiles: (nextVal) => setSendAsFiles(nextVal),
      onSelectionChange: (nextSel) => {
        selectedItems = nextSel;
      },
      onItemEdited: (origPath, editedItem) => {
        recentMedia = recentMedia.map((m) => (m.path === origPath ? editedItem : m));
      },
      onConfirm: (payload) => {
        selectedItems = [];
        if (typeof close === "function") close();
        if (typeof onSelect === "function") onSelect(payload);
        dispatch("select", payload);
      },
    });
  }

  function openCameraCapture() {
    openScreen(CameraCaptureModal, {
      onCapture: (captured) => {
        if (!captured?.path) return;
        const detail = {
          type: sendAsFiles ? "FILE" : (captured.is_video ? "VIDEO" : "PHOTO"),
          path: captured.path,
          name: captured.name,
          size: captured.size,
          mime: captured.mime,
          is_video: captured.is_video,
        };
        if (typeof onSelect === "function") onSelect(detail);
        dispatch("select", detail);
      },
    });
  }

  function handleTabClick(tab) {
    if (tab === "poll") {
      handleSelect("POLL");
      return;
    }
    if (tab === "location") {
      handleSelect("LOCATION");
      return;
    }
    if (tab === "contact") {
      handleSelect("CONTACT");
      return;
    }
    if (tab === "file") {
      openSheet(FileSendChoiceSheet, {
        onFromGallery: () => {
          setSendAsFiles(true);
          activeTab = "gallery";
        },
        onFromFileManager: () => handleSelect("FILE"),
      });
      return;
    }

    if (activeTab === tab) {
      if (tab === "gallery") handleSelect(sendAsFiles ? "FILE" : "MEDIA");
    } else {
      activeTab = tab;
    }
  }
</script>

<div
  class="attaches-bottom-sheet attaches-dropout"
  class:is-closing={isClosing}
  class:is-expanded={isExpanded}
  class:is-entered={hasEntered}
  style={currentDy !== 0 ? `transform: translate3d(0, ${currentDy > 0 ? currentDy : currentDy * 0.35}px, 0); transition: ${isDragging ? 'none' : 'transform 200ms cubic-bezier(0.1, 0.9, 0.2, 1)'};` : ''}
  on:animationend={() => (hasEntered = true)}
  on:click|stopPropagation
  on:pointerdown|stopPropagation
>
  <div
    class="sheet-handle-area"
    on:pointerdown={onHandlePointerDown}
    on:pointermove={onHandlePointerMove}
    on:pointerup={onHandlePointerUp}
    on:pointercancel={onHandlePointerUp}
  >
    <div
      class="sheet-handle bottom-sheet-handle sheet-drag-handle drag-pill"
      title="Потяните вниз, чтобы закрыть"
    ></div>
  </div>

  {#if activeTab === "gallery" && needsPermissionPrompt}
    <button type="button" class="camera-banner" on:click={openCameraCapture}>
      <div class="camera-banner-inner">
        <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
          <circle cx="12" cy="13" r="4"/>
        </svg>
        <span>Снять фото или видео</span>
      </div>
    </button>

    <div class="media-permission-section">
      <div class="permission-title">Нет доступа к файлам и медиа</div>
      <div class="permission-subtitle">
        Разрешите доступ, чтобы отправлять фотографии и видео с этого устройства
      </div>
      <div class="permission-actions-row">
        <button type="button" class="permission-action-btn" on:click={handleRequestMediaPermission}>
          Разрешить доступ
        </button>
        <button
          type="button"
          class="permission-secondary-btn"
          on:click={() => handleSelect(sendAsFiles ? "FILE" : "MEDIA")}
        >
          Выбрать из галереи
        </button>
      </div>
    </div>
  {:else if activeTab === "gallery" && hasMediaPermission}
    <div class="desktop-gallery-wrap" transition:fade={{ duration: 120 }}>
      {#if isMobile && permissionState === "limited"}
        <div class="limited-permission-bar">
          <span>Выбран частичный доступ к галерее</span>
          <button type="button" class="limited-permission-btn" on:click={handleRequestMediaPermission}>
            Изменить выбор
          </button>
        </div>
      {/if}
      <div class="gallery-top-bar">
        <div class="gallery-top-info">
          {#if albums.length > 0 && !sendAsFiles}
            <button type="button" class="gallery-album-btn" on:click={openAlbumSelector}>
              <span class="gallery-top-title">{activeAlbum?.name || "Все медиа"}</span>
              <span
                class="mask-icon gallery-album-chevron"
                style="-webkit-mask-image: url('/icons/chevron-down.svg'); mask-image: url('/icons/chevron-down.svg');"
              ></span>
            </button>
          {:else}
            <span class="gallery-top-title">{sendAsFiles ? "Отправка как файл" : (activeAlbum?.name || "Все медиа")}</span>
          {/if}
        </div>

        <div class="gallery-top-actions">
          <button
            type="button"
            class="toolbar-icon-btn"
            class:is-file-mode={sendAsFiles}
            on:click={() => setSendAsFiles(!sendAsFiles)}
            title={sendAsFiles ? "Отправится коллажем" : "Отправится отдельными файлами"}
            aria-label={sendAsFiles ? "Отправится коллажем" : "Отправится отдельными файлами"}
          >
            <span
              class="mask-icon"
              style="-webkit-mask-image: url('/icons/{sendAsFiles ? 'file' : 'gallery'}.svg'); mask-image: url('/icons/{sendAsFiles ? 'file' : 'gallery'}.svg'); width: 18px; height: 18px;"
            ></span>
          </button>

          <button
            type="button"
            class="toolbar-icon-btn"
            on:click={() => handleSelect(sendAsFiles ? "FILE" : "MEDIA")}
            title="Открыть системный выбор файлов"
            aria-label="Открыть системный выбор файлов"
          >
            <span class="mask-icon" style="-webkit-mask-image: url('/icons/image-plus.svg'); mask-image: url('/icons/image-plus.svg'); width: 18px; height: 18px;"></span>
          </button>
        </div>
      </div>

          {#if loadingRecent}
            <div class="recent-media-grid recent-skeleton-grid" class:expanded={isExpanded}>
              {#each Array(9) as _}
                <div class="recent-skeleton-cell"></div>
              {/each}
            </div>
          {:else if recentMedia.length > 0}
            <div
              class="recent-media-scroll"
              class:expanded={isExpanded}
              bind:this={gridEl}
              on:scroll={onGalleryScroll}
              on:touchstart={onGridTouchStart}
              on:touchmove={onGridTouchMove}
              on:touchend={onGridTouchEnd}
            >
              <div
                class="recent-media-grid"
                style="padding-top: {gridMetrics.padding + virtualWindow.topSpacer}px; padding-bottom: {gridMetrics.padding + virtualWindow.bottomSpacer}px;"
              >
                {#each visibleGalleryItems as entry (entry.key)}
                  {#if entry.kind === "camera"}
                    <button
                      type="button"
                      class="recent-media-cell camera-grid-tile"
                      on:click={openCameraCapture}
                      title="Снять фото или видео"
                      aria-label="Снять фото или видео"
                    >
                      <div class="camera-grid-tile-inner">
                        <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
                          <circle cx="12" cy="13" r="4"/>
                        </svg>
                      </div>
                    </button>
                  {:else if entry.kind === "skeleton"}
                    <div class="recent-skeleton-cell"></div>
                  {:else}
                    {@const item = entry.item}
                    {@const selNum = getSelectionIndex(item, selectedItems)}
                    <div
                      class="recent-media-cell"
                      class:is-selected={selNum > 0}
                      class:has-load-error={failedImagePaths.has(item.path)}
                      role="button"
                      tabindex="0"
                      on:click={() => openEditorForItem(item)}
                      on:keydown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openEditorForItem(item);
                        }
                      }}
                      title="{item.name} ({formatBytes(item.size)})"
                    >
                      <button
                        type="button"
                        class="media-select-badge"
                        class:is-selected={selNum > 0}
                        on:click|stopPropagation={() => toggleSelectItem(item)}
                        aria-label={selNum > 0 ? `Снять выбор (${selNum})` : "Выбрать"}
                      >
                        {#if selNum > 0}
                          <span>{selNum}</span>
                        {/if}
                      </button>
                      {#if item.is_video}
                        {@const vThumbSrc = getVideoTileThumbSrc(item)}
                        <div class="video-thumb-container">
                          {#if vThumbSrc}
                            <img
                              src={vThumbSrc}
                              alt={item.name}
                              class="recent-thumb-img"
                              loading="lazy"
                              decoding="async"
                              on:error={(e) => handleVideoThumbError(e, item)}
                            />
                          {:else}
                            <img
                              src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
                              alt={item.name}
                              class="recent-thumb-img"
                              on:load={() => handleVideoThumbError(null, item)}
                            />
                          {/if}
                          <div class="video-indicator">
                            <svg viewBox="0 0 24 24" class="video-indicator-svg">
                              <path fill="currentColor" d="M8 5v14l11-7z"/>
                            </svg>
                          </div>
                        </div>
                      {:else}
                        {@const imgSrc = getImageTileSrc(item)}
                        {#if imgSrc}
                          <img
                            src={imgSrc}
                            alt={item.name}
                            class="recent-thumb-img"
                            loading="lazy"
                            decoding="async"
                            on:error={(e) => handleImageError(e, item)}
                          />
                        {/if}
                      {/if}

                      <div class="media-hover-overlay">
                        <span class="media-cell-name">{item.name}</span>
                        {#if item.size}
                          <span class="media-cell-size">{formatBytes(item.size)}</span>
                        {/if}
                      </div>
                    </div>
                  {/if}
                {/each}
              </div>
              {#if loadMoreError && hasMore && !loadingMore}
                <div class="gallery-load-more-retry">
                  <button
                    type="button"
                    class="gallery-retry-btn"
                    on:click={() => {
                      loadMoreError = false;
                      loadMoreMedia();
                    }}
                  >
                    Повторить загрузку
                  </button>
                </div>
              {/if}
            </div>
          {:else}
            <!-- Empty state if no media in Pictures / Downloads -->
            <div class="desktop-empty-gallery">
              <div class="empty-gallery-icon">
                <span class="mask-icon" style="-webkit-mask-image: url('/icons/gallery.svg'); mask-image: url('/icons/gallery.svg'); width: 34px; height: 34px; background-color: #8a8d9b;"></span>
              </div>
              <div class="empty-gallery-text">
                В папках «Изображения» и «Загрузки» не найдено недавних файлов
              </div>
              <button
                type="button"
                class="desktop-main-action-btn primary"
                on:click={() => handleSelect(sendAsFiles ? "FILE" : "MEDIA")}
              >
                <span class="mask-icon action-btn-icon" style="-webkit-mask-image: url('/icons/image-plus.svg'); mask-image: url('/icons/image-plus.svg'); width: 18px; height: 18px; background-color: #ffffff;"></span>
                <span>Выбрать фото или видео</span>
              </button>
            </div>
          {/if}

          <div class="desktop-sub-actions">
            <button
              type="button"
              class="desktop-secondary-btn"
              on:click={() => handleSelect("FILE")}
            >
              <span class="mask-icon" style="-webkit-mask-image: url('/icons/file.svg'); mask-image: url('/icons/file.svg'); width: 15px; height: 15px; background-color: #8a8d9b;"></span>
              <span>Отправить без сжатия (как файл)</span>
            </button>
          </div>
    </div>
  {/if}

  {#if selectedItems.length > 0}
    <div class="selected-send-bar">
      <button type="button" class="selected-send-btn" on:click={sendSelectedItems}>
        <span>{sendAsFiles ? "Отправить файлами" : "Отправить"}</span>
        <span class="selected-send-count">{selectedItems.length}</span>
      </button>
    </div>
  {/if}

  <div class="sheet-tabs-bar" on:wheel|nonpassive={onTabsWheel}>
      <button
        type="button"
        class="sheet-tab-btn"
        class:active={activeTab === "gallery"}
        on:click={() => handleTabClick("gallery")}
      >
        <span class="mask-icon tab-icon" style="-webkit-mask-image: url('/icons/gallery.svg'); mask-image: url('/icons/gallery.svg'); width: 22px; height: 22px;"></span>
        <span class="tab-label">Галерея</span>
      </button>

      <button
        type="button"
        class="sheet-tab-btn"
        class:active={activeTab === "file"}
        on:click={() => handleTabClick("file")}
      >
        <span class="mask-icon tab-icon" style="-webkit-mask-image: url('/icons/file.svg'); mask-image: url('/icons/file.svg'); width: 22px; height: 22px;"></span>
        <span class="tab-label">Файл</span>
      </button>

      <button
        type="button"
        class="sheet-tab-btn"
        class:active={activeTab === "poll"}
        on:click={() => handleTabClick("poll")}
      >
        <span class="mask-icon tab-icon" style="-webkit-mask-image: url('/icons/poll.svg'); mask-image: url('/icons/poll.svg'); width: 22px; height: 22px;"></span>
        <span class="tab-label">Опрос</span>
      </button>

      <button
        type="button"
        class="sheet-tab-btn"
        class:active={activeTab === "location"}
        on:click={() => handleTabClick("location")}
      >
        <span class="mask-icon tab-icon" style="-webkit-mask-image: url('/icons/location.svg'); mask-image: url('/icons/location.svg'); width: 22px; height: 22px;"></span>
        <span class="tab-label">Место</span>
      </button>

      <button
        type="button"
        class="sheet-tab-btn"
        class:active={activeTab === "contact"}
        on:click={() => handleTabClick("contact")}
      >
        <span class="mask-icon tab-icon" style="-webkit-mask-image: url('/icons/user.svg'); mask-image: url('/icons/user.svg'); width: 22px; height: 22px;"></span>
        <span class="tab-label">Контакт</span>
      </button>

      {#each $pluginAttachActions as item (item.id)}
        <button
          type="button"
          class="sheet-tab-btn"
          on:click={() => {
            const targetChatId = chatId;
            handleClose();
            if (typeof item.options?.onClick === "function") {
              item.options.onClick({ chatId: targetChatId });
            }
          }}
        >
          <span class="plugin-tab-icon">
            {@html item.html}
          </span>
          <span class="tab-label">{item.options?.label || "Плагин"}</span>
        </button>
      {/each}
    </div>
</div>

<style>
  .camera-banner {
    width: 100%;
    height: 112px;
    border-radius: 16px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-secondary);
    color: var(--text-primary);
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 12px;
    cursor: pointer;
    transition: background 0.15s ease;
    flex-shrink: 0;
  }

  .camera-banner:hover,
  .camera-banner:active {
    background: var(--bg-hover);
  }

  .camera-banner-inner {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    color: var(--text-secondary);
  }

  .attaches-bottom-sheet {
    position: relative;
    width: 100%;
    max-width: 540px;
    max-height: calc(100vh - 24px - var(--safe-top, 0px));
    max-height: calc(100dvh - 24px - var(--safe-top, 0px));
    margin: 0 auto;
    background: var(--bg-sheet);
    border-top-left-radius: 20px;
    border-top-right-radius: 20px;
    padding: 0 calc(16px + var(--safe-right, 0px)) calc(12px + var(--safe-bottom, 0px)) calc(16px + var(--safe-left, 0px));
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    user-select: none;
    animation: sheetSlideUp 220ms cubic-bezier(0.1, 0.9, 0.2, 1) forwards;
    border: 1px solid var(--border-subtle);
    border-bottom: none;
    touch-action: pan-y;
    will-change: transform;
    transition: height 220ms cubic-bezier(0.2, 0.9, 0.2, 1), max-height 220ms cubic-bezier(0.2, 0.9, 0.2, 1), border-radius 220ms ease;
  }

  .attaches-bottom-sheet.is-expanded {
    height: 100vh;
    height: 100dvh;
    max-height: 100vh;
    max-height: 100dvh;
    max-width: 100%;
    border-top-left-radius: 0;
    border-top-right-radius: 0;
    border-left: none;
    border-right: none;
    padding-top: var(--safe-top, 0px);
  }

  .attaches-bottom-sheet::after {
    content: "";
    position: absolute;
    left: -1px;
    right: -1px;
    top: 100%;
    height: 120px;
    background: inherit;
    pointer-events: none;
  }

  .attaches-bottom-sheet.is-entered {
    animation: none;
  }

  @keyframes sheetSlideUp {
    from {
      transform: translate3d(0, 100%, 0);
    }
    to {
      transform: translate3d(0, 0, 0);
    }
  }

  .sheet-handle-area {
    width: 100%;
    padding: 10px 0 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: grab;
    touch-action: none;
  }

  .sheet-handle-area:active {
    cursor: grabbing;
  }

  .sheet-handle {
    width: 40px;
    height: 4px;
    background: var(--text-subtle);
    border-radius: 2px;
    flex-shrink: 0;
    transition: background 0.15s ease, width 0.15s ease;
  }

  .sheet-handle-area:hover .sheet-handle {
    background: var(--text-muted);
    width: 44px;
  }

  .media-permission-section {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 8px 12px 22px;
  }

  .permission-title {
    font-size: var(--font-size-headline, 17px);
    font-weight: 600;
    color: var(--text-primary);
    margin-bottom: 6px;
  }

  .permission-subtitle {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--text-muted);
    line-height: 1.4;
    margin-bottom: 18px;
    max-width: 320px;
  }

  .permission-action-btn {
    background: var(--accent-primary);
    color: var(--accent-contrast);
    border: none;
    border-radius: 999px;
    padding: 11px 28px;
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 600;
    cursor: pointer;
    transition: opacity 0.15s ease;
  }

  .permission-action-btn:hover {
    opacity: 0.9;
  }

  .permission-actions-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }

  .permission-secondary-btn {
    background: var(--bg-surface-secondary);
    color: var(--text-primary);
    border: 1px solid var(--border-subtle);
    border-radius: 999px;
    padding: 11px 20px;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    cursor: pointer;
  }

  .permission-secondary-btn:hover {
    background: var(--bg-hover);
  }

  .limited-permission-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 12px;
    margin: 0 12px 6px;
    border-radius: 10px;
    background: var(--bg-surface-secondary);
    color: var(--text-muted);
    font-size: var(--font-size-caption-dynamic, 12px);
  }

  .limited-permission-btn {
    border: none;
    background: transparent;
    color: var(--accent-primary);
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 600;
    cursor: pointer;
    padding: 2px 4px;
    white-space: nowrap;
  }

  .desktop-gallery-wrap {
    display: flex;
    flex-direction: column;
    width: 100%;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    margin-bottom: 8px;
  }

  .gallery-top-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
    min-width: 0;
    flex-shrink: 0;
  }

  .gallery-top-info {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
  }

  .gallery-top-title {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    color: var(--text-primary);
    letter-spacing: 0.2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .gallery-album-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    padding: 4px 8px;
    margin-left: -8px;
    border: none;
    border-radius: 10px;
    background: transparent;
    color: var(--text-primary);
    cursor: pointer;
    transition: background 0.15s ease;
  }

  .gallery-album-btn:hover,
  .gallery-album-btn:active {
    background: var(--bg-hover);
  }

  .gallery-album-chevron {
    width: 14px;
    height: 14px;
    background-color: var(--text-muted);
    flex-shrink: 0;
  }

  .gallery-top-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .toolbar-icon-btn {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    border: none;
    background: var(--bg-surface-secondary);
    color: var(--text-primary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .toolbar-icon-btn:hover {
    background: var(--bg-hover);
  }

  .toolbar-icon-btn.is-file-mode {
    background: var(--accent-primary);
    color: var(--accent-contrast);
  }

  .toolbar-icon-btn .mask-icon {
    background-color: currentColor;
  }

  .media-select-badge {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 2px solid var(--accent-contrast);
    background: var(--bg-overlay);
    color: var(--accent-contrast);
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    cursor: pointer;
    z-index: 3;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .media-select-badge.is-selected {
    background: var(--accent-primary);
    border-color: var(--accent-primary);
  }

  .recent-media-cell.is-selected {
    outline: 2px solid var(--accent-primary);
    outline-offset: -2px;
  }

  .selected-send-bar {
    padding: 8px 0 4px;
    display: flex;
    justify-content: center;
    flex-shrink: 0;
  }

  .selected-send-btn {
    width: 100%;
    padding: 11px 18px;
    border-radius: 12px;
    border: none;
    background: var(--accent-primary);
    color: var(--accent-contrast);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    cursor: pointer;
    transition: opacity 0.15s ease;
  }

  .selected-send-btn:hover {
    opacity: 0.92;
  }

  .selected-send-count {
    background: rgba(255, 255, 255, 0.22);
    border-radius: 999px;
    padding: 1px 8px;
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 700;
  }

  .recent-media-scroll {
    max-height: 220px;
    overflow-y: auto;
    overflow-x: hidden;
    width: 100%;
    overscroll-behavior: contain;
  }

  .recent-media-scroll.expanded {
    flex: 1;
    min-height: 0;
    max-height: none;
  }

  .recent-media-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    grid-auto-rows: max-content;
    align-content: start;
    gap: 6px;
    padding: 2px;
    box-sizing: border-box;
    width: 100%;
  }

  @media (max-width: 520px) {
    .gallery-top-bar {
      gap: 8px;
    }

    .gallery-top-info {
      gap: 6px;
    }

    .gallery-top-title {
      font-size: var(--font-size-subtitle-dynamic, 13px);
    }

    .recent-media-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 2px;
      padding: 0;
    }

    .recent-media-cell,
    .recent-skeleton-cell {
      border-radius: 2px;
    }
  }

  .camera-grid-tile {
    background: var(--bg-surface-secondary) !important;
    border-color: var(--border-subtle) !important;
    color: var(--text-primary);
  }

  .camera-grid-tile-inner {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-primary);
  }

  .recent-media-cell,
  .recent-skeleton-cell {
    position: relative;
    width: 100%;
    aspect-ratio: 1 / 1;
    min-width: 0;
    border-radius: 10px;
    overflow: hidden;
    background: var(--bg-surface-secondary);
    border: 1px solid var(--border-subtle);
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    display: block;
  }

  .recent-media-cell {
    cursor: pointer;
    transition: transform 0.15s ease, border-color 0.15s ease;
  }

  .recent-media-cell:hover {
    filter: brightness(1.08);
    border-color: rgba(56, 189, 248, 0.5);
    z-index: 2;
  }

  .recent-media-cell:active {
    transform: scale(0.97);
  }

  .recent-thumb-img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    pointer-events: none;
    transition: opacity 0.2s ease;
  }

  .video-thumb-container {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-surface-secondary);
  }

  .video-indicator {
    position: absolute;
    bottom: 5px;
    right: 5px;
    background: rgba(0, 0, 0, 0.7);
    border-radius: 50%;
    width: 20px;
    height: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .video-indicator-svg {
    width: 10px;
    height: 10px;
    color: #ffffff;
    margin-left: 1px;
  }

  .media-hover-overlay {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    padding: 3px 5px;
    background: linear-gradient(to top, rgba(0, 0, 0, 0.75), transparent);
    display: flex;
    flex-direction: column;
    opacity: 0;
    transition: opacity 0.15s ease;
    pointer-events: none;
  }

  .recent-media-cell:hover .media-hover-overlay {
    opacity: 1;
  }

  .media-cell-name {
    font-size: var(--font-size-meta-dynamic, 10px);
    color: #ffffff;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    line-height: 1.2;
  }

  .media-cell-size {
    font-size: 9px;
    color: rgba(255, 255, 255, 0.7);
    line-height: 1.1;
  }

  .recent-skeleton-grid {
    overflow: hidden;
  }

  .recent-skeleton-cell {
    animation: skeleton-pulse 1.4s ease-in-out infinite;
  }

  @keyframes skeleton-pulse {
    0%, 100% { opacity: 0.4; }
    50% { opacity: 0.8; }
  }

  .desktop-empty-gallery {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 20px 8px 16px;
    gap: 12px;
  }

  .empty-gallery-icon {
    width: 54px;
    height: 54px;
    border-radius: 16px;
    background: var(--bg-surface-secondary);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .empty-gallery-text {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--text-muted);
    max-width: 280px;
    line-height: 1.4;
  }

  .desktop-sub-actions {
    margin-top: 10px;
    display: flex;
    align-items: center;
  }

  .desktop-secondary-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: transparent;
    border: none;
    color: var(--text-muted);
    font-size: var(--font-size-subtitle-dynamic, 13px);
    cursor: pointer;
    padding: 6px 4px;
    border-radius: 8px;
    transition: color 0.15s ease;
  }

  .desktop-secondary-btn:hover {
    color: var(--text-primary);
  }

  .desktop-secondary-btn:hover .mask-icon {
    background-color: var(--text-primary) !important;
  }

  .desktop-main-action-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 12px 20px;
    border-radius: 12px;
    border: none;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .desktop-main-action-btn.primary {
    background: var(--accent-primary);
    color: var(--accent-contrast);
  }

  .desktop-main-action-btn.primary:hover {
    opacity: 0.92;
    transform: translateY(-1px);
  }

  .sheet-tabs-bar {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 4px;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    border-top: 1px solid var(--border-subtle);
    padding: 10px 4px 0;
    margin-top: 4px;
    min-height: 58px;
    flex-shrink: 0;
  }

  .sheet-tabs-bar::-webkit-scrollbar {
    display: none;
  }

  .sheet-tab-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 6px 10px;
    border-radius: 12px;
    transition: all 0.15s ease;
    flex: 1 0 auto;
    min-width: 64px;
  }

  .sheet-tab-btn:hover {
    background: var(--bg-hover);
  }

  .sheet-tab-btn .tab-icon {
    background-color: var(--text-muted);
    transition: background-color 0.15s ease;
  }

  .sheet-tab-btn .plugin-tab-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    background: transparent;
    color: var(--text-muted);
    transition: color 0.15s ease;
  }

  .sheet-tab-btn .tab-label {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-muted);
    transition: color 0.15s ease;
  }

  .sheet-tab-btn.active .tab-icon {
    background-color: var(--accent-primary);
  }

  .sheet-tab-btn.active .tab-label {
    color: var(--accent-primary);
    font-weight: 500;
  }

  .gallery-load-more-retry {
    display: flex;
    justify-content: center;
    padding: 12px 0 8px;
  }

  .gallery-retry-btn {
    padding: 7px 14px;
    border-radius: 10px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-secondary);
    color: var(--text-primary);
    font-size: var(--font-size-caption-dynamic, 13px);
    cursor: pointer;
  }

  .gallery-retry-btn:hover {
    background: var(--bg-hover);
  }
</style>