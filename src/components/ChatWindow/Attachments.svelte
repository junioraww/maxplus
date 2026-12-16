<script>
  import { convertFileSrc, invoke } from '@tauri-apps/api/core';
  import { openPath, openUrl } from "@tauri-apps/plugin-opener";
  import { openProfile } from "$lib/stores/session";
  import { get } from 'svelte/store';

  import {
    buildStableMediaKey,
    getAssetUrl,
    getProxiedMediaUrl,
    invalidateCachedAsset,
    previewDataToBlobUrl,
  } from "$lib/utils/images";
  import API from "$lib/stores/api";
  import { getCurrentAccount } from "$lib/stores/accounts";
  import { getChatSettings } from "$lib/stores/messages";
  import { autoDownloadEncryptedMedia } from "$lib/stores/clientSettings";
  import StickerMedia from "$components/ChatWindow/Stickers/StickerMedia.svelte";
  import VoiceBubble from "$components/ChatWindow/VoiceBubble.svelte";
  import VideoNoteBubble from "$components/ChatWindow/VideoNoteBubble.svelte";
  import CallBubble from "$components/ChatWindow/CallBubble.svelte";
  import PollBubble from "$components/ChatWindow/PollBubble.svelte";
  import FileAttachCard from "$components/ChatWindow/FileAttachCard.svelte";
  import SharePreviewCard from "$components/ChatWindow/SharePreviewCard.svelte";
  import { downloadRemoteFile, downloadAndDecryptFile } from "$lib/utils/fileTransfer";
  import { classifyFile } from "$lib/utils/fileTypeUtils";
  import { AUDIO_EXTENSIONS } from "$lib/utils/mediaUtils";
  import { playMedia, getMediaIdentifier } from "$lib/stores/mediaPlayback";
  import { getElementCheckResult } from "$lib/utils/linkHandler";

  export let getFile;
  export let attaches;
  export let handleMediaClick;
  export let chatId = null;
  export let messageId = null;
  export let isMe = false;
  export let mediaOnly = false;
  export let hasText = false;
  export let elements = [];
  export let selectionMode = false;

  function formatDuration(msRaw) {
    const totalSec = Math.max(0, Math.round((Number(msRaw) || 0) / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  let downloadingMap = {};
  let downloadProgressMap = {};
  let filePreviewUrls = {};
  const pendingPreviewIds = new Set();

  function resolveFilePreviewSrc(attach) {
    if (!attach) return null;
    if (attach.localPath) return convertFileSrc(attach.localPath);
    if (attach.previewData) return getPlaceholderUrl(attach.previewData);
    if (attach.baseUrl || attach.url) return getProxiedMediaUrl(attach.baseUrl || attach.url);

    const fid = attach.fileId || attach.encryptedAttach?.fileId;
    if (!fid || hasText || attach.isEncryptedMedia) return null;
    if (filePreviewUrls[fid]) return filePreviewUrls[fid];

    const info = classifyFile(attach.name || "", attach.mime || "");
    if (info.isImage && typeof getFile === "function" && !pendingPreviewIds.has(fid)) {
      pendingPreviewIds.add(fid);
      getFile(fid)
        .then(async (res) => {
          if (!res?.url) return;
          const resolved = await getAssetUrl(res.url).catch(() => null);
          const finalSrc = resolved || getProxiedMediaUrl(res.url);
          if (finalSrc) {
            filePreviewUrls = {
              ...filePreviewUrls,
              [fid]: finalSrc,
            };
          }
        })
        .catch(() => {});
    }
    return null;
  }

  $: mediaAttaches = (attaches || []).filter(
    (a) => {
      const t = a._type || a.type;
      return t === "PHOTO" || t === "VIDEO" || t === "FILE" || t === "AUDIO";
    }
  );
  $: mediaItems = mediaAttaches.filter(a => {
    const t = a._type || a.type;
    return t === "PHOTO" || (t === "VIDEO" && a.videoType !== 1 && !a.isNote);
  });

  function getPlaceholderUrl(previewData) {
    return previewDataToBlobUrl(previewData);
  }

  function lazyLoad(node, param) {
    let cancelled = false;
    let currentKey = null;
    let currentSrc = null;
    let currentStableKey = null;
    let isInView = false;
    let observer;

    if (!node.src || node.src.startsWith("data:")) {
      node.style.opacity = "0";
    }

    const resolveParam = (p) => {
      if (p && typeof p === "object") {
        return { src: p.src || null, stableKey: p.stableKey || null };
      }
      return { src: p || null, stableKey: null };
    };

    async function load(targetParam) {
      const { src: targetSrc, stableKey } = resolveParam(targetParam);
      const effKey = stableKey || targetSrc;
      if (!targetSrc) return;
      if (effKey === currentKey && node.dataset.realLoaded === "1") {
        currentSrc = targetSrc;
        currentStableKey = stableKey;
        return;
      }
      currentKey = effKey;
      currentSrc = targetSrc;
      currentStableKey = stableKey;
      const url = await getAssetUrl(targetSrc, null, stableKey).catch(() => null);
      if (cancelled || effKey !== currentKey || !url) return;

      let retried = false;
      node.dataset.realLoaded = "1";
      node.onload = () => {
        node.style.opacity = "1";
      };
      node.onerror = async () => {
        if (retried || cancelled) return;
        retried = true;
        invalidateCachedAsset(currentSrc, currentStableKey);
        const freshUrl = await getAssetUrl(currentSrc, null, currentStableKey).catch(() => null);
        if (!cancelled && freshUrl) {
          node.src = freshUrl;
        }
      };
      node.src = url;
    }

    if (IntersectionObserver) {
      observer = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting) {
          isInView = true;
          load(param);
          observer.disconnect();
          observer = null;
        }
      });
      observer.observe(node);
    } else {
      isInView = true;
      load(param);
    }
    return {
      update(nextParam) {
        param = nextParam;
        if (isInView) {
          load(nextParam);
        }
      },
      destroy() {
        cancelled = true;
        if (observer) observer.disconnect();
      }
    };
  }

  let probedDimensions = {};

  function handleMediaImgLoad(attach, imgEl) {
    if (!imgEl || imgEl.dataset?.realLoaded !== "1") return;
    const src = imgEl.currentSrc || imgEl.src || "";
    if (src.startsWith("data:image/svg+xml")) return;
    recordProbedDimensions(attach, imgEl.naturalWidth, imgEl.naturalHeight);
  }

  function recordProbedDimensions(attach, natW, natH) {
    const w = Number(natW) || 0;
    const h = Number(natH) || 0;
    if (!attach || w <= 0 || h <= 0) return;
    const uid = getAttachUid(attach);
    const curW = Number(attach.width) || 0;
    const curH = Number(attach.height) || 0;
    const needsUpdate =
      curW <= 0 ||
      curH <= 0 ||
      Math.abs((curW / curH) - (w / h)) > 0.15;
    if (!needsUpdate) return;
    const prev = probedDimensions[uid];
    if (prev && prev.width === w && prev.height === h) return;
    probedDimensions = {
      ...probedDimensions,
      [uid]: { width: w, height: h },
    };
  }

  function computeLayout(items, probed = {}) {
    const n = items.length;
    if (n === 0) return { gridTemplateColumns: '', gridTemplateRows: '', items: [] };

    if (n === 1) {
      const item = items[0];
      const probedItem = probed?.[getAttachUid(item)];
      const rawW = probedItem?.width || Number(item.width) || 0;
      const rawH = probedItem?.height || Number(item.height) || 0;
      const w = rawW > 0 ? rawW : 220;
      const h = rawH > 0 ? rawH : 220;

      const maxWidth = 300;
      const maxHeight = 384;
      const minWidth = 140;
      const minHeight = 72;
      const aspect = Math.max(0.4285, Math.min(2.3333, w / h));

      let computedWidth;
      let computedHeight;
      if (aspect >= 1) {
        computedWidth = Math.min(maxWidth, Math.max(minWidth, w));
        computedHeight = Math.max(minHeight, Math.round(computedWidth / aspect));
      } else {
        computedHeight = maxHeight;
        computedWidth = Math.round(computedHeight * aspect);
        if (computedWidth > maxWidth) {
          computedWidth = maxWidth;
          computedHeight = Math.round(computedWidth / aspect);
        }
        if (computedWidth < minWidth) {
          computedWidth = minWidth;
        }
      }
      computedWidth = Math.round(computedWidth);
      computedHeight = Math.round(computedHeight);

      return {
        gridTemplateColumns: `minmax(0, ${computedWidth}px)`,
        gridTemplateRows: 'auto',
        items: [{ style: `width: ${computedWidth}px; max-width: 100%; aspect-ratio: ${computedWidth} / ${computedHeight}; height: auto;` }]
      };
    }

    if (n === 2) {
      return {
        gridTemplateColumns: '1fr 1fr',
        gridTemplateRows: '200px',
        items: [{}, {}]
      };
    }

    if (n === 3) {
      return {
        gridTemplateColumns: '2fr 1fr',
        gridTemplateRows: '150px 150px',
        items: [
          { gridColumn: '1 / 2', gridRow: '1 / 3' },
          { gridColumn: '2 / 3', gridRow: '1 / 2' },
          { gridColumn: '2 / 3', gridRow: '2 / 3' }
        ]
      };
    }

    if (n === 4) {
      return {
        gridTemplateColumns: '1fr 1fr',
        gridTemplateRows: '150px 150px',
        items: [
          { gridColumn: '1 / 2', gridRow: '1 / 2' },
          { gridColumn: '2 / 3', gridRow: '1 / 2' },
          { gridColumn: '1 / 2', gridRow: '2 / 3' },
          { gridColumn: '2 / 3', gridRow: '2 / 3' }
        ]
      };
    }

    const cols = 3;
    const rows = Math.ceil(n / cols);
    const height = 150;
    const itemsLayout = [];
    for (let i = 0; i < n; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      itemsLayout.push({
        gridColumn: `${col + 1} / ${col + 2}`,
        gridRow: `${row + 1} / ${row + 2}`
      });
    }
    return {
      gridTemplateColumns: `repeat(${cols}, 1fr)`,
      gridTemplateRows: `repeat(${rows}, ${height}px)`,
      items: itemsLayout
    };
  }

  $: layout = computeLayout(mediaItems, probedDimensions);

  async function openFile(attach) {
    if (attach.filePath) {
      try {
        await openPath(attach.filePath);
      } catch (e) {
        console.error("Failed to open file", e);
      }
    }
  }

  let encryptedMediaUrls = {};
  let downloadingEncrypted = {};

  async function ensureEncryptedMediaUrl(attach) {
    if (!attach.isEncryptedMedia) return null;
    const fid = attach.fileId || attach.encryptedAttach?.fileId;
    if (!fid) return null;

    if (attach.localPath) {
      const url = getProxiedMediaUrl(attach.localPath);
      if (encryptedMediaUrls[fid] !== url) {
        encryptedMediaUrls = { ...encryptedMediaUrls, [fid]: url };
      }
      return url;
    }

    if (encryptedMediaUrls[fid]) {
      return encryptedMediaUrls[fid];
    }

    try {
      const account = await getCurrentAccount().catch(() => null);
      const accountId = Number(account?.id || 0);
      const cached = await invoke("get_cached_file", {
        account: accountId,
        src: `enc_media_${fid}`
      }).catch(() => null);

      if (cached) {
        const url = getProxiedMediaUrl(cached);
        encryptedMediaUrls = { ...encryptedMediaUrls, [fid]: url };
        attach.localPath = cached;
        attach.baseUrl = url;
        return url;
      }
    } catch (_) {}

    if ($autoDownloadEncryptedMedia && !downloadingEncrypted[fid]) {
      downloadAndCacheEncrypted(attach);
    }

    return null;
  }

  async function downloadAndCacheEncrypted(attach) {
    const fid = attach.fileId || attach.encryptedAttach?.fileId;
    if (!fid || downloadingEncrypted[fid]) return;
    downloadingEncrypted = { ...downloadingEncrypted, [fid]: true };

    try {
      const response = await getFile(fid);
      if (!response?.url) return;

      const account = await getCurrentAccount().catch(() => null);
      const accountId = Number(account?.id || 0);
      const settings = chatId ? get(getChatSettings(chatId)) : null;

      const cachedPath = await invoke("cache_encrypted_media", {
        account: accountId,
        chatId: Number(chatId || 0),
        fileId: Number(fid),
        src: response.url,
        password: settings?.password || null,
      });

      if (cachedPath) {
        const url = getProxiedMediaUrl(cachedPath);
        encryptedMediaUrls = { ...encryptedMediaUrls, [fid]: url };
        attach.localPath = cachedPath;
        attach.baseUrl = url;
      }
    } catch (err) {
      console.error("Failed to download encrypted media:", err);
    } finally {
      downloadingEncrypted = { ...downloadingEncrypted, [fid]: false };
    }
  }

  $: (mediaItems || []).forEach(a => {
    if (a.isEncryptedMedia) ensureEncryptedMediaUrl(a);
  });

  $: (attaches || []).forEach(a => {
    if (a.isEncryptedMedia && (a._type === "AUDIO" || (a._type === "VIDEO" && a.videoType === 1))) {
      ensureEncryptedMediaUrl(a);
    }
  });

  function getAttachUid(attach) {
    const fid = attach.fileId || attach.encryptedAttach?.fileId;
    return String(attach.videoId || attach.photoId || fid || attach.url || attach.baseUrl || attach.localPath || `${messageId}_${attach.name || "media"}`);
  }

  function onMediaItemClick(attach, e) {
    if (attach.isEncryptedMedia) {
      const fid = attach.fileId || attach.encryptedAttach?.fileId;
      const resolved = attach.localPath
        ? getProxiedMediaUrl(attach.localPath)
        : encryptedMediaUrls[fid];
      if (!resolved) {
        downloadAndCacheEncrypted(attach);
        return;
      }
      attach.baseUrl = resolved;
    }
    handleMediaClick(attach, e?.currentTarget || null);
  }

  function isDownloaded(attach) { return Boolean(attach.filePath); }

  function isDownloading(attach) {
    const fid = attach.fileId || attach.encryptedAttach?.fileId;
    return Boolean(downloadingMap[fid]);
  }

  function updateProgress(fileId, evt) {
    const total = Number(evt?.total || 0);
    const prog = Number(evt?.progress || 0);
    if (total > 0) {
      downloadProgressMap = {
        ...downloadProgressMap,
        [fileId]: Math.round((prog / total) * 100),
      };
    }
  }

  function markFileDownloaded(fileId, savedPath) {
    for (const a of (attaches || [])) {
      if (a.fileId === fileId || a.encryptedAttach?.fileId === fileId) {
        a.filePath = savedPath;
      }
    }
    attaches = attaches;
  }

  function isAudioFileAttach(attach) {
    const ext = (attach?.name || "").split(".").pop()?.toLowerCase() || "";
    return AUDIO_EXTENSIONS.includes(ext);
  }

  async function playAudioAttach(attach, urlOverride = null) {
    const rawUrl = urlOverride || attach.filePath || attach.localPath || attach.url || attach.fileUrl;
    const playableUrl = rawUrl ? getProxiedMediaUrl(rawUrl) : null;
    const cleanTitle = (attach.name || "Аудиозапись").replace(/\.[^/.]+$/, "");
    await playMedia({
      id: getMediaIdentifier(messageId, attach, "audio_file"),
      chatId,
      messageId,
      type: "audio_file",
      url: playableUrl,
      fileName: attach.name || "Аудиозапись",
      title: cleanTitle,
      artist: isMe ? "Вы" : (attach.senderName || "Собеседник"),
      senderName: isMe ? "Вы" : (attach.senderName || "Собеседник"),
      duration: attach.duration || 0,
      attach,
    }, { chatId, currentMessageId: messageId });
  }

  async function handleFileClick(attach) {
    const isAudio = isAudioFileAttach(attach);
    if (isDownloaded(attach)) {
      if (isAudio) {
        await playAudioAttach(attach);
      } else {
        openFile(attach);
      }
      return;
    }
    const fileId = attach.fileId || attach.encryptedAttach?.fileId;
    if (!fileId || isDownloading(attach)) return;

    if (isAudio && !attach.isEncryptedMedia) {
      try {
        const response = await getFile(fileId);
        if (response?.url) {
          await playAudioAttach(attach, response.url);
          return;
        }
      } catch (e) {
        console.error("Failed to stream audio file:", e);
      }
    }
    downloadingMap = { ...downloadingMap, [fileId]: true };
    downloadProgressMap = { ...downloadProgressMap, [fileId]: null };

    try {
      if (attach.isEncryptedMedia) {
        if (attach.localPath) {
          const res = await downloadRemoteFile({
            url: attach.localPath,
            defaultName: attach.name || "downloaded_file",
            onProgress: (e) => updateProgress(fileId, e),
          });
          if (res.saved && res.path) markFileDownloaded(fileId, res.path);
          return;
        }

        const currentAccount = await getCurrentAccount();
        const accountId = Number(currentAccount?.id || 0);
        const cached = await invoke("get_cached_file", {
          account: accountId,
          src: `enc_media_${fileId}`,
        }).catch(() => null);
        if (cached) {
          attach.localPath = cached;
          const res = await downloadRemoteFile({
            url: cached,
            defaultName: attach.name || "downloaded_file",
            onProgress: (e) => updateProgress(fileId, e),
          });
          if (res.saved && res.path) markFileDownloaded(fileId, res.path);
          return;
        }
      }

      const response = await getFile(fileId);
      if (!response?.url) return;

      if (attach.isEncryptedMedia) {
        const currentAccount = await getCurrentAccount();
        const settings = chatId ? get(getChatSettings(chatId)) : null;
        const res = await downloadAndDecryptFile({
          url: response.url,
          defaultName: attach.name || "downloaded_file",
          accountId: Number(currentAccount?.id || 0),
          chatId: Number(chatId || 0),
          fileId,
          password: settings?.password || null,
          onProgress: (e) => updateProgress(fileId, e),
        });
        if (res.saved && res.path) markFileDownloaded(fileId, res.path);
      } else {
        const res = await downloadRemoteFile({
          url: response.url,
          defaultName: attach.name || "downloaded_file",
          onProgress: (e) => updateProgress(fileId, e),
        });
        if (res.saved && res.path) markFileDownloaded(fileId, res.path);
      }
    } catch (err) {
      console.error("Ошибка при загрузке файла:", err);
    } finally {
      downloadingMap = { ...downloadingMap, [fileId]: false };
      downloadProgressMap = { ...downloadProgressMap, [fileId]: null };
    }
  }

  async function downloadMediaItem(attach) {
    try {
      if (attach.isEncryptedMedia) {
        const defaultName = attach.name || (attach._type === "VIDEO" ? `video_${Date.now()}.mp4` : `photo_${Date.now()}.jpg`);

        if (attach.localPath) {
          await downloadRemoteFile({ url: attach.localPath, defaultName });
          return;
        }

        const fileId = attach.fileId || attach.encryptedAttach?.fileId;
        const currentAccount = await getCurrentAccount();
        const accountId = Number(currentAccount?.id || 0);
        const cached = await invoke("get_cached_file", {
          account: accountId,
          src: `enc_media_${fileId}`,
        }).catch(() => null);
        if (cached) {
          attach.localPath = cached;
          await downloadRemoteFile({ url: cached, defaultName });
          return;
        }

        const response = await getFile(fileId);
        if (!response?.url) return;

        const settings = chatId ? get(getChatSettings(chatId)) : null;
        await downloadAndDecryptFile({
          url: response.url,
          defaultName,
          accountId,
          chatId: Number(chatId || 0),
          fileId,
          password: settings?.password || null,
        });
        return;
      }
      if (attach._type === "PHOTO") {
        const url = attach.baseUrl;
        if (!url) return;
        await downloadRemoteFile({
          url,
          defaultName: attach.name || `photo_${Date.now()}.jpg`,
          filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] }],
        });
      } else if (attach._type === "VIDEO") {
        let videoUrl = null;
        if (attach.videoId && chatId != null && (attach.messageId || messageId)) {
          const response = await $API.getVideoById(
            chatId,
            attach.messageId || messageId,
            attach.videoId,
            attach.videoToken || attach.token,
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
        }
        if (!videoUrl) videoUrl = attach.baseUrl;
        if (!videoUrl) return;
        await downloadRemoteFile({
          url: videoUrl,
          defaultName: attach.name || `video_${Date.now()}.mp4`,
          filters: [{ name: "Videos", extensions: ["mp4", "webm", "mov"] }],
        });
      }
    } catch (e) {
      console.error("downloadMediaItem error:", e);
    }
  }
