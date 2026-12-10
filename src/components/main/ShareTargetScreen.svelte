<script>
  import { onDestroy } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { get } from "svelte/store";
  import API, { currentRealChats } from "$lib/stores/api";
  import { openChat } from "$lib/stores/session";
  import { getChat, getChatSettings } from "$lib/stores/messages";
  import { sendMessage } from "$components/ChatWindow/actions";
  import ChatItem from "$components/chats/ChatItem.svelte";
  import Search from "$components/main/Search.svelte";
  import { showAlert } from "$lib/utils/alert";
  import { registerBackHandler } from "$lib/utils/backButton";
  import {
    getLocalMediaUrl,
    formatMediaBytes,
    resolveAttachType,
    mapMediaItemsToAttaches,
    openMediaEditor,
    prepareAndUploadAttachForChat,
  } from "$lib/utils/mediaAttachments";

  /** @type {{ items?: any[], text?: string, subject?: string, source?: string }} */
  export let payload = { items: [], text: "", subject: "", source: "" };
  export let close = null;
  export let onClose = null;
  export let setBackHandler = null;

  /** @type {any[]} */
  let items = Array.isArray(payload?.items)
    ? payload.items.map((it) => ({
        ...it,
        mime_type: it.mime_type || it.mime || "application/octet-stream",
      }))
    : [];
  let caption = payload?.text || "";
  let sendAsFiles = false;
  let searchQuery = "";
  /** @type {any[]} */
  let selectedChatIds = [];
  let isSending = false;
  let sendingProgress = "";

  $: hasVisualMedia = items.some((it) => {
    const kind = resolveAttachType(it, false);
    return kind === "PHOTO" || kind === "VIDEO";
  });

  $: allChats = ($currentRealChats || [])
    .map((id) => getChat(id).getInfo())
    .filter((c) => Boolean(c && c.type !== "CHANNEL"));

  $: filteredChats = allChats.filter((chat) => {
    if (!searchQuery.trim()) return true;
    const title = chat.title || chat.participants?.[0]?.name || "";
    return title.toLowerCase().includes(searchQuery.trim().toLowerCase());
  });

  function dismissScreen() {
    if (isSending) return;
    invoke("clear_shared_intake_cache").catch(() => {});
    if (typeof close === "function") close();
    if (typeof onClose === "function") onClose();
  }

  let unregisterBack = null;
  if (typeof setBackHandler === "function") {
    setBackHandler(() => {
      if (isSending) return false;
      dismissScreen();
      return false;
    });
  } else {
    unregisterBack = registerBackHandler(() => {
      dismissScreen();
      return true;
    });
  }

  onDestroy(() => {
    if (unregisterBack) unregisterBack();
  });

  function toggleChat(chatId) {
    if (isSending) return;
    if (selectedChatIds.includes(chatId)) {
      selectedChatIds = selectedChatIds.filter((id) => id !== chatId);
    } else {
      selectedChatIds = [...selectedChatIds, chatId];
    }
  }

  function removeItem(idx) {
    if (isSending) return;
    items = items.filter((_, i) => i !== idx);
    if (items.length === 0 && !caption.trim()) {
      dismissScreen();
    }
  }

  function editVisualItem(idx) {
    if (isSending) return;
    const visualItems = items.filter((it) => {
      const t = resolveAttachType(it, false);
      return t === "PHOTO" || t === "VIDEO";
    });
    if (visualItems.length === 0) return;

    const targetItem = items[idx];
    const initialIndex = Math.max(
      0,
      visualItems.findIndex((it) => it.path === targetItem?.path),
    );

    openMediaEditor({
      items: visualItems,
      initialIndex,
      selectedItems: visualItems,
      sendAsFiles,
      onToggleSendAsFiles: (nextVal) => {
        sendAsFiles = Boolean(nextVal);
      },
      onItemEdited: (origPath, editedItem) => {
        items = items.map((m) => (m.path === origPath ? editedItem : m));
      },
      onConfirm: (detail) => {
        if (typeof detail.sendAsFiles === "boolean") {
          sendAsFiles = detail.sendAsFiles;
        }
        if (detail.caption) {
          caption = detail.caption;
        }
        if (Array.isArray(detail.items) && detail.items.length > 0) {
          const nonVisual = items.filter((it) => {
            const t = resolveAttachType(it, false);
            return t !== "PHOTO" && t !== "VIDEO";
          });
          items = [
            ...detail.items.map((it) => ({
              ...it,
              mime_type: it.mime || it.mime_type || "application/octet-stream",
            })),
            ...nonVisual,
          ];
        }
      },
    });
  }

  async function handleSend() {
    if (isSending) return;
    if (selectedChatIds.length === 0) {
      showAlert("Выберите хотя бы один чат");
      return;
    }
    if (items.length === 0 && !caption.trim()) {
      showAlert("Нечего отправлять");
      return;
    }

    isSending = true;
    const api = get(API);
    const preparedAttaches = mapMediaItemsToAttaches(items, sendAsFiles);
    const textToSend = caption.trim();
    let sentCount = 0;

    try {
      for (let cIdx = 0; cIdx < selectedChatIds.length; cIdx++) {
        const chatId = selectedChatIds[cIdx];
        const chat = getChat(chatId).getInfo() || { id: chatId };
        const chatSettings = getChatSettings(chatId);
        sendingProgress = `Отправка (${cIdx + 1}/${selectedChatIds.length})...`;

        const uploadedList = [];
        let mediaDescriptor = null;

        for (const attach of preparedAttaches) {
          const { uploaded, mediaDescriptor: desc } = await prepareAndUploadAttachForChat({
            chatId,
            chatSettings,
            api,
            attach: { ...attach },
          });
          if (!uploaded) {
            throw new Error(`Не удалось загрузить ${attach.name || "файл"}`);
          }
          uploadedList.push(uploaded);
          if (desc && !mediaDescriptor) {
            mediaDescriptor = desc;
          }
        }

        await sendMessage(
          chat,
          chatSettings,
          null,
          textToSend,
          null,
          uploadedList,
          [],
          false,
          mediaDescriptor,
          null,
        );
        sentCount++;
      }

      const firstTarget = selectedChatIds[0];
      isSending = false;
      dismissScreen();
      if (sentCount === 1 && firstTarget) {
        await openChat(firstTarget);
      }
      showAlert(
        sentCount > 1 ? `Отправлено в ${sentCount} чатов` : "Отправлено",
        undefined,
        undefined,
        2200,
      );
    } catch (err) {
      console.error("[ShareTargetScreen] send failed:", err);
      isSending = false;
      sendingProgress = "";
      showAlert(err?.message || String(err) || "Не удалось отправить");
    }
  }
