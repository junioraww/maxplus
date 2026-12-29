<script>
  import { createEventDispatcher } from "svelte";
  import { get } from "svelte/store";
  import { currentUser } from "$lib/stores/api";
  import { getContact } from "$lib/stores/contacts";
  import { getDialogPeerId, isChatBot, hasBotWebApp, isServiceAccount, getChatDisplayTitle } from "$lib/utils/chatMeta";
  import { botLookupReady, getBotProfile } from "$lib/stores/botInfo";
  import { getAttachText, getSystemText } from "$lib/utils/attachs";
  import Session, { openChat, openProfile, get as sessionGet } from "$lib/stores/session";
  import { adaptiveLayout, isSplitMode } from "$lib/stores/adaptiveLayout";
  import { getChat } from "$lib/stores/messages";
  import { isChatMuted } from "$lib/utils/notifications";
  import { getMountStore } from "$lib/plugins/mount-registry";
  import PluginMountSlot from "$components/plugins/PluginMountSlot.svelte";
  import { openMiniApp } from "$lib/stores/webapp";
  import { chatDrafts } from "$lib/stores/drafts";
  import { chatTypingStore } from "$lib/stores/typing";
  import Avatar from "$components/main/Avatar.svelte";
  import { requestPresence } from "$lib/stores/presence";
  import { invoke } from "@tauri-apps/api/core";
  import { getCurrentAccount } from "$lib/stores/accounts";
  import { getChatDecodedStore, decryptMessages, resolveMessageView } from "$lib/crypto/messageCache";
  import {
    buildStableMediaKey,
    cachedImg,
    getProxiedMediaUrl,
    getProxiedVideoThumbUrl,
    previewDataToBlobUrl,
  } from "$lib/utils/images";

  const pluginChatLeadings = getMountStore("chat-item:leading");
  const pluginChatBadges = getMountStore("chat-item:badge");
  const pluginChatTrailings = getMountStore("chat-item:trailing");

  export let chat;
  export let replace;
  export let compact = false;
  export let isSelected = false;
  export let selectionMode = false;

  const dispatch = createEventDispatcher();

  $: chatStore = chat?.id != null ? getChat(chat.id).chatInfo : null;
  $: currentChat = (chatStore && $chatStore) || chat;
  $: unread = currentChat?.newMessages ?? 0;

  $: peerId = getDialogPeerId(currentChat, $currentUser) ?? getDialogPeerId(chat, $currentUser);

  $: contact = getContact(peerId);

  $: muted = Boolean(isChatMuted(currentChat) || isChatMuted(chat) || currentChat?.muted || currentChat?.isMuted || chat?.muted || chat?.isMuted);
  $: isBot = isChatBot(currentChat, $contact) || isChatBot(chat, $contact);
  let loadedPresencePeerId = null;
  $: if (
    peerId &&
    Number(peerId) !== Number($currentUser) &&
    !isBot &&
    !isServiceAccount(chat, $contact) &&
    peerId !== loadedPresencePeerId
  ) {
    loadedPresencePeerId = peerId;
    requestPresence(peerId);
  }
  export let isPinned = undefined;
  $: resolvedPinned = isPinned !== undefined
    ? Boolean(isPinned)
    : (chat?.isPinned !== undefined
      ? Boolean(chat.isPinned)
      : Boolean(currentChat?.favIndex || currentChat?.pinned || chat?.favIndex || chat?.pinned));

  $: title = getChatDisplayTitle({ ...chat, ...currentChat }, $contact, "Без названия");

  $: isOfficial = Boolean(
    currentChat?.official ||
    currentChat?.isOfficial ||
    currentChat?.options?.OFFICIAL === true ||
    currentChat?.options?.official === true ||
    $contact?.official ||
    $contact?.isOfficial ||
    $contact?.options?.includes?.("OFFICIAL") ||
    $contact?.options?.includes?.("VERIFIED") ||
    chat?.official ||
    chat?.isOfficial ||
    chat?.options?.OFFICIAL === true ||
    chat?.options?.official === true ||
    title === "Безопасность"
  );

  $: cachedChat = getChat(chat.id);
  $: receivedMessage = cachedChat.receivedMessage;
  $: shownMessage = (() => {
    if (replace?.message) return replace.message;
    const fromChat = currentChat?.lastMessage || chat?.lastMessage;
    const fromReceived = $receivedMessage;
    if (!fromReceived) return fromChat;
    if (!fromChat) return fromReceived;
    return (fromReceived.time || 0) >= (fromChat.time || 0) ? fromReceived : fromChat;
  })();
  $: decodedStore = (!replace && chat?.id != null) ? getChatDecodedStore(chat.id) : null;
  $: if (!replace && chat?.id != null && shownMessage?.id != null && typeof shownMessage?.text === "string" && shownMessage.text.trim()) {
    decryptMessages(0, chat.id, [shownMessage]).catch(() => {});
  }
  $: matchedDecoded = (decodedStore && $decodedStore && shownMessage?.id != null)
    ? $decodedStore[String(shownMessage.id)]
    : null;
  $: shownView = (!replace && shownMessage)
    ? resolveMessageView(shownMessage, matchedDecoded, { isMe, chat: currentChat || chat })
    : null;

  $: attaches = replace
    ? getAttachText(currentChat || chat, shownMessage)
    : (shownView?.previewAttachLabel || getAttachText(currentChat || chat, shownMessage));

  $: rawMessageText = replace
    ? replace.text
    : (shownView?.previewText ?? (shownMessage?.text || getSystemText(shownMessage, false) || ""));
  $: messageText = typeof rawMessageText === "string" ? rawMessageText.replace(/<[^>]*>/g, "").trim() : "";
  $: hasText = Boolean(messageText && messageText.length > 0);
  $: isVideoMsg = Boolean(shownMessage?.attaches?.some(x => {
    const t = x._type || x.type;
    return t === "VIDEO";
  }));

  let previewThumbs = [];
  let thumbResolveSeq = 0;

  function toSyncThumbSource(a) {
    if (!a) return null;
    const t = (a._type || a.type || "").toUpperCase();
    const stableKey = buildStableMediaKey(a, t === "VIDEO" ? "vthumb" : "photo");
    if (a.localPath && typeof a.localPath === "string") {
      if (t !== "VIDEO") {
        const src = getProxiedMediaUrl(a.localPath) || a.localPath;
        return src ? { src, stableKey } : null;
      }
      if (a.thumb_path) {
        const src = getProxiedMediaUrl(a.thumb_path) || a.thumb_path;
        return src ? { src, stableKey } : null;
      }
      const src = getProxiedVideoThumbUrl(a.localPath);
      return src ? { src, stableKey } : null;
    }
    if (a.isEncryptedMedia || a.encryptedAttach?.fileId) return null;
    const raw =
      t === "VIDEO"
        ? (a.thumbnail || a.thumbnailUrl || a.previewUrl || (!/\.(mp4|webm|mov|m4v)(\?|$)/i.test(a.baseUrl || "") ? a.baseUrl : null))
        : (a.previewUrl || a.thumbnailUrl || a.thumbnail || a.baseUrl || a.url);
    if (raw && typeof raw === "string") {
      if (!raw.startsWith("http://") && !raw.startsWith("https://") && !raw.startsWith("data:") && !raw.startsWith("blob:")) {
        const src = getProxiedMediaUrl(raw) || raw;
        return src ? { src, stableKey } : null;
      }
      return { src: raw, stableKey };
    }
    if (a.previewData && typeof a.previewData === "string") {
      const src = previewDataToBlobUrl(a.previewData);
      return src ? { src, stableKey } : null;
    }
    return null;
  }

  async function resolvePreviewThumbs(attachesList) {
    const seq = ++thumbResolveSeq;
    if (!Array.isArray(attachesList) || attachesList.length === 0) {
      previewThumbs = [];
      return;
    }

    const photos = attachesList.filter((x) => (x._type || x.type) === "PHOTO");
    const targets = photos.length > 0
      ? photos.slice(0, 3)
      : attachesList.filter((x) => {
          const t = x._type || x.type;
          return t === "VIDEO" || t === "STICKER";
        }).slice(0, 1);

    if (targets.length === 0) {
      previewThumbs = [];
      return;
    }

    const immediate = targets.map((a) => toSyncThumbSource(a)).filter(Boolean);
    previewThumbs = immediate;

    const needsEncryptedLookup = targets.some(
      (a) => !toSyncThumbSource(a) && (a.isEncryptedMedia || a.fileId || a.encryptedAttach?.fileId),
    );
    if (!needsEncryptedLookup) return;

    let accId = 0;
    try {
      const acc = await getCurrentAccount();
      accId = Number(acc?.id || 0);
    } catch {}

    const resolved = await Promise.all(
      targets.map(async (a) => {
        const direct = toSyncThumbSource(a);
        if (direct) return direct;
        const fid = a.fileId || a.encryptedAttach?.fileId;
        if (!fid) return null;
        try {
          const cachedPath = await invoke("get_cached_file", {
            account: accId,
            src: `enc_media_${fid}`,
          }).catch(() => null);
          if (cachedPath) {
            const src = getProxiedMediaUrl(cachedPath) || cachedPath;
            return src ? { src, stableKey: `enc_media_${fid}` } : null;
          }
        } catch {}
        return null;
      }),
    );

    if (seq === thumbResolveSeq) {
      previewThumbs = resolved.filter(Boolean);
    }
  }

  $: resolvePreviewThumbs(shownMessage?.attaches);

  $: isGroupChat = currentChat?.type === "CHAT" || chat?.type === "CHAT" || currentChat?.type === "group" || chat?.type === "group";
  $: senderId = shownMessage?.sender ?? shownMessage?.from;
  $: senderContact = (isGroupChat && senderId && String(senderId) !== String($currentUser)) ? getContact(senderId) : null;
  $: senderName = $senderContact?.names?.[0]?.name || $senderContact?.firstName || $senderContact?.name || shownMessage?.authorName || "";
  $: senderAvatar = $senderContact?.avatar || shownMessage?.authorAvatar || "";

  $: callAttach = shownMessage?.attaches?.find(a => ((a._type || a.type) === 'CALL' && a.hangupType != null) || a.hangupType != null) || (shownMessage?.type === 'CALL' ? shownMessage : null);
  $: isCallMsg = Boolean(callAttach);
  $: callInfo = (() => {
    if (!callAttach) return null;
    const hang = (callAttach.hangupType || "").toUpperCase();
    const isMissed = hang === "MISSED" || hang === "CANCELED" || hang === "REJECTED";
    const isVideo = Boolean(callAttach.video || callAttach.isVideo);
    const rawDur = Number(callAttach.duration || 0);
    const durationSec = rawDur > 0 ? Math.max(1, Math.round(rawDur / 1000)) : 0;
    let label = isMissed 
      ? (isVideo ? "Пропущенный видеозвонок" : "Пропущенный") 
      : (hang === "CANCELED" ? "Отменённый" : "Звонок");
    if (!isMissed && durationSec > 0) {
      const h = Math.floor(durationSec / 3600);
      const mins = Math.floor((durationSec % 3600) / 60);
      const secs = durationSec % 60;
      if (h > 0) {
        label += ` · ${h} ч ${mins} мин`;
      } else {
        label += ` · ${mins > 0 ? `${mins} мин ` : ""}${secs} сек`;
      }
    }
    return {
      isMissed,
      icon: isMissed ? "/icons/call-missed.svg" : (hang === "CANCELED" ? "/icons/call-canceled.svg" : "/icons/call-incoming.svg"),
      label,
    };
  })();

  $: botId = isBot && !selectionMode && peerId && peerId !== Number($currentUser) ? peerId : null;
  $: localApp = botId && hasBotWebApp(botId, currentChat, chat, $contact);
  $: profile = botId && !localApp ? getBotProfile(botId) : null;
  $: showApp = botId && (localApp || hasBotWebApp(botId, $profile));

  /**
   * @param {HTMLElement} node
   * @param {{load: () => void} | null} target
   */
  function loadVisibleBot(node, target) {
    /** @type {IntersectionObserver | undefined} */
    let observer;
    /** @param {typeof target} next */
    function update(next) {
      observer?.disconnect();
      if (!next) return;
      observer = new IntersectionObserver(([entry], current) => {
        if (!entry.isIntersecting) return;
        current.disconnect();
        next.load();
      });
      observer.observe(node);
    }
    update(target);
    return { update, destroy: () => observer?.disconnect() };
  }

  function handleOpenBotApp(e) {
    e?.stopPropagation?.();
    openMiniApp({
      botId: peerId,
      chatId: chat.id,
      title: title || "Мини-приложение",
    });
  }

  $: timeDisplay = (() => {
    if (!shownMessage?.time) return "";
    const msgDate = new Date(shownMessage.time + sessionGet("drift"));
    const now = new Date();
    const isToday =
      msgDate.getDate() === now.getDate() &&
      msgDate.getMonth() === now.getMonth() &&
      msgDate.getFullYear() === now.getFullYear();
    if (isToday)
      return msgDate.toLocaleTimeString("ru", {
        hour: "2-digit",
        minute: "2-digit",
      });
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (
      msgDate.getDate() === yesterday.getDate() &&
      msgDate.getMonth() === yesterday.getMonth() &&
      msgDate.getFullYear() === yesterday.getFullYear()
    ) {
      return "Вчера";
    }
    if (msgDate.getFullYear() === now.getFullYear()) {
      return msgDate.toLocaleDateString("ru", { day: "numeric", month: "short" });
    }
    return msgDate.toLocaleDateString("ru", { day: "numeric", month: "short", year: "numeric" });
  })();

  $: isMe = String(shownMessage?.sender) === String($currentUser) || String(shownMessage?.from) === String($currentUser);
  $: isRead = shownMessage?.read;
  $: isPending = Boolean(shownMessage?.sending || shownMessage?.status === "PENDING" || (isMe && !shownMessage?.time));

  $: unreadMentions = Number(currentChat?.unreadMentions || currentChat?.newMentions || chat?.unreadMentions || chat?.newMentions || 0);
  $: unreadReactions = (() => {
    const target = currentChat || chat;
    if (target?.unreadReactions != null) {
      const count = Number(target.unreadReactions) || 0;
      if (count <= 0) return 0;
      if (target?.hasReaction === false || !target?.lastReaction) return 0;
      return count;
    }
    if (target?.hasReaction === false || !target?.lastReaction) {
      return 0;
    }
    return 1;
  })();
  $: hasNotificationStack = unread > 0 || unreadMentions > 0 || unreadReactions > 0;

  $: draftText = $chatDrafts.get(chat?.id)?.text || $chatDrafts.get(String(chat?.id))?.text || null;
  $: hasDraft = Boolean(draftText && draftText.trim().length > 0);

  $: activeTyping = $chatTypingStore.get(chat?.id) || $chatTypingStore.get(String(chat?.id)) || null;

  $: isSavedMessages = (currentChat?.id === 0 || chat?.id === 0);
  $: isEmptySavedMessages = isSavedMessages && !hasText && !attaches && !shownMessage?.time && !hasDraft && !activeTyping;
  $: isCompact = Boolean(compact);
  $: isActiveChat = Boolean(
    $isSplitMode &&
    !selectionMode &&
    $Session?.openedChats?.length > 0 &&
    String($Session.openedChats[$Session.openedChats.length - 1]) === String(chat?.id)
  );
  $: avatarSize = isCompact ? 48 : ($adaptiveLayout.chatListDensity === "compact" ? 46 : 56);

  let pressTimer = null;
  let isLongPress = false;
  let startX = 0;
  let startY = 0;
  let hasMoved = false;

  function handleTouchStart(e) {
    const touch = e.touches[0];
    if (!touch) return;
    startX = touch.clientX;
    startY = touch.clientY;
    hasMoved = false;
    isLongPress = false;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      isLongPress = true;
      dispatch("longpress", chat);
      if (typeof navigator !== "undefined" && navigator.vibrate) {
        navigator.vibrate(50);
      }
    }, 400);
  }

  function handleTouchMove(e) {
    if (!pressTimer && !isLongPress) return;
    const touch = e.touches[0];
    if (!touch) return;
    if (Math.abs(touch.clientX - startX) > 8 || Math.abs(touch.clientY - startY) > 8) {
      hasMoved = true;
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }

  function handleTouchEnd(e) {
    clearTimeout(pressTimer);
    pressTimer = null;
    if (isLongPress) {
      setTimeout(() => {
        isLongPress = false;
      }, 400);
    }
  }

  function handleMouseDown(e) {
    if (e.button !== 0) return;
    startX = e.clientX;
    startY = e.clientY;
    hasMoved = false;
    isLongPress = false;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      isLongPress = true;
      dispatch("longpress", chat);
    }, 400);
  }

  function handleMouseMove(e) {
    if (!pressTimer && !isLongPress) return;
    if (Math.abs(e.clientX - startX) > 8 || Math.abs(e.clientY - startY) > 8) {
      hasMoved = true;
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }

  function handleMouseUp(e) {
    clearTimeout(pressTimer);
    pressTimer = null;
    if (isLongPress) {
      setTimeout(() => {
        isLongPress = false;
      }, 400);
    }
  }

  function handleClick(e) {
    if (isLongPress || hasMoved) {
      e?.stopPropagation?.();
      e?.preventDefault?.();
      return;
    }

    if (selectionMode) {
      dispatch("toggle", chat);
    } else {
      dispatch("open", chat.id);
      openChat(chat.id);
    }
  }
</script>

<div
  class="chat-item"
  use:loadVisibleBot={$botLookupReady ? profile : null}
  class:selected={isSelected}
  class:active-chat={isActiveChat}
  class:compact={isCompact}
  class:pinned={resolvedPinned}
  title={isCompact ? title : undefined}
  on:mousedown={handleMouseDown}
  on:mousemove={handleMouseMove}
  on:mouseup={handleMouseUp}
  on:touchstart|passive={handleTouchStart}
  on:touchmove|passive={handleTouchMove}
  on:touchend={handleTouchEnd}
  on:click={handleClick}
  on:contextmenu|preventDefault={() => dispatch("longpress", chat)}
>
  <div
    class="avatar-click-area"
    on:click={(e) => {
      if (isCompact) return;
      e.stopPropagation();
      if (selectionMode) {
        handleClick();
        return;
      }
      if (chat.id === 0) {
        openProfile({ userId: $currentUser, chatId: 0 });
      } else if (chat.type === "DIALOG") {
        openProfile({ userId: peerId, chatId: chat.id });
      } else {
        openProfile({ chatId: chat.id });
      }
    }}
  >
    {#if !isCompact}
      {#each $pluginChatLeadings as item (item.id)}
        <PluginMountSlot {item} context={{ chat: currentChat, chatId: chat?.id }} className="plugin-mount-inline plugin-chat-leading" />
      {/each}
    {/if}
    <Avatar
      chat={currentChat}
      title={title}
      contactId={peerId}
      size={avatarSize}
      {selectionMode}
      {isSelected}
      allowStories={!selectionMode && !isCompact}
    />
    {#if isCompact && unread > 0}
      <span class="compact-badge font-title" class:muted={muted}>
        {unread > 99 ? "99+" : unread}
      </span>
    {:else if isCompact && (unreadMentions > 0 || unreadReactions > 0)}
      <span class="compact-badge font-title" class:muted={muted}>
        {unreadMentions > 0 ? "@" : "•"}
      </span>
    {/if}
  </div>

  {#if !isCompact}
  <div class="content">
    <div class="row top">
      <div class="title-wrap">
        <span class="name font-title">{title}</span>
        {#if isOfficial}
          <img src="/icons/verified.svg" class="verified-icon" alt="Официальный" />
        {:else if isBot}
          <img src="/icons/bot.svg" class="bot-badge-icon" alt="" />
        {/if}
        {#if muted}
          <img src="/icons/mute.svg" class="muted-icon" alt="Без звука" />
        {/if}
        {#each $pluginChatBadges as item (item.id)}
          <PluginMountSlot {item} context={{ chat: currentChat, chatId: chat?.id }} inline={true} className="plugin-mount-inline plugin-chat-badge" />
        {/each}
      </div>

      <div class="meta">
        {#if isMe}
          {#if isPending}
            <img src="/icons/pending.svg" class="status-icon pending" alt="" />
          {:else if isRead}
            <img src="/icons/status-read.svg" class="status-icon read" alt="" />
          {:else}
            <img src="/icons/status-delivered.svg" class="status-icon" alt="" />
          {/if}
        {/if}
        <span class="time">{timeDisplay}</span>
        {#if resolvedPinned}
          <img src="/icons/pin.svg" class="pin-icon" alt="" />
        {/if}
        {#each $pluginChatTrailings as item (item.id)}
          <PluginMountSlot {item} context={{ chat: currentChat, chatId: chat?.id }} inline={true} className="plugin-mount-inline plugin-chat-trailing" />
        {/each}
      </div>
    </div>

    <div class="row bottom">
      <div class="preview-wrap">
        {#if activeTyping}
          <div class="typing-preview font-medium">
            <span class="typing-dots">
              <span class="typing-dot"></span>
              <span class="typing-dot"></span>
              <span class="typing-dot"></span>
            </span>
            <span class="typing-text">{activeTyping.text}</span>
          </div>
        {:else if hasDraft}
          <p class="preview">
            <span class="draft-prefix font-medium">Черновик:</span><span class="draft-text">{draftText}</span>
          </p>
        {:else if isEmptySavedMessages}
          <p class="preview">
            <span class="empty-saved-desc">Сохраненные сообщения</span>
          </p>
        {:else}
          {#if previewThumbs.length > 0}
            <div class="preview-thumbs-row">
              {#each previewThumbs as thumbItem (thumbItem.stableKey || thumbItem.src)}
                <img use:cachedImg={thumbItem} class="preview-thumb" alt="" />
              {/each}
            </div>
          {/if}
          <p class="preview">
            {#if isMe}
              <span class="you-prefix">Вы: </span>
            {:else if isGroupChat && senderName}
              <span class="sender-mini-avatar-wrap">
                <Avatar userId={senderId} contactId={senderId} size={15} enableStoryRing={false} />
              </span>
              <span class="sender-prefix font-medium">{senderName}: </span>
            {/if}
            {#if isCallMsg && callInfo}
              <span class="call-preview-row" class:missed={callInfo.isMissed}>
                {#if callInfo.isMissed}
                  <svg class="call-preview-icon missed" viewBox="0 0 16 16" fill="none">
                    <path d="M3.6 7.8c1.1 2.2 2.8 4 5 5l1.7-1.7c.2-.2.5-.3.8-.2.9.3 1.8.4 2.8.4.4 0 .8.4.8.8v2.7c0 .4-.4.8-.8.8-7.3 0-13.1-5.9-13.1-13.1 0-.4.4-.8.8-.8h2.7c.4 0 .8.4.8.8 0 1 .2 1.9.4 2.8.1.3 0 .6-.2.8L3.6 7.8z" fill="currentColor"/>
                    <path d="M15 1.5L9.5 7M9.5 7H13.5M9.5 7V3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                {:else}
                  <img src={callInfo.icon} class="call-preview-icon" alt="" />
                {/if}
                <span class="call-preview-text">{callInfo.label}</span>
              </span>
            {:else}
              {#if isVideoMsg}
                <svg class="preview-play-icon" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M5 3.5v9l7-4.5-7-4.5z" />
                </svg>
              {/if}
              {#if hasText}
                {#if replace}
                  {@html replace.text}
                {:else}
                  {messageText}
                {/if}
              {:else if attaches}
                <b>{attaches}</b>
              {/if}
            {/if}
          </p>
        {/if}
      </div>
      {#if showApp}
        <button type="button" class="bot-open-btn font-title" on:click={handleOpenBotApp}>
          Открыть
        </button>
      {/if}
      {#if hasNotificationStack}
        <div class="notification-stack">
          {#if unreadReactions > 0}
            <div class="stack-badge reaction-badge font-title" class:muted title="Реакции">
              <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor">
                <path d="M8 13.7s-5.2-3.3-5.2-7.2A3.3 3.3 0 0 1 8 3.5a3.3 3.3 0 0 1 5.2 3c0 3.9-5.2 7.2-5.2 7.2z" />
              </svg>
            </div>
          {/if}
          {#if unreadMentions > 0}
            <div class="stack-badge mention-badge font-title" class:muted title="Упоминания">
              @
            </div>
          {/if}
          {#if unread > 0}
            <div class="badge font-title" class:muted class:stacked={unreadMentions > 0 || unreadReactions > 0}>
              {unread > 999 ? "999+" : unread}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
  {/if}
</div>

<style>
  .chat-item {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    min-height: var(--chat-item-min-height, 74px);
    padding: var(--chat-item-padding, 9px 12px);
    box-sizing: border-box;
    cursor: pointer;
    transition: background-color 0.15s ease;
    gap: 12px;
    user-select: none;
    position: relative;
  }

  .chat-item:hover {
    background-color: var(--bg-hover);
  }

  .chat-item.pinned {
    background-color: var(--bg-pinned-chat, #202225);
  }

  .chat-item.pinned:hover {
    background-color: var(--bg-pinned-chat-hover, #26282e);
  }

  .chat-item.active-chat {
    background-color: var(--chat-item-active-bg, var(--accent-subtle));
  }

  .chat-item.active-chat:hover {
    background-color: var(--chat-item-active-hover, var(--accent-subtle-hover));
  }

  .chat-item.selected {
    background-color: var(--accent-subtle);
  }

  .chat-item.compact {
    justify-content: center;
    padding: 8px 6px;
    min-height: 66px;
    gap: 0;
  }

  :global(:root[data-chat-density="compact"]) .chat-item:not(.compact) .content {
    gap: 2px;
  }

  :global(:root[data-chat-density="compact"]) .chat-item:not(.compact) .preview {
    -webkit-line-clamp: 1;
    line-clamp: 1;
  }

  .avatar-click-area {
    cursor: pointer;
    flex-shrink: 0;
    border-radius: 50%;
    transition: opacity 0.15s ease;
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
  }

  .compact-badge {
    position: absolute;
    top: -3px;
    right: -4px;
    min-width: 19px;
    height: 19px;
    padding: 0 5px;
    border-radius: 999px;
    background-color: var(--badge-unread);
    color: var(--accent-contrast);
    font-size: 11px;
    font-weight: 600;
    line-height: 17px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    border: 1.5px solid var(--bg-panel);
    z-index: var(--z-panel);
    font-feature-settings: "tnum";
  }

  .compact-badge.muted {
    background-color: var(--bg-pill);
    color: var(--text-secondary);
  }

  .avatar-click-area:hover {
    opacity: 0.92;
  }

  .content {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
    gap: 4px;
  }

  .row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    min-width: 0;
  }

  .row.bottom {
    align-items: flex-start;
  }

  .title-wrap {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: 4px;
    flex: 1;
  }

  .name {
    font-size: var(--font-size-body-dynamic, var(--font-size-body, 16px));
    line-height: var(--line-height-body-dynamic, var(--line-height-body, 20px));
    font-weight: var(--font-weight-medium, 500);
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .verified-icon {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    margin-left: 2px;
  }

  .muted-icon {
    width: 15px;
    height: 15px;
    flex-shrink: 0;
    opacity: 0.65;
    margin-left: 2px;
    filter: brightness(0) invert(var(--icon-invert, 1));
  }

  .meta {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    margin-left: 8px;
  }

  .time {
    font-size: var(--font-size-subtitle-dynamic, var(--font-size-subtitle, 13px));
    font-weight: var(--font-weight-normal, 400);
    line-height: var(--line-height-subtitle-dynamic, var(--line-height-subtitle, 16px));
    color: var(--text-muted);
    white-space: nowrap;
  }

  .status-icon {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }

  .status-icon.read {
    opacity: 1;
  }

  .status-icon.pending {
    width: 14px;
    height: 14px;
    opacity: 0.75;
    filter: brightness(0) invert(var(--icon-invert, 1));
  }

  .pin-icon {
    width: 15px;
    height: 15px;
    flex-shrink: 0;
    opacity: 0.65;
  }

  .preview-wrap {
    display: flex;
    align-items: flex-start;
    flex: 1;
    min-width: 0;
  }

  .preview-thumbs-row {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    margin-right: 6px;
    flex-shrink: 0;
    margin-top: 1px;
  }

  .preview-thumb {
    width: 18px;
    height: 18px;
    border-radius: 4px;
    object-fit: cover;
    flex-shrink: 0;
  }

  .preview-play-icon {
    width: 12px;
    height: 12px;
    display: inline-block;
    vertical-align: -1px;
    margin-right: 4px;
    flex-shrink: 0;
    fill: currentColor;
    opacity: 0.85;
  }

  .preview {
    margin: 0;
    font-size: var(--font-size-compact-dynamic, var(--font-size-body-compact, 15px));
    font-weight: var(--font-weight-normal, 400);
    line-height: var(--line-height-compact-dynamic, var(--line-height-body-compact, 20px));
    color: var(--text-muted);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
    min-width: 0;
    word-break: break-word;
  }

  .you-prefix {
    color: var(--text-primary, #ffffff);
  }

  .sender-mini-avatar-wrap {
    width: 15px;
    height: 15px;
    border-radius: 50%;
    margin-right: 4px;
    vertical-align: -2px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    overflow: hidden;
  }

  .sender-prefix {
    color: var(--text-primary, #ffffff);
    margin-right: 2px;
  }

  .call-preview-row {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    vertical-align: middle;
  }

  .call-preview-icon {
    width: 14px;
    height: 14px;
    display: block;
    flex-shrink: 0;
  }

  .call-preview-icon.missed,
  .call-preview-row.missed .call-preview-text {
    color: var(--status-danger);
  }

  .bot-open-btn {
    background-color: var(--accent-subtle, rgba(36, 139, 254, 0.12));
    color: var(--accent-primary, #248bfe);
    border: none;
    border-radius: 12px;
    padding: 2px 10px;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    line-height: 18px;
    cursor: pointer;
    flex-shrink: 0;
    margin-left: 8px;
    transition: background-color 0.15s ease;
  }

  .bot-open-btn:hover {
    background-color: var(--accent-subtle-hover, rgba(36, 139, 254, 0.22));
  }

  .badge {
    background-color: var(--badge-unread, #3b82f6);
    color: var(--accent-contrast, #ffffff);
    font-size: var(--font-size-caption-dynamic, 12px);
    font-feature-settings: "tnum";
    min-width: 20px;
    height: 20px;
    padding: 0 6px;
    border-radius: 10px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-left: 8px;
    flex-shrink: 0;
    box-sizing: border-box;
    line-height: 1;
    margin-top: 1px;
  }

  .badge.muted {
    background-color: var(--bg-pill) !important;
    color: var(--text-secondary) !important;
  }

  .bot-badge-icon {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    opacity: 0.9;
  }

  .draft-prefix {
    color: var(--status-danger);
    margin-right: 6px;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: var(--font-weight-medium, 500);
  }

  .draft-text {
    color: var(--text-primary, #ffffff);
    opacity: 0.85;
  }

  .empty-saved-desc {
    color: var(--text-muted, #8b929e);
    font-size: var(--font-size-subtitle-dynamic, 14px);
  }

  .typing-preview {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--accent-primary, #248bfe);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    line-height: 18px;
    min-width: 0;
  }

  .typing-dots {
    display: inline-flex;
    align-items: center;
    gap: 2.5px;
    height: 14px;
    margin-top: 2px;
  }

  .typing-dot {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background-color: var(--accent-primary, #248bfe);
    animation: typing-bounce 1.2s infinite ease-in-out both;
  }

  .typing-dot:nth-child(1) {
    animation-delay: -0.32s;
  }
  .typing-dot:nth-child(2) {
    animation-delay: -0.16s;
  }
  .typing-dot:nth-child(3) {
    animation-delay: 0s;
  }

  @keyframes typing-bounce {
    0%, 80%, 100% {
      transform: scale(0.6);
      opacity: 0.4;
    }
    40% {
      transform: scale(1.15);
      opacity: 1;
    }
  }

  .typing-text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .notification-stack {
    display: inline-flex;
    align-items: center;
    margin-left: 8px;
    flex-shrink: 0;
  }

  .stack-badge {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    color: var(--accent-contrast, #ffffff);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    margin-right: -4px;
    z-index: var(--z-panel, 2);
    flex-shrink: 0;
  }

  .mention-badge {
    background-color: var(--accent-primary, #248bfe);
    font-size: var(--font-size-caption-dynamic, var(--font-size-caption, 11px));
    font-weight: var(--font-weight-bold, 700);
    line-height: 1;
  }

  .reaction-badge {
    background-color: var(--status-danger);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .stack-badge.muted {
    background-color: var(--bg-pill) !important;
    color: var(--text-muted) !important;
  }

  .badge.stacked {
    margin-left: 0;
    z-index: var(--z-base, 1);
  }
</style>