</script>

{#if mediaItems.length > 0}
<div
  class="media-grid"
  class:media-only={mediaOnly}
  style="grid-template-columns: {layout.gridTemplateColumns}; grid-template-rows: {layout.gridTemplateRows};"
>
  {#each mediaItems as attach, i}
    <div
      class="grid-item"
      data-media-uid={getAttachUid(attach)}
      style="grid-column: {layout.items[i]?.gridColumn || 'auto'}; grid-row: {layout.items[i]?.gridRow || 'auto'}; {layout.items[i]?.style || ''}"
      on:mousedown|stopPropagation
      on:mouseup|stopPropagation
      on:click|stopPropagation={(e) => onMediaItemClick(attach, e)}
    >
      <button
        class="media-download-badge"
        on:mousedown|stopPropagation
        on:mouseup|stopPropagation
        on:click|stopPropagation={() => downloadMediaItem(attach)}
        title="Скачать"
      >
        <svg viewBox="0 0 24 24">
          <path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" />
        </svg>
      </button>
      {#if attach._type === "PHOTO"}
        {#if attach.isEncryptedMedia && !(attach.localPath || encryptedMediaUrls[attach.fileId || attach.encryptedAttach?.fileId])}
          <div
            class="encrypted-media-box"
            style="background: {attach.color || '#272b35'}; width: 100%; height: 100%; min-height: 120px; display: flex; flex-direction: column; align-items: center; justify-content: center; cursor: pointer;"
            on:mousedown|stopPropagation
            on:mouseup|stopPropagation
            on:click|stopPropagation={() => downloadAndCacheEncrypted(attach)}
          >
            {#if downloadingEncrypted[attach.fileId || attach.encryptedAttach?.fileId]}
              <div class="spinner"></div>
            {:else}
              <div class="enc-action-circle">
                <svg viewBox="0 0 24 24" class="enc-icon"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" fill="currentColor"/></svg>
              </div>
              <span class="enc-size-label">{(attach.size / 1024).toFixed(1)} KB</span>
            {/if}
          </div>
        {:else}
          <img
            use:lazyLoad={attach.isEncryptedMedia
              ? (attach.localPath ? getProxiedMediaUrl(attach.localPath) : encryptedMediaUrls[attach.fileId || attach.encryptedAttach?.fileId])
              : { src: attach.baseUrl, stableKey: buildStableMediaKey(attach, "photo") }}
            src={getPlaceholderUrl(attach.previewData) || "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"}
            alt=""
            loading="lazy"
            decoding="async"
            width={attach.width}
            height={attach.height}
            on:load={(e) => handleMediaImgLoad(attach, e.currentTarget)}
          />
        {/if}
      {:else if attach._type === "VIDEO"}
        {#if attach.isEncryptedMedia && !(attach.localPath || encryptedMediaUrls[attach.fileId || attach.encryptedAttach?.fileId])}
          <div
            class="encrypted-media-box"
            style="background: {attach.color || '#1e2430'}; width: 100%; height: 100%; min-height: 120px; display: flex; flex-direction: column; align-items: center; justify-content: center; cursor: pointer;"
            on:mousedown|stopPropagation
            on:mouseup|stopPropagation
            on:click|stopPropagation={() => downloadAndCacheEncrypted(attach)}
          >
            {#if downloadingEncrypted[attach.fileId || attach.encryptedAttach?.fileId]}
              <div class="spinner"></div>
            {:else}
              <div class="enc-action-circle">
                <svg viewBox="0 0 24 24" class="enc-icon"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" fill="currentColor"/></svg>
              </div>
              <span class="enc-size-label">{(attach.size / 1024).toFixed(1)} KB</span>
            {/if}
          </div>
        {:else}
          <div class="video-preview">
            {#if attach.isEncryptedMedia}
              <video
                src={getProxiedMediaUrl(attach.localPath || encryptedMediaUrls[attach.fileId || attach.encryptedAttach?.fileId])}
                preload="metadata"
                poster="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"
                muted
                playsinline
                class="video-preview-element"
                on:loadedmetadata={(e) => recordProbedDimensions(attach, e.currentTarget?.videoWidth, e.currentTarget?.videoHeight)}
                on:error={() => {
                  const fid = attach.fileId || attach.encryptedAttach?.fileId;
                  if (attach.localPath && fid && !downloadingEncrypted[fid]) {
                    attach.localPath = null;
                    attach.baseUrl = null;
                    const copy = { ...encryptedMediaUrls };
                    delete copy[fid];
                    encryptedMediaUrls = copy;
                    downloadAndCacheEncrypted(attach);
                  }
                }}
              ></video>
            {:else}
              <img
                use:lazyLoad={{ src: attach.thumbnail || attach.baseUrl, stableKey: buildStableMediaKey(attach, "vthumb") }}
                src={getPlaceholderUrl(attach.previewData) || "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"}
                alt=""
                loading="lazy"
                decoding="async"
                width={attach.width}
                height={attach.height}
                on:load={(e) => handleMediaImgLoad(attach, e.currentTarget)}
              />
            {/if}
            <div class="play-icon">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                <path d="M8 5v14l11-7z"/>
              </svg>
            </div>
            {#if attach.duration}
              <div class="video-duration-pill">{formatDuration(attach.duration)}</div>
            {/if}
          </div>
        {/if}
      {/if}
    </div>
  {/each}
</div>
{/if}

{#each mediaAttaches.filter(a => a._type === "FILE") as attach}
  {@const fid = attach.fileId || attach.encryptedAttach?.fileId}
  <FileAttachCard
    {attach}
    isDownloading={isDownloading(attach)}
    isDownloaded={isDownloaded(attach)}
    progress={fid ? downloadProgressMap[fid] ?? null : null}
    hasMessageText={hasText}
    previewSrc={(fid && filePreviewUrls[fid]) || resolveFilePreviewSrc(attach)}
    on:click={() => handleFileClick(attach)}
  />
{/each}

{#each attaches.filter(a => a._type === "STICKER") as attach}
  <div class="sticker-inline" on:click|stopPropagation={() => handleMediaClick(attach)}>
    <StickerMedia
      url={attach.baseUrl || attach.url}
      lottieUrl={attach.lottieUrl}
      size={140}
      autoplay={true}
      loop={true}
    />
  </div>
{/each}

{#each attaches.filter(a => (a._type || a.type) === "AUDIO") as attach}
  <VoiceBubble {attach} {messageId} {chatId} {isMe} />
{/each}

{#each attaches.filter(a => ((a._type || a.type) === "VIDEO") && (a.videoType === 1 || a.isNote)) as attach}
  <VideoNoteBubble {attach} {messageId} {chatId} {isMe} />
{/each}

{#each attaches.filter(a => (a._type || a.type) === "CALL") as attach}
  <CallBubble {attach} {chatId} {isMe} />
{/each}

{#each attaches.filter(a => (a._type || a.type) === "POLL") as attach}
  <PollBubble {attach} {messageId} {chatId} />
{/each}

{#each attaches.filter(a => (a._type || a.type) === "LOCATION") as attach}
  <div
    class="location-bubble-attach"
    role="button"
    tabindex="0"
    on:mousedown|stopPropagation
    on:mouseup|stopPropagation
    on:click|stopPropagation={async () => {
      const lat = attach.latitude ?? attach.lat ?? 0;
      const lng = attach.longitude ?? attach.lng ?? 0;
      const url = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`;
      try {
        await openUrl(url);
      } catch {
        window.open(url, "_blank");
      }
    }}
  >
    <div class="location-bubble-icon" class:live={Boolean(attach.livePeriod)}>
      <span class="mask-icon" style="-webkit-mask-image: url('/icons/location.svg'); mask-image: url('/icons/location.svg'); width: 22px; height: 22px; background-color: currentColor; display: inline-block;"></span>
    </div>
    <div class="location-bubble-info">
      <div class="location-bubble-title">
        {attach.livePeriod ? "Трансляция геопозиции" : "Геопозиция"}
      </div>
      <div class="location-bubble-coords">
        {attach.address || `${Number(attach.latitude ?? attach.lat ?? 0).toFixed(6)}, ${Number(attach.longitude ?? attach.lng ?? 0).toFixed(6)}`}
      </div>
    </div>
  </div>
{/each}

{#each attaches.filter(a => (a._type || a.type) === "CONTACT") as attach}
  <div
    class="contact-bubble-attach"
    role="button"
    tabindex="0"
    on:mousedown|stopPropagation
    on:mouseup|stopPropagation
    on:click|stopPropagation={() => {
      const uid = attach.contactId ?? attach.id;
      if (uid) openProfile({ userId: Number(uid) });
    }}
  >
    <div class="contact-bubble-icon">
      <span class="mask-icon" style="-webkit-mask-image: url('/icons/user.svg'); mask-image: url('/icons/user.svg'); width: 22px; height: 22px; background-color: currentColor; display: inline-block;"></span>
    </div>
    <div class="contact-bubble-info">
      <div class="contact-bubble-name">{attach.name || attach.firstName || "Контакт"}</div>
      {#if attach.phone}
        <div class="contact-bubble-phone">{attach.phone}</div>
      {/if}
    </div>
  </div>
{/each}

{#each attaches.filter(a => (a._type || a.type) === "SHARE") as shareAttach}
  {@const shareUrl = String(shareAttach?.url || shareAttach?.link || shareAttach?.shareUrl || "").trim()}
  <SharePreviewCard
    attach={shareAttach}
    {isMe}
    {hasText}
    {selectionMode}
    checkResult={getElementCheckResult(elements, shareUrl)}
  />
{/each}

{#each attaches.filter(a => {
  const t = a._type || a.type;
  return t !== "PHOTO" &&
    t !== "VIDEO" &&
    t !== "AUDIO" &&
    t !== "FILE" &&
    t !== "STICKER" &&
    t !== "CONTROL" &&
    t !== "INLINE_KEYBOARD" &&
    t !== "REPLY" &&
    t !== "FORWARD" &&
    t !== "CALL" &&
    t !== "POLL" &&
    t !== "LOCATION" &&
    t !== "CONTACT" &&
    t !== "SHARE";
}) as attach}
  <div class="unsupported-attach">{attach._type || attach.type} не поддерживается</div>
{/each}

<style>
  .media-grid {
    display: grid;
    gap: 4px;
    margin-top: 6px;
    margin-right: 8px;
    border-radius: 10px;
    overflow: hidden;
    width: 100%;
    max-width: 320px;
  }

  .media-grid.media-only {
    margin: 0;
    border-radius: 14px;
  }

  .video-duration-pill {
    position: absolute;
    bottom: 6px;
    left: 6px;
    padding: 2px 7px;
    border-radius: 10px;
    background: rgba(0, 0, 0, 0.48);
    color: #ffffff;
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: 500;
    line-height: 1.25;
    pointer-events: none;
  }

  .grid-item {
    cursor: pointer;
    position: relative;
    overflow: hidden;
    min-width: 0;
    min-height: 0;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    background: rgba(255, 255, 255, 0.04);
  }

  .media-download-badge {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.65);
    border: none;
    color: #fff;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 2;
    opacity: 0;
    transition: opacity 0.2s, transform 0.15s, background 0.2s;
    padding: 0;
  }

  .media-download-badge svg {
    width: 16px;
    height: 16px;
    fill: #ffffff;
  }

  .grid-item:hover .media-download-badge {
    opacity: 1;
  }

  .media-download-badge:hover {
    background: rgba(0, 0, 0, 0.85);
    transform: scale(1.1);
  }

  .grid-item img,
  .grid-item video {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    transition: opacity 0.2s ease;
  }

  .video-preview {
    position: relative;
    width: 100%;
    height: 100%;
  }

  .video-preview .play-icon svg {
    display: block;
    transform: translateX(1px);
  }

  .video-preview .play-icon {
    position: absolute;
    top: 50%; left: 50%;
    transform: translate(-50%, -50%);
    background: rgba(0,0,0,0.6);
    color: white;
    width: 40px; height: 40px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: var(--font-size-toolbar, 18px);
    pointer-events: none;
  }

  .unsupported-attach {
    font-size: var(--font-size-caption-dynamic, 11px);
    opacity: 0.5;
    margin-top: 5px;
    border-top: 1px solid rgba(255, 255, 255, 0.1);
    padding-top: 3px;
  }

  img {
    transform: translateZ(0);
  }

  .encrypted-media-box {
    border-radius: 8px;
    position: relative;
    overflow: hidden;
    transition: filter 0.2s ease, transform 0.2s ease;
  }

  .encrypted-media-box:hover {
    filter: brightness(1.08);
  }

  .enc-action-circle {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.7);
    display: flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    margin-bottom: 6px;
    transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .encrypted-media-box:hover .enc-action-circle {
    transform: scale(1.08);
  }

  .enc-icon {
    width: 22px;
    height: 22px;
  }

  .enc-size-label {
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 500;
    color: rgba(255, 255, 255, 0.9);
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
  }

  .location-bubble-attach,
  .contact-bubble-attach {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 320px;
    max-width: 100%;
    box-sizing: border-box;
    padding: 6px 8px;
    background: transparent;
    border-radius: var(--msg-system-radius, 12px);
    margin-top: 2px;
    cursor: pointer;
    transition: background 0.15s ease;
  }

  .location-bubble-attach:hover,
  .contact-bubble-attach:hover {
    background: rgba(255, 255, 255, 0.08);
  }

  .location-bubble-icon,
  .contact-bubble-icon {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.16);
    color: #ffffff;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .location-bubble-icon.live {
    background: rgba(56, 189, 248, 0.28);
    animation: live-pulse 2s infinite ease-in-out;
  }

  @keyframes live-pulse {
    0%, 100% {
    }
    50% {
    }
  }

  .location-bubble-info,
  .contact-bubble-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .location-bubble-title,
  .contact-bubble-name {
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 500;
    color: inherit;
    line-height: 18px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .location-bubble-coords,
  .contact-bubble-phone {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--msg-time-color, rgba(255, 255, 255, 0.65));
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
