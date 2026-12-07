<script>
  import { invoke } from "@tauri-apps/api/core";
  import { openStoryComposer } from "$lib/stores/stories";
  import { getCurrentAccount } from "$lib/stores/accounts";
  import { sanitizeAndBakeWallpaper } from "$lib/utils/wallpaperImage";
  import { horizontalWheel } from "$lib/utils/horizontalWheel";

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

  $: currentItem = localItems[currentIndex] || null;
  $: currentSelNum = currentItem ? getSelectionIndex(currentItem, localSelected) : 0;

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
  }

  function handleToggleFileMode() {
    localSendAsFiles = !localSendAsFiles;
    if (typeof onToggleSendAsFiles === "function") {
      onToggleSendAsFiles(localSendAsFiles);
    }
  }

  function replaceFileExtension(name, nextExt) {
    if (!name || typeof name !== "string") return `edited.${nextExt}`;
    const dotIdx = name.lastIndexOf(".");
    const base = dotIdx > 0 ? name.slice(0, dotIdx) : name;
    return `${base}.${nextExt}`;
  }

  function applyEditedResult(item, { path, isVideo }) {
    const nextIsVideo = Boolean(isVideo);
    const nextMime = nextIsVideo ? "video/mp4" : "image/jpeg";
    const nextName = replaceFileExtension(item.name, nextIsVideo ? "mp4" : "jpg");
    const editedItem = {
      ...item,
      path,
      thumb_path: path,
      name: nextName,
      is_video: nextIsVideo,
      mime_type: nextMime,
    };
    localItems = localItems.map((m) => (m.path === item.path ? editedItem : m));
    if (typeof onItemEdited === "function") {
      onItemEdited(item.path, editedItem);
    }
    const wasSelected = localSelected.some(
      (s) => s.path === item.path || s.path === editedItem.path,
    );
    if (wasSelected) {
      syncSelection(
        localSelected.map((s) =>
          s.path === item.path || s.path === editedItem.path ? editedItem : s,
        ),
      );
    } else {
      syncSelection([...localSelected, editedItem]);
    }
  }

  function openToolEditor(initialDrawer = "none") {
    if (!currentItem) return;
    const item = currentItem;
    openStoryComposer({
      attach: {
        path: item.path,
        localPath: item.path,
        type: item.is_video ? "VIDEO" : "PHOTO",
        _type: item.is_video ? "VIDEO" : "PHOTO",
        mime: item.mime_type,
        name: item.name,
        size: item.size,
      },
      initialDrawer,
      onSave: ({ path, isVideo }) => applyEditedResult(item, { path, isVideo }),
    });
  }

  let isSendingBg = false;

  async function handleSendClick() {
    if (isSendingBg) return;
    let toSend = localSelected.length > 0 ? localSelected : currentItem ? [currentItem] : [];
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
    currentIndex = idx;
    dragDeltaX = 0;
  }

  function onPagerPointerDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    isSwiping = true;
    dragStartX = e.clientX;
    dragDeltaX = 0;
  }

  function onPagerPointerMove(e) {
    if (!isSwiping) return;
    dragDeltaX = e.clientX - dragStartX;
  }

  function onPagerPointerUp() {
    if (!isSwiping) return;
    isSwiping = false;
    if (dragDeltaX < -55 && currentIndex < localItems.length - 1) {
      currentIndex += 1;
    } else if (dragDeltaX > 55 && currentIndex > 0) {
      currentIndex -= 1;
    }
    dragDeltaX = 0;
  }

  function handleKeydown(e) {
    if (e.key === "ArrowLeft") goToIndex(currentIndex - 1);
    else if (e.key === "ArrowRight") goToIndex(currentIndex + 1);
    else if (e.key === "Escape" && typeof close === "function") close();
  }
</script>

<svelte:window on:keydown={handleKeydown} />

<div class="media-edit-screen">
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
      style="transform: translate3d({dragDeltaX}px, 0, 0); transition: {isSwiping ? 'none' : 'transform 180ms ease-out'};"
    >
      {#if currentItem}
        {#key currentItem.path}
          {#if currentItem.is_video}
            <!-- svelte-ignore a11y-media-has-caption -->
            <video
              src={getMediaUrl(currentItem.path)}
              poster={currentItem.thumb_path ? getMediaUrl(currentItem.thumb_path) : "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"}
              class="pager-media"
              controls
              playsinline
              muted={Boolean(mutedMap[currentItem.path])}
            ></video>
          {:else}
            <img
              src={getMediaUrl(currentItem.path)}
              alt={currentItem.name}
              class="pager-media"
              draggable="false"
            />
          {/if}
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

  <!-- Bottom Container (matches MediaEditScreen.java + SelectedMediaBottomBarWidget.java) -->
  <div class="editor-bottom-container">
    <div class="editor-actions-row">
      <div class="editor-tools-center">
        <button
          type="button"
          class="tool-circle-btn"
          on:click={() => openToolEditor("crop")}
          title="Кадрировать"
          aria-label="Кадрировать"
        >
          <img src="/icons/stories/crop.svg" alt="" width="20" height="20" />
        </button>

        <button
          type="button"
          class="tool-circle-btn"
          on:click={() => openToolEditor("drawing")}
          title="Рисовать"
          aria-label="Рисовать"
        >
          <img src="/icons/stories/pencil.svg" alt="" width="20" height="20" />
        </button>

        <button
          type="button"
          class="tool-circle-btn"
          on:click={() => openToolEditor("stickers")}
          title="Стикеры и эмодзи"
          aria-label="Стикеры и эмодзи"
        >
          <img src="/icons/smile.svg" alt="" width="20" height="20" />
        </button>

        <button
          type="button"
          class="tool-circle-btn"
          on:click={() => openToolEditor("text")}
          title="Текст и эффекты"
          aria-label="Текст и эффекты"
        >
          <img src="/icons/stories/text.svg" alt="" width="20" height="20" />
        </button>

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
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14H6L5 6" />
            <path d="M10 11v6M14 11v6" />
          </svg>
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
              <img src={getMediaUrl(sel.thumb_path || sel.path)} alt="" class="strip-thumb-img" />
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
    font-size: 14px;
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
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
    background: var(--bg-surface, rgba(255, 255, 255, 0.08));
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }

  .bg-switch-pill.is-active {
    background: rgba(36, 139, 254, 0.22);
    border-color: var(--accent-primary, #248bfe);
    color: #fff;
  }

  .bg-switch-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.7;
  }

  .bg-switch-pill.is-active .bg-switch-dot {
    background: #248bfe;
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
    touch-action: pan-y;
  }

  .pager-track {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .pager-media {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    display: block;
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
    justify-content: center;
    gap: 10px;
    flex: 1;
  }

  .tool-circle-btn {
    width: 38px;
    height: 38px;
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

  .tool-circle-btn:hover {
    background: var(--bg-hover);
    transform: scale(1.05);
  }

  .tool-circle-btn.is-active {
    background: var(--accent-primary);
  }

  .numeric-check-btn {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 2px solid var(--text-muted);
    background: transparent;
    color: var(--accent-contrast);
    font-size: 13px;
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
    font-size: 14px;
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