</script>

<div class="share-screen" role="dialog" aria-modal="true" aria-label="Поделиться в MAX">
  <header class="share-header">
    <button
      type="button"
      class="header-icon-btn"
      on:click={dismissScreen}
      disabled={isSending}
      aria-label="Назад"
    >
      <span
        class="mask-icon"
        style="-webkit-mask-image: url('/icons/arrow-left.svg'); mask-image: url('/icons/arrow-left.svg'); width: 20px; height: 20px;"
      ></span>
    </button>
    <div class="share-title-wrap">
      <h2>Отправить в MAX</h2>
      {#if items.length > 0}
        <span class="share-subtitle">{items.length} {items.length === 1 ? "вложение" : "вложений"}</span>
      {/if}
    </div>
    {#if hasVisualMedia}
      <button
        type="button"
        class="header-mode-btn"
        class:active={sendAsFiles}
        on:click={() => (sendAsFiles = !sendAsFiles)}
        disabled={isSending}
        title={sendAsFiles ? "Отправить сжимаемым медиа" : "Отправить без сжатия (как файл)"}
        aria-label={sendAsFiles ? "Отправить как медиа" : "Отправить как файл"}
      >
        <span
          class="mask-icon"
          style="-webkit-mask-image: url('/icons/{sendAsFiles ? 'file' : 'gallery'}.svg'); mask-image: url('/icons/{sendAsFiles ? 'file' : 'gallery'}.svg'); width: 18px; height: 18px;"
        ></span>
      </button>
    {/if}
  </header>

  {#if items.length > 0}
    <div class="share-preview-strip">
      {#each items as item, idx (item.path + ":" + idx)}
        {@const kind = resolveAttachType(item, false)}
        <div class="share-preview-card">
          {#if kind === "PHOTO"}
            <button
              type="button"
              class="preview-thumb-btn"
              on:click={() => editVisualItem(idx)}
              title="Открыть редактор"
            >
              <img src={getLocalMediaUrl(item.path)} alt={item.name || "Фото"} />
            </button>
          {:else if kind === "VIDEO"}
            <button
              type="button"
              class="preview-thumb-btn"
              on:click={() => editVisualItem(idx)}
              title="Открыть редактор"
            >
              <video src={getLocalMediaUrl(item.path)} muted playsinline preload="metadata"></video>
              <span class="preview-video-badge">
                <span
                  class="mask-icon"
                  style="-webkit-mask-image: url('/icons/video.svg'); mask-image: url('/icons/video.svg'); width: 12px; height: 12px;"
                ></span>
              </span>
            </button>
          {:else}
            <div class="preview-file-tile">
              <span
                class="mask-icon"
                style="-webkit-mask-image: url('/icons/file.svg'); mask-image: url('/icons/file.svg'); width: 22px; height: 22px;"
              ></span>
              <span class="preview-file-name">{item.name || "Файл"}</span>
              {#if item.size}
                <span class="preview-file-size">{formatMediaBytes(item.size)}</span>
              {/if}
            </div>
          {/if}

          <button
            type="button"
            class="preview-remove-btn"
            on:click={() => removeItem(idx)}
            disabled={isSending}
            aria-label="Убрать вложение"
          >
            ✕
          </button>
        </div>
      {/each}
    </div>
  {/if}

  <div class="share-search-wrap">
    <Search bind:search={searchQuery} placeholder="Поиск чата..." />
  </div>

  <div class="share-chat-list">
    {#if filteredChats.length === 0}
      <div class="share-empty-chats">Чаты не найдены</div>
    {:else}
      {#each filteredChats as chat (chat.id)}
        {@const selected = selectedChatIds.includes(chat.id)}
        <button
          type="button"
          class="share-chat-row"
          class:selected
          on:click={() => toggleChat(chat.id)}
          disabled={isSending}
        >
          <div class="chat-item-guard">
            <ChatItem {chat} selectionMode={true} isSelected={selected} />
          </div>
          <div class="share-check-pill" class:checked={selected}>
            {#if selected}
              <span
                class="mask-icon"
                style="-webkit-mask-image: url('/icons/check.svg'); mask-image: url('/icons/check.svg'); width: 14px; height: 14px;"
              ></span>
            {/if}
          </div>
        </button>
      {/each}
    {/if}
  </div>

  <footer class="share-footer">
    <input
      type="text"
      class="share-caption-input"
      bind:value={caption}
      placeholder="Добавить подпись или сообщение..."
      disabled={isSending}
    />
    <button
      type="button"
      class="share-send-btn"
      on:click={handleSend}
      disabled={isSending || selectedChatIds.length === 0}
      aria-label="Отправить"
    >
      {#if isSending}
        <span class="sending-label">{sendingProgress || "..."}</span>
      {:else}
        <span
          class="mask-icon"
          style="-webkit-mask-image: url('/icons/send.svg'); mask-image: url('/icons/send.svg'); width: 20px; height: 20px;"
        ></span>
        {#if selectedChatIds.length > 0}
          <span class="send-badge">{selectedChatIds.length}</span>
        {/if}
      {/if}
    </button>
  </footer>
</div>

<style>
  .share-screen {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    background: var(--bg-app);
    color: var(--text-primary);
    display: flex;
    flex-direction: column;
    padding-top: env(safe-area-inset-top, 0px);
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }

  .mask-icon {
    display: inline-block;
    background-color: currentColor;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
  }

  .share-header {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    background: var(--bg-topbar);
    border-bottom: 1px solid var(--border-subtle);
  }

  .share-title-wrap {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .share-title-wrap h2 {
    margin: 0;
    font-size: var(--font-size-headline, 17px);
    font-weight: 600;
    color: var(--text-primary);
  }

  .share-subtitle {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--text-muted);
  }

  .header-icon-btn,
  .header-mode-btn {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--text-primary);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .header-mode-btn.active {
    background: var(--accent-subtle);
    color: var(--accent-primary);
  }

  .header-icon-btn:hover,
  .header-mode-btn:hover {
    background: var(--bg-hover);
  }

  .share-preview-strip {
    display: flex;
    gap: 8px;
    padding: 10px 14px;
    overflow-x: auto;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-subtle);
    flex-shrink: 0;
  }

  .share-preview-card {
    position: relative;
    width: 78px;
    height: 78px;
    border-radius: 10px;
    overflow: hidden;
    flex-shrink: 0;
    background: var(--bg-surface-secondary);
    border: 1px solid var(--border-card);
  }

  .preview-thumb-btn {
    width: 100%;
    height: 100%;
    padding: 0;
    border: none;
    background: transparent;
    cursor: pointer;
    position: relative;
    display: block;
  }

  .preview-thumb-btn img,
  .preview-thumb-btn video {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .preview-video-badge {
    position: absolute;
    left: 6px;
    bottom: 6px;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--bg-overlay);
    color: var(--text-primary);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .preview-file-tile {
    width: 100%;
    height: 100%;
    padding: 8px 6px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    color: var(--text-muted);
    box-sizing: border-box;
  }

  .preview-file-name {
    font-size: var(--font-size-meta-dynamic, 10px);
    color: var(--text-primary);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .preview-file-size {
    font-size: 9px;
    color: var(--text-subtle);
  }

  .preview-remove-btn {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: none;
    background: var(--bg-overlay);
    color: var(--text-primary);
    font-size: var(--font-size-caption-dynamic, 11px);
    line-height: 1;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .share-search-wrap {
    padding: 8px 12px;
    background: var(--bg-app);
  }

  .share-chat-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0 6px 12px;
  }

  .share-empty-chats {
    padding: 36px 16px;
    text-align: center;
    color: var(--text-muted);
    font-size: var(--font-size-subtitle-dynamic, 14px);
  }

  .share-chat-row {
    width: 100%;
    border: none;
    background: transparent;
    color: inherit;
    padding: 0 10px 0 0;
    border-radius: 12px;
    display: flex;
    align-items: center;
    cursor: pointer;
    text-align: left;
  }

  .share-chat-row:hover {
    background: var(--bg-hover);
  }

  .share-chat-row.selected {
    background: var(--accent-subtle);
  }

  .chat-item-guard {
    flex: 1;
    min-width: 0;
    pointer-events: none;
  }

  .share-check-pill {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 2px solid var(--border-subtle);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: var(--accent-contrast);
  }

  .share-check-pill.checked {
    background: var(--accent-primary);
    border-color: var(--accent-primary);
  }

  .share-footer {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    background: var(--bg-surface);
    border-top: 1px solid var(--border-subtle);
  }

  .share-caption-input {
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

  .share-caption-input::placeholder {
    color: var(--text-subtle);
  }

  .share-send-btn {
    height: 40px;
    min-width: 44px;
    padding: 0 14px;
    border-radius: 20px;
    border: none;
    background: var(--accent-primary);
    color: var(--accent-contrast);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 600;
    cursor: pointer;
  }

  .share-send-btn:disabled {
    background: var(--accent-primary-disabled);
    cursor: default;
  }

  .send-badge {
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: 700;
  }

  .sending-label {
    font-size: var(--font-size-caption-dynamic, 12px);
    white-space: nowrap;
  }
</style>
