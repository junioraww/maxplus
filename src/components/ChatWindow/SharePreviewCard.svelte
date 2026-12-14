<script>
  import { onDestroy } from "svelte";
  import { openLinkWithPolicy, openLinkContextMenu } from "$lib/utils/linkHandler";
  import { previewDataToBlobUrl } from "$lib/utils/images";

  export let attach = {};
  export let isMe = false;
  export let hasText = false;
  export let checkResult = 0;
  export let selectionMode = false;

  function extractHost(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return "";
    try {
      const normalized = rawUrl.includes("://") ? rawUrl : `https://${rawUrl}`;
      return new URL(normalized).hostname.replace(/^www\./i, "");
    } catch {
      return "";
    }
  }

  $: url = String(attach?.url || attach?.link || attach?.shareUrl || "").trim();
  $: host = String(attach?.host || extractHost(url)).trim();
  $: title = String(attach?.title || "").trim();
  $: description = String(attach?.description || "").trim();
  $: image = attach?.image || null;
  $: imageUrl = image?.baseUrl || image?.url || previewDataToBlobUrl(image?.previewData) || "";
  $: titleIsOnlyUrl =
    !title ||
    title === url ||
    title === host ||
    title.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "") ===
      url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "");
  $: hasContent = Boolean(imageUrl || description || !titleIsOnlyUrl);

  function shouldUseLargeImage(w, h) {
    const width = Number(w) || 0;
    const height = Number(h) || 0;
    if (!width && !height) return false;
    if (Math.abs(width - height) <= 4 && width <= 512) return false;
    return width * 2 >= 840 || height * 2 >= 840;
  }

  let measuredLarge = null;
  $: explicitLarge =
    image?.width && image?.height
      ? shouldUseLargeImage(image.width, image.height)
      : null;
  $: isLargeImage = Boolean(
    imageUrl && (explicitLarge !== null ? explicitLarge : Boolean(measuredLarge))
  );

  function handleImgLoad(e) {
    if (explicitLarge !== null) return;
    const img = e.currentTarget;
    if (!img) return;
    measuredLarge = shouldUseLargeImage(img.naturalWidth, img.naturalHeight);
  }

  let longPressTimer = null;
  let didLongPress = false;
  let startX = 0;
  let startY = 0;

  function handlePointerDown(e) {
    if (selectionMode) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    startX = e.clientX;
    startY = e.clientY;
    didLongPress = false;
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => {
      didLongPress = true;
      if (url) {
        openLinkContextMenu(url, { clientX: e.clientX, clientY: e.clientY, checkResult });
      }
    }, 450);
  }

  function handlePointerMove(e) {
    if (!longPressTimer) return;
    if (Math.abs(e.clientX - startX) > 8 || Math.abs(e.clientY - startY) > 8) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  function handlePointerUp() {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }

  function handleContextMenu(e) {
    if (selectionMode || !url) return;
    e.preventDefault();
    e.stopPropagation();
    clearTimeout(longPressTimer);
    longPressTimer = null;
    openLinkContextMenu(url, { clientX: e.clientX, clientY: e.clientY, checkResult });
  }

  async function handleClick(e, fromKeyboard = false) {
    if (selectionMode) return;
    e.stopPropagation();
    if (!fromKeyboard && didLongPress) {
      didLongPress = false;
      return;
    }
    if (!fromKeyboard) {
      didLongPress = false;
    }
    if (!url) return;
    await openLinkWithPolicy(url, { checkResult });
  }

  onDestroy(() => {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  });

  function handleKeyDown(e) {
    if (selectionMode) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleClick(e, true);
    }
  }
</script>

{#if hasContent}
  <div
    class="share-preview-card"
    class:is-me={isMe}
    class:has-text={hasText}
    class:is-large={isLargeImage}
    role="button"
    tabindex="0"
    on:pointerdown={handlePointerDown}
    on:pointermove={handlePointerMove}
    on:pointerup={handlePointerUp}
    on:pointercancel={handlePointerUp}
    on:pointerleave={handlePointerUp}
    on:touchstart|stopPropagation
    on:contextmenu={handleContextMenu}
    on:click={handleClick}
    on:keydown={handleKeyDown}
  >
    {#if isLargeImage && imageUrl}
      <div class="share-large-media">
        <img
          src={imageUrl}
          alt={title || host || "Превью ссылки"}
          class="share-large-img"
          loading="lazy"
          on:load={handleImgLoad}
        />
      </div>
      {#if host || title || description}
        <div class="share-text-stack is-large-text">
          {#if host}
            <div class="share-host">{host}</div>
          {/if}
          {#if title}
            <div class="share-title">{title}</div>
          {/if}
          {#if description}
            <div class="share-description">{description}</div>
          {/if}
        </div>
      {/if}
    {:else}
      <div class="share-compact-row">
        <div class="share-text-stack">
          {#if host}
            <div class="share-host">{host}</div>
          {/if}
          {#if title}
            <div class="share-title">{title}</div>
          {/if}
          {#if description}
            <div class="share-description">{description}</div>
          {/if}
        </div>
        {#if imageUrl}
          <div class="share-thumb-box">
            <img
              src={imageUrl}
              alt=""
              class="share-thumb-img"
              loading="lazy"
              on:load={handleImgLoad}
            />
          </div>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .share-preview-card {
    --_bg: var(--msg-share-in-bg);
    --_border: var(--msg-share-in-border);
    --_hover: var(--msg-share-in-hover);
    --_active: var(--msg-share-in-active);
    --_title: var(--msg-share-in-title);
    --_meta: var(--msg-share-in-meta);

    display: flex;
    flex-direction: column;
    width: 320px;
    max-width: 100%;
    box-sizing: border-box;
    border-radius: var(--msg-share-radius, 12px);
    border: 1px solid var(--_border);
    background-color: var(--_bg);
    overflow: hidden;
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 0.15s ease;
  }

  .share-preview-card.has-text {
    margin-top: 6px;
  }

  .share-preview-card.is-me {
    --_bg: var(--msg-share-out-bg);
    --_border: var(--msg-share-out-border);
    --_hover: var(--msg-share-out-hover);
    --_active: var(--msg-share-out-active);
    --_title: var(--msg-share-out-title);
    --_meta: var(--msg-share-out-meta);
  }

  .share-preview-card:hover {
    background-color: var(--_hover);
  }

  .share-preview-card:active {
    background-color: var(--_active);
  }

  .share-large-media {
    width: 100%;
    height: 128px;
    overflow: hidden;
    flex-shrink: 0;
  }

  .share-large-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .share-compact-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px;
    min-height: 48px;
    box-sizing: border-box;
  }

  .share-text-stack {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .share-text-stack.is-large-text {
    padding: 8px;
  }

  .share-host {
    font-size: 10px;
    line-height: 12px;
    letter-spacing: 0.03em;
    font-weight: var(--font-weight-medium, 500);
    color: var(--_meta);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .share-title {
    font-size: 14px;
    line-height: 18px;
    letter-spacing: 0.01em;
    font-weight: var(--font-weight-medium, 500);
    color: var(--_title);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }

  .share-description {
    font-size: 14px;
    line-height: 18px;
    letter-spacing: 0.01em;
    font-weight: var(--font-weight-normal, 400);
    color: var(--_meta);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }

  .share-thumb-box {
    width: 32px;
    height: 32px;
    border-radius: 6px;
    overflow: hidden;
    flex-shrink: 0;
  }

  .share-thumb-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
</style>
