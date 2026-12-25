import { listen } from "@tauri-apps/api/event";
import { goto } from "$app/navigation";
import { get } from "svelte/store";
import { pluginEmit } from "$lib/plugins/events";
import { ensureOpcodeHookListener } from "$lib/plugins/opcodeMiddleware";
import { dismissRequest } from "$components/ChatWindow/e2e";

import { invoke } from "$lib/utils/invoke";
import { safeDecodeLocalUri } from "$lib/utils/filePicker";
import { normalizePhone } from "$lib/utils/text";
import {
  currentUser,
  currentUserDetails,
  currentSessionCalls,
  currentRealChats,
  currentRealContacts,
  currentFolders,
  currentlySyncing,
  currentPresence,
  serverConfig,
} from "$lib/stores/api";
import {
  get as sessionGet,
  set as sessionSet
} from "$lib/stores/session";
import {
  syncContacts,
} from "$lib/utils/caching";
import { handlePushUpdate } from "$lib/stores/stickers";
import { ensureReactionsLoaded } from "$lib/stores/reactions";
import { preloadComplaintReasons } from "$lib/stores/complaints";
import { handleTranscriptionPush } from "$lib/stores/transcription";
import { setChatTyping, clearChatTyping } from "$lib/stores/typing";
import { applyPresenceMap, flushPresenceQueue } from "$lib/stores/presence";
import { setChatDraft, clearChatDraft, initDrafts } from "$lib/stores/drafts";
import { vpnStatus } from "$lib/stores/proxySettings";
import {
  addAccount,
  getAccounts,
  getDevice,
  removeAccount,
  removeAccountByUserId,
  getCurrentAccount,
  setCurrentAccount,
  setAccountContact,
} from "$lib/stores/accounts";
import {
  getChat,
  loadChats,
  saveChats,
  isChatInUserList,
} from "$lib/stores/messages";
import {
  getContact,
  getContactDirect,
  updateContact,
  getCachedContacts,
} from "$lib/stores/contacts";
import {
  getContactAsync,
} from "$lib/utils/caching";
import { safeAvatarMapStore, invalidateStegoScan } from "$lib/services/AvatarSyncManager";
import { clearSafeAvatarImageCache } from "$lib/utils/images";
import {
  setupPushNotifications,
  newMessage,
  applyUserConfig,
  loadAccountNotificationSettings
} from "$lib/utils/notifications";
import { applyPrivacyConfig, loadPrivacySettings } from "$lib/stores/privacySettings";
import {
  getMessagePreview
} from "$lib/utils/text";
import { batchDecrypt } from "$lib/crypto/messages";
import { decryptMessages } from "$lib/crypto/messageCache";
import { activeCall, CALL_PHASE } from "$lib/stores/calls";
import { CallService } from "$lib/services/CallService";

import BaseAPI from "./BaseApi";
import { storiesApiMixin } from "./modules/storiesApi";
import { loadStoriesCacheFromDisk, refreshStoriesFeed } from "$lib/stores/stories";

function sortFolders(folders, order) {
  if (!folders || !Array.isArray(folders)) return [];
  if (!order || !order.length) return [...folders];
  const orderMap = new Map(order.map((id, index) => [String(id), index]));
  return [...folders].sort((a, b) => {
    const ai = orderMap.has(String(a.id)) ? orderMap.get(String(a.id)) : 999999;
    const bi = orderMap.has(String(b.id)) ? orderMap.get(String(b.id)) : 999999;
    return ai - bi;
  });
}

import { parseApiError, isNo2FaError } from "$lib/utils/errors";
export { parseApiError, isNo2FaError };

export default class MobileApi extends BaseAPI {
  resolve_sync = null;
  synchronizedPending = true;
  synchronized = new Promise((resolve) => (this.resolve_sync = resolve));
  latest_init = null;
  latest_init_sync = false;
  unlisten = null;
  notify = {};
  savedMessages = {};
  reconnectPromise = null;
  reconnectAttempts = 0;

  constructor(token) {
    super(token);
    if (typeof window !== "undefined") {
      window.addEventListener("online", () => {
        if (!sessionGet("connected") && get(currentUser)) {
          this.reconnectAttempts = 0;
          this.reconnect();
        }
      });
    }
  }

  async waitSync(timeoutMs = 15000) {
    if (sessionGet("connected") && sessionGet("sync")) return true;
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Request timed out waiting for connection"));
      }, timeoutMs);
    });
    try {
      if (!this.synchronizedPending && (!sessionGet("connected") || !sessionGet("sync"))) {
        const current = get(currentUser);
        if (current !== null && current !== undefined) {
          this.reconnect().catch(() => {});
        }
      }
      await Promise.race([this.synchronized, timeoutPromise]);
      if (!sessionGet("connected") || !sessionGet("sync")) {
        throw new Error("Session is not online");
      }
      return true;
    } finally {
      clearTimeout(timer);
    }
  }

  async reconnect() {
    if (this.reconnectPromise) return this.reconnectPromise;

    this.reconnectPromise = (async () => {
      try {
        const current = get(currentUser);
        if (current === null || current === undefined) {
          return false;
        }
        return await this.init(true, true);
      } finally {
        this.reconnectPromise = null;
      }
    })();

    return this.reconnectPromise;
  }

  async startListener() {
    ensureOpcodeHookListener();
    if (this.unlisten) {
      this.unlisten();
      this.unlisten = null;
    }
    if (this.unlistenOnline) {
      this.unlistenOnline();
      this.unlistenOnline = null;
    }
    if (this.unlistenExpired) {
      this.unlistenExpired();
      this.unlistenExpired = null;
    }
    if (this.unlistenForeground) {
      this.unlistenForeground();
      this.unlistenForeground = null;
    }

    this.unlistenForeground = await listen("session:foreground", async () => {
      if (!sessionGet("sync")) return;
      try {
        const chats = await loadChats();
        for (const c of chats) {
          getChat(c.id).chatInfo.set(c);
        }
        const myId = get(currentUser);
        const active = chats.filter((c) => isChatInUserList(c, myId));
        currentRealChats.set(active.map((x) => x.id));
      } catch {}
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("maxplus:refresh-chats-messages", { detail: { reconnected: false } }));
      }
    });

    this.unlistenOnline = await listen("session:online", async (event) => {
      const snapshot = event?.payload?.snapshot;
      sessionSet("connected", true);
      if (snapshot) {
        try {
          const account = await getCurrentAccount();
          if (account) {
            await this.hydrateSessionSnapshot(account, snapshot, 0);
          }
        } catch (e) {
          console.error(e);
        }
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("maxplus:refresh-chats-messages", { detail: { reconnected: true } }));
      }
    });

    this.unlistenExpired = await listen("session:expired", async () => {
      await this.logout().catch(() => {});
    });

    this.unlisten = await listen("max", async (event) => {
      const { payload } = event;

      if (payload.type === "log") {
        if (payload.response === "closed") {
          sessionSet("connected", false);
        }
        return;
      }
      if (payload.type === "tx") return;

      // only RX
      const { response } = payload;
      const opc = response.opcode;

      if (opc === 128) {
        const message = response?.payload?.message;
        if (!message || typeof message !== "object") {
          return;
        }
        message.chatId = response.payload.chatId;

        clearChatTyping(message.chatId, message.sender ?? message.from);

        const chat = getChat(message.chatId);
        if (message.status === "REMOVED") {
          chat.markMessageDeleted?.(message.id);
          chat.deletedMessages?.set({ messageIds: [String(message.id)], chatId: message.chatId });
          pluginEmit("message:deleted", { messageId: message.id, chatId: message.chatId });
          chat.chatInfo.update((c) => {
            if (c && c.lastMessage && String(c.lastMessage.id) === String(message.id)) {
              return {
                ...c,
                lastMessage: {
                  ...c.lastMessage,
                  deleted: true,
                },
              };
            }
            return c;
          });
        } else if (message.status === "EDITED" || message.edited) {
          chat.updateMessages([ message ]);
          chat.receivedMessage.set(message);
          pluginEmit("message:edited", { message, chatId: message.chatId });
          if (typeof message.text === "string" && message.text.trim()) {
            decryptMessages(0, message.chatId, [message]).catch(() => {});
          }

          chat.chatInfo.update((c) => {
            if (c && c.lastMessage && String(c.lastMessage.id) === String(message.id)) {
              return {
                ...c,
                lastMessage: message,
              };
            }
            return c;
          });
        } else {
          chat.receivedMessage.set(message);
          pluginEmit("message:received", { message, chatId: message.chatId });
          if (typeof message.text === "string" && message.text.trim()) {
            decryptMessages(0, message.chatId, [message]).catch(() => {});
          }

          const myId = Number(get(currentUser));
          const isOutgoing = Number(message.sender) === myId || Number(message.from) === myId;
          const msgTime = message.time || Date.now();

          chat.chatInfo.update((c) => {
            const prev = c || chat.getInfo() || { id: message.chatId, type: "DIALOG" };
            return {
              ...prev,
              id: message.chatId,
              lastMessage: message,
              lastEventTime: msgTime,
              newMessages: isOutgoing ? (prev.newMessages || 0) : ((prev.newMessages || 0) + 1),
            };
          });

          currentRealChats.update((ids) => {
            const idStr = String(message.chatId);
            const currentList = ids || [];
            const alreadyInList = currentList.some(id => String(id) === idStr);
            const latestInfo = chat.getInfo();
            const shouldBeInList = alreadyInList || isChatInUserList(latestInfo, myId);
            if (!shouldBeInList) {
              return currentList;
            }
            const filtered = currentList.filter(id => String(id) !== idStr);
            return [message.chatId, ...filtered];
          });

          const rawAttaches = message.attaches || message.attachments || [];
          const callAttach = rawAttaches.find(a => ((a._type || a.type) === 'CALL' && a.hangupType != null) || a.hangupType != null);
          if (callAttach) {
            CallService.dismissIncomingCall();
          }

          if (!isOutgoing) {
            if (message.text) {
              const call = get(activeCall);
              if (call && (call.phase === CALL_PHASE.ACTIVE || call.phase === CALL_PHASE.CONNECTING)) {
                getCurrentAccount().then(async (acc) => {
                  if (acc?.id) {
                    const decrypted = await batchDecrypt(Number(acc.id), Number(message.chatId), [message]).catch(() => null);
                    const dec = decrypted?.[String(message.id)];
                    if (dec?.is_handshake_request && dec.handshake_data) {
                      dismissRequest(message.chatId, message.id, dec.handshake_data);
                      CallService.handleIncomingChatHandshake({
                        chatId: message.chatId,
                        messageId: message.id,
                        handshakeData: dec.handshake_data,
                      });
                    } else if (dec?.is_handshake_accept && dec.handshake_data) {
                      CallService.handleIncomingChatAccept(dec.handshake_data, dec.handshake_data, message.chatId);
                    }
                  }
                }).catch(() => {});
              }
            }
            const info = chat.getInfo();
            if (info?.type === "DIALOG") {
              let peerId = null;
              if (info?.participants && Object.keys(info.participants).length > 0) {
                const other = Object.keys(info.participants).find(id => String(id) !== String(myId));
                if (other) peerId = Number(other);
              }
              if (!peerId && myId && message.chatId) {
                try {
                  peerId = Number(BigInt(message.chatId) ^ BigInt(myId));
                } catch {}
              }
              const contact = peerId ? await getContactDirect(peerId) : null;

              newMessage(
                message.chatId,
                chat,
                contact,
                message
              );
            } else {
              let contact = null;
              if (message.sender) {
                contact = await getContactDirect(message.sender);
              }
              newMessage(
                message.chatId,
                chat,
                contact,
                message
              );
            }
          }
        }
      } else if (opc === 129) {
        const p = response.payload;
        if (p?.chatId && p?.userId) {
          const senderContact = getContact(p.userId);
          const contactObj = get(senderContact);
          const userName = contactObj?.names?.[0]?.name || contactObj?.firstName || "";
          setChatTyping(p.chatId, p.userId, userName, p.action || "typing");
        }
      } else if (opc === 130) {
        const payload = response.payload;
        if (payload?.chatId && payload?.mark && payload?.setAsUnread !== true) {
          const chatId = payload.chatId;
          const userId = Number(payload.userId);
          const mark = Number(payload.mark);
          const myId = Number(get(currentUser));

          const chat = getChat(chatId);
          chat.readReceipt?.set({ userId, mark });

          chat.chatInfo.update((current) => {
            if (!current) return current;
            const participants = { ...(current.participants || {}), [userId]: mark };
            let otherReadTime = current.otherReadTime || 0;
            if (userId !== myId && mark > otherReadTime) {
              otherReadTime = mark;
            }
            return { ...current, participants, otherReadTime };
          });
        }
      } else if (opc === 132) {
        const p = response.payload;
        if (p?.userId) {
          const fallbackSeenSec = Math.floor((Date.now() + (sessionGet("drift") || 0)) / 1000);
          applyPresenceMap({ [p.userId]: p.presence || p }, fallbackSeenSec);
        }
      } else if (opc === 136) {
        const { videoId, fileId } = response.payload;
        const id = videoId ?? fileId;
        if (id != null) {
          this.notify[id]?.();
          this.notify[String(id)]?.();
          if (!isNaN(Number(id))) this.notify[Number(id)]?.();
        }
      } else if (opc === 243) {
        const p = response.payload;
        const stateObj = p?.pinnedMessagesState;
        const cid = stateObj?.chatId ?? p?.chatId;
        if (cid != null && stateObj) {
          const c = getChat(cid);
          c.chatInfo.update((current) => {
            if (!current) return current;
            return { ...current, pinnedMessagesState: stateObj };
          });
        }
      } else if (opc === 277) {
        const p = response.payload;
        if (p?.folders) {
          const sorted = sortFolders(p.folders, p.foldersOrder || []);
          currentFolders.set(sorted);
        } else if (p?.folder) {
          currentFolders.update((folders) => {
            const list = folders || [];
            const idx = list.findIndex((f) => String(f.id) === String(p.folder.id));
            if (idx !== -1) {
              const copy = [...list];
              copy[idx] = { ...copy[idx], ...p.folder };
              return copy;
            }
            return [...list, p.folder];
          });
        }
      } else if (opc === 150) {
        const p = response.payload;
        if (p?.type === "FAVORITE_STICKER_SET") {
          handlePushUpdate(p.id, p.updateType);
        }
      } else if (opc === 293) {
        handleTranscriptionPush(response.payload);
      } else if (opc === 142 || opc === 140) {
        const p = response.payload;
        const cId = p?.chatId || p?.chat?.id;
        const messageIds = p?.messageIds || (p?.messageId ? [p.messageId] : []);
        if (cId && messageIds.length) {
          const chat = getChat(cId);
          for (const mId of messageIds) {
            chat.markMessageDeleted?.(mId);
          }
          chat.deletedMessages?.set({ messageIds: messageIds.map(String), chatId: cId });
          pluginEmit("messages:deleted", { messageIds: messageIds.map(String), chatId: cId });
        }
      } else if (opc === 131) {
        const contact = response.payload?.contact;
        if (contact && contact.id != null) {
          updateContact(contact);
          if (Number(contact.id) === Number(get(currentUser))) {
            currentUserDetails.set(contact);
          }
        }
      } else if (opc === 134) {
        const cfg = response.payload?.config || response.payload;
        if (cfg?.chats && typeof cfg.chats === "object") {
          for (const [cidKey, chatConf] of Object.entries(cfg.chats)) {
            if (!chatConf || typeof chatConf !== "object") continue;
            const ddu = chatConf.dontDisturbUntil ?? chatConf.chatSettings?.dontDisturbUntil ?? chatConf.options?.sound?.dontDisturbUntil;
            if (ddu === undefined) continue;
            getChat(cidKey).chatInfo.update((current) => (current ? { ...current, dontDisturbUntil: ddu } : current));
          }
        }
        if (cfg?.user) {
          const acc = await getCurrentAccount().catch(() => null);
          applyUserConfig(cfg.user, acc?.id);
        }
      } else if (opc === 135) {
        const chatPayload = response.payload?.chat;
        if (chatPayload && chatPayload.id != null) {
          const ddu = chatPayload.dontDisturbUntil ?? chatPayload.chatSettings?.dontDisturbUntil ?? chatPayload.options?.sound?.dontDisturbUntil;
          getChat(chatPayload.id).chatInfo.update((current) => ({
            ...(current || {}),
            ...chatPayload,
            ...(ddu !== undefined ? { dontDisturbUntil: ddu } : {}),
          }));
        }
      } else if (opc === 137) {
        if (response.payload) {
          CallService.handleIncomingPush(response.payload);
        }
      } else if (opc === 159) {
        const contact = response.payload?.profile?.contact || response.payload?.contact;
        if (contact && contact.id != null) {
          const fullContact = {
            ...contact,
            profileOptions: response.payload?.profile?.profileOptions || contact.profileOptions,
          };
          currentUserDetails.set(fullContact);
          updateContact(fullContact);
        }
      } else if (opc === 216) {
        if (response.payload) {
          this.handleStoryPush(response.payload);
        }
      } else if (opc === 155 || opc === 156) {
        const p = response.payload;
        if (p?.chatId && p?.messageId) {
          const chatId = p.chatId;
          const messageId = String(p.messageId);
          const rInfo = p.reactionInfo || {};
          const totalCount = Number(p.totalCount ?? rInfo.totalCount ?? 0);
          const counters = p.counters || rInfo.counters || [];
          const yourReaction = p.yourReaction !== undefined ? p.yourReaction : rInfo.yourReaction;
          const chat = getChat(chatId);

          chat.reactionUpdate?.set?.({
            chatId,
            messageId,
            totalCount,
            counters,
            yourReaction,
          });

          const openedChats = sessionGet("openedChats") || [];
          const isChatOpen = openedChats.some((id) => String(id) === String(chatId));
          const isSelf = opc === 156 || (yourReaction != null && totalCount > 0);

          chat.chatInfo.update((current) => {
            if (!current) return current;
            const prev = { ...current };
            const rawReaction = counters?.[0]?.reaction;
            const lastReactionEmoji = (typeof rawReaction === "object" ? rawReaction?.id : rawReaction) || "❤️";

            if (isChatOpen || isSelf) {
              if (totalCount === 0 || isChatOpen) {
                prev.hasReaction = false;
                prev.unreadReactions = 0;
                prev.lastReaction = null;
              }
            } else if (totalCount > 0) {
              prev.hasReaction = true;
              prev.lastReaction = lastReactionEmoji;
              prev.unreadReactions = 1;
            } else {
              prev.hasReaction = false;
              prev.unreadReactions = 0;
              prev.lastReaction = null;
            }

            return prev;
          });

          pluginEmit("message:reactions", {
            chatId,
            messageId,
            totalCount,
            counters,
          });
        }
      }
    });
  }

  waitForProcessing(id, timeoutMs = 25000) {
    return new Promise((resolve) => {
      const cleanup = () => {
        delete this.notify[id];
        delete this.notify[String(id)];
        if (!isNaN(Number(id))) delete this.notify[Number(id)];
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve(false);
      }, timeoutMs);
      const cb = () => {
        clearTimeout(timer);
        cleanup();
        resolve(true);
      };
      this.notify[id] = cb;
      this.notify[String(id)] = cb;
      if (!isNaN(Number(id))) this.notify[Number(id)] = cb;
    });
  }

  async init(forceSync = false, isReconnect = false) {
    if (this.initializing) {
      const res = await this.initializing;
      if (forceSync && !sessionGet("sync")) {
        await this.sync();
      }
      return res;
    }

    this.initializing = (async () => {
      try {
        if (!isReconnect && this.latest_init && this.latest_init_sync === forceSync && this.latest_init > Date.now() - 3000) {
          return false;
        }

        const account = await getCurrentAccount();

        if (account?.encryption && !account.unlocked) {
          return false;
        }

        if (!account?.meta?.device)
          throw new Error("No device entry");

        loadAccountNotificationSettings(account.id);

        if (this.unlisten) await this.unlisten();
        await this.startListener();

        this.latest_init = Date.now();
        this.latest_init_sync = forceSync;
        sessionSet("connected", false);
        sessionSet("sync", false);
        if (!this.synchronizedPending) {
          this.synchronizedPending = true;
          this.synchronized = new Promise((resolve) => (this.resolve_sync = resolve));
        }

        if (forceSync) {
          const t0 = Date.now();
          const res = await invoke("attach_ui_session", {
            accountId: account.id,
          });
          const rtt = Date.now() - t0;
          const isError = !res || Boolean(res.error) || !res.snapshot;
          if (!isError) {
            sessionSet("connected", true);
            await this.hydrateSessionSnapshot(account, res.snapshot, rtt);
            return true;
          }
          this.latest_init = 0;
          sessionSet("connected", false);
          sessionSet("sync", false);
          this.synchronizedPending = false;
          if (this.resolve_sync) {
            this.resolve_sync();
          }
          if (!isReconnect) {
            alert(res?.message || res?.text || res?.error || "Ошибка подключения");
          }
          return false;
        }

        const response = await invoke("init", {
          userId: get(currentUser),
          token: account.meta.token,
          identity: account.meta.device,
        });

        const isError = !response || Boolean(response.error) || (response.type && response.type !== "ApiResponse");

        if (!isError) {
          sessionSet("connected", true);
          if (response?.isVpn) {
            vpnStatus.update(s => ({ ...s, is_vpn: true, server_detected: true }));
          }
          return true;
        } else {
          this.latest_init = 0;
          sessionSet("connected", false);
          sessionSet("sync", false);
          this.synchronizedPending = false;
          if (this.resolve_sync) {
            this.resolve_sync();
          }
          if (!isReconnect) {
            alert(response?.message || response?.text || response?.error || "Ошибка подключения");
          }
          return false;
        }
      } catch (e) {
        this.latest_init = 0;
        throw e;
      } finally {
        this.initializing = null;
      }
    })();

    return await this.initializing;
  }

  async startAuth(phone) {
    const device = sessionGet("device");

    if (!device)
      throw new Error("Device data can't be undefined");

    const response = await invoke("init", {
      identity: device
    });

    if (!response || response.error || (response.type && response.type !== "ApiResponse")) {
      return response || { error: "connection.failed", message: "Handshake failed" };
    }
    if (response["app-update-type"] === 1) {
      return { error: "app.update.required", message: "Требуется обновление клиента" };
    }

    const auth = await invoke("start_auth", { phone });

    const success = !!auth.token;
    if (!success) return auth;

    return {
      success: true,
      codeLength: auth.codeLength,
      codeDelay: auth.codeDelay || (auth.altActionDuration ? Math.round(auth.altActionDuration / 1000) : 60),
      ...auth,
    };
  }

  async resendAuth(phone) {
    const auth = await invoke("resend_auth", { phone });

    const success = !!auth.token;
    if (!success) return auth;

    return {
      success: true,
      codeLength: auth.codeLength,
      codeDelay: auth.codeDelay || (auth.altActionDuration ? Math.round(auth.altActionDuration / 1000) : 60),
      ...auth,
    };
  }

  async checkCode(code) {
    return await invoke("check_code", { code });
  }

  async submitRegister(first_name, last_name = null) {
    const response = await invoke("register", {
      firstName: first_name,
      lastName: last_name,
    });
    return this._handleLoginResponse(response);
  }

  async submitRegisterWithAvatar(first_name, last_name = null, photo_id = null, avatar_type = "PRESET_AVATAR") {
    const response = await invoke("register_full", {
      firstName: first_name,
      lastName: last_name,
      photoId: photo_id,
      avatarType: photo_id ? avatar_type : null,
    });
    return this._handleLoginResponse(response);
  }

  async checkCallStatus(track_id) {
    const response = await invoke("check_call_status", { trackId: track_id });
    if (response?.tokenAttrs?.LOGIN?.token || response?.token) {
      return this._handleLoginResponse(response);
    }
    return response;
  }

  async authByTrack(track_id) {
    const response = await invoke("auth_by_track", { trackId: track_id });
    if (response?.tokenAttrs?.LOGIN?.token || response?.token) {
      return this._handleLoginResponse(response);
    }
    return response;
  }

  async login(code) {
    const checkCode = await invoke("check_code", { code });
    if (checkCode?.passwordChallenge) {
      return checkCode;
    }
    return this._handleLoginResponse(checkCode);
  }

  async register(code, first_name) {
    const checkCode = await invoke("check_code", { code });
    if (checkCode?.passwordChallenge) {
      return checkCode;
    }
    let register;
    if (checkCode?.profile) {
      register = checkCode;
    } else {
      register = await invoke("register", {
        firstName: first_name,
      });
    }
    return this._handleLoginResponse(register);
  }

  async _handleLoginResponse(payload, fallbackToken = null) {
    const token = payload?.tokenAttrs?.LOGIN?.token || payload?.token || fallbackToken;
    if (!token) return payload;

    let device = sessionGet("device");
    if (!device) {
      device = await getDevice();
      if (device) sessionSet("device", device);
    }

    const accountEntry = await addAccount(
      token,
      device
    );

    await setCurrentAccount(accountEntry.id);

    const contact = payload.profile?.contact || payload.contact;
    const resolvedUserId = contact?.id || payload.accountId || payload.account_id || payload.profile?.id || payload.account?.id || payload.userId || payload.user_id || accountEntry.id;

    if (contact) {
      const fullContact = {
        ...contact,
        profileOptions: payload.profile?.profileOptions || contact.profileOptions,
      };
      await setAccountContact(accountEntry.id, fullContact);
      currentUserDetails.set(fullContact);
    }

    const ok = await this.init(true, true);
    if (!ok) {
      throw new Error("Не удалось подключиться к серверу после входа");
    }

    currentUser.set(resolvedUserId);
    initDrafts().catch(() => {});

    return {
      success: true,
      payload
    };
  }

  async importAccount(token, device = null) {
    if (!token) throw new Error("Токен не указан");

    let dev = device;
    if (!dev) {
      dev = sessionGet("device") || (await getDevice());
      if (dev) sessionSet("device", dev);
    }

    const accountEntry = await addAccount(token, dev);
    await setCurrentAccount(accountEntry.id);

    const ok = await this.init(true, true);
    if (!ok) {
      throw new Error("Не удалось подключиться к серверу после импорта");
    }

    return accountEntry;
  }

  async handleLoginResponse(payload, fallbackToken = null) {
    return this._handleLoginResponse(payload, fallbackToken);
  }

  async checkPassword(password, trackId) {
    const args = { password, trackId };
    let response = await invoke("check_password", args);
    // NotConnected is returned before the password is sent. Reuse the same
    // device and challenge without requesting a new verification code.
    if (response?.type === "NotConnected") {
      const device = sessionGet("device");
      if (!device) return { error: "Начните вход заново" };
      const connection = await invoke("init", { identity: device });
      if (!connection || connection.error || connection.type) {
        return { error: parseApiError(connection) };
      }
      response = await invoke("check_password", args);
    }
    if (!response?.tokenAttrs?.LOGIN?.token && !response?.token) {
      return { error: parseApiError(response) };
    }
    return this._handleLoginResponse(response);
  }

  async twoFactor(action, payload = null) {
    await this.waitSync();
    const res = await invoke("two_factor", { action, payload });
    if (res && (res.error || res.type === "ApiResponse" || res.type === "Error")) {
      const msg = parseApiError(res);
      const err = new Error(msg);
      err.payload = res;
      throw err;
    }
    return res;
  }

  async getTwoFactorStatus() {
    try {
      const details = await this.twoFactor("status");
      const pwd = details?.password || details || {};
      const profile = get(currentUserDetails);
      const profileEnabled = profile?.profileOptions?.includes(2) || false;
      const enabled = pwd.enabled !== undefined ? Boolean(pwd.enabled) : profileEnabled;
      return {
        trackId: details?.trackId || null,
        enabled,
        hint: pwd.hint || null,
        email: pwd.email || null,
      };
    } catch (e) {
      const profile = get(currentUserDetails);
      return {
        trackId: null,
        enabled: Boolean(profile?.profileOptions?.includes(2)),
        hint: null,
        email: null,
      };
    }
  }

  requestTwoFactorEmailCode(trackId, email) {
    return this.twoFactor("request_email", { trackId, email });
  }

  async setupTwoFactorPassword({ password, hint, email, code, trackId }) {
    const res = await this.twoFactor("setup", { password, hint, email, code, trackId });
    currentUserDetails.update((c) => {
      if (!c) return c;
      const opts = new Set(c.profileOptions || []);
      opts.add(2);
      return { ...c, profileOptions: Array.from(opts) };
    });
    return res;
  }

  changeTwoFactorPassword({ currentPassword, newPassword, newHint }) {
    return this.twoFactor("change", { currentPassword, newPassword, newHint });
  }

  async removeTwoFactorPassword({ currentPassword }) {
    const res = await this.twoFactor("disable", { currentPassword });
    currentUserDetails.update((c) => {
      if (!c) return c;
      const opts = new Set(c.profileOptions || []);
      opts.delete(2);
      return { ...c, profileOptions: Array.from(opts) };
    });
    return res;
  }

  async removeAccountOnly(account) {
    const activeUserId = get(currentUser);
    const currentAcc = await getCurrentAccount().catch(() => null);
    const isCurrent =
      (activeUserId && (activeUserId === account?.contact?.id || activeUserId === account?.id)) ||
      (currentAcc?.id && currentAcc.id === account?.id);

    await invoke("disconnect_account", { accountId: account.id }).catch(() => {});
    await removeAccount(account.id);

    if (isCurrent) {
      await setCurrentAccount(null).catch(() => {});
      this.disconnect();
    }
  }

  async logoutAccount(account) {
    if (account?.encryption && !account?.unlocked) {
      throw new Error("Account is encrypted and locked");
    }

    const activeUserId = get(currentUser);
    const currentAcc = await getCurrentAccount().catch(() => null);
    const isCurrent =
      (activeUserId && (activeUserId === account?.contact?.id || activeUserId === account?.id)) ||
      (currentAcc?.id && currentAcc.id === account?.id);

    const res = await invoke("logout", { accountId: account.id });
    if (res?.error === "account.locked") {
      throw new Error("Account is encrypted and locked");
    }

    await removeAccount(account.id);

    if (isCurrent) {
      await setCurrentAccount(null).catch(() => {});
      this.disconnect();
    }
  }

  async logout(userId = get(currentUser), redirect = true) {
    const currentAcc = await getCurrentAccount().catch(() => null);
    const wasCurrent = get(currentUser) === userId;

    try {
      await invoke("logout", { accountId: currentAcc?.id ?? null });
    } catch (e) {
      console.error(e);
    }

    if (currentAcc?.id) {
      await removeAccount(currentAcc.id);
    } else if (userId) {
      await removeAccountByUserId(userId);
    }

    await setCurrentAccount(null).catch(() => {});

    if (wasCurrent) this.disconnect();

    if (redirect) goto("/auth/login");
  }

  async closeAllSessions() {
    await this.waitSync();

    await invoke("close_all_sessions");

    const userId = get(currentUser);
    const userDetails = get(currentUserDetails);

    this.disconnect();

    await removeAccountByUserId(userId);

    goto("/auth/login");
  }

  disconnect() {
    currentUserDetails.set(null);
    currentUser.set(null);

    sessionSet("sync", false);
    sessionSet("connected", false);
    this.latest_init = 0;
    this.synchronizedPending = true;
    if (this.resolve_sync) {
      this.resolve_sync();
    }
    this.synchronized = new Promise((resolve) => (this.resolve_sync = resolve));
    if (this.unlisten) {
      this.unlisten();
      this.unlisten = null;
    }
    if (this.unlistenOnline) {
      this.unlistenOnline();
      this.unlistenOnline = null;
    }
    if (this.unlistenExpired) {
      this.unlistenExpired();
      this.unlistenExpired = null;
    }
    if (this.unlistenForeground) {
      this.unlistenForeground();
      this.unlistenForeground = null;
    }
    invoke("detach_ui_session").catch(() => {});
    invoke("disconnect").catch(() => {});
    invoke("lock_crypto_session").catch(() => {});
  }

  async hydrateSessionSnapshot(account, snapshot, rtt = 0) {
    if (!snapshot) return null;
    let hasNewCalls = Boolean(snapshot.videoChatHistory);

    try {
      if (typeof snapshot.serverTimeDelta === "number" && Number.isFinite(snapshot.serverTimeDelta)) {
        sessionSet("drift", snapshot.serverTimeDelta);
      } else if (snapshot.time) {
        const offset = Math.ceil(snapshot.time - (Date.now() - rtt / 2));
        sessionSet("drift", offset);
      } else if (sessionGet("drift") == null) {
        sessionSet("drift", 0);
      }

      const { chats = [], contacts = [], profile, folders, serverConfig: srvCfg, userSettings, presence } = snapshot;
      this._chatMarker = Number(snapshot.chatMarker || 0);

      if (profile?.contact) {
        const fullContact = {
          ...profile.contact,
          profileOptions: profile.profileOptions || profile.contact.profileOptions,
        };
        await setAccountContact(account.id, fullContact);
        currentUserDetails.set(fullContact);
        currentUser.set(profile.contact.id);
        initDrafts().catch(() => {});
      }

      const cachedContacts = await getCachedContacts();
      const cachedIds = new Set(
        (Array.isArray(cachedContacts) ? cachedContacts : [])
          .map((c) => (typeof c === "object" && c !== null ? Number(c.id) : Number(c)))
          .filter((id) => id > 0)
      );
      let requireInfo = new Set();

      if (Array.isArray(chats) && chats.length) {
        chats.forEach((chat) => {
          if (chat.type === "DIALOG" && chat.participants) {
            Object.keys(chat.participants).forEach((member) => {
              const memId = Number(member);
              if (memId > 0 && !cachedIds.has(memId)) {
                requireInfo.add(memId);
              }
            });
          }
        });
      }

      if (Array.isArray(contacts) && contacts.length) {
        currentRealContacts.set(contacts.map((c) => c.id));
        contacts.forEach((c) => updateContact(c));
      }

      if (requireInfo.size) {
        await syncContacts(contacts, requireInfo);
      }

      const currentChats = Array.isArray(chats) && chats.length ? chats : await loadChats();
      for (const c of currentChats) {
        getChat(c.id).chatInfo.set(c);
      }
      const myCurrentId = profile?.contact?.id || get(currentUser);
      const userActiveChats = currentChats.filter((c) => isChatInUserList(c, myCurrentId));
      currentRealChats.set(userActiveChats.map((x) => x.id));

      invoke("set_chats_for_telemetry", {
        chats: currentChats.map((c) => ({ chatId: c.id, chatType: c.type })),
      }).catch(() => {});

      if (folders?.FOLDERS) {
        const sorted = sortFolders(folders.FOLDERS, folders.foldersOrder || []);
        currentFolders.set(sorted);
      } else if (Array.isArray(folders) && folders.length) {
        currentFolders.set(folders);
      } else {
        this.getFolders().catch(() => {});
      }

      if (presence && typeof presence === "object") {
        applyPresenceMap(presence, 0);
      }

      if (srvCfg && typeof srvCfg === "object") {
        serverConfig.set(srvCfg);
      }

      if (userSettings && typeof userSettings === "object") {
        applyUserConfig(userSettings, account.id);
        applyPrivacyConfig(userSettings, account.id);
      }

      const entryBanners = srvCfg?.["settings-entry-banners"];
      if (Array.isArray(entryBanners)) {
        const appIdsPatch = {};
        for (const banner of entryBanners) {
          const items = banner?.items;
          if (Array.isArray(items)) {
            for (const item of items) {
              const appId = item?.appid;
              const icon = (item?.icon || "").toLowerCase();
              if (appId) {
                if (icon.includes("sferum")) {
                  appIdsPatch.sferumId = Number(appId);
                }
                if (icon.includes("digital")) {
                  appIdsPatch.digitalId = Number(appId);
                }
              }
            }
          }
        }
        if (Object.keys(appIdsPatch).length > 0) {
          invoke("common_store_load", { store: "known_app_ids" })
            .catch(() => null)
            .then((cur) =>
              invoke("common_store_save", {
                store: "known_app_ids",
                data: { ...(cur && typeof cur === "object" ? cur : {}), ...appIdsPatch },
              })
            )
            .catch(() => {});
        }
      }

      setupPushNotifications();
      sessionSet("sync", true);
      flushPresenceQueue();
    } catch (e) {
      sessionSet("sync", false);
      const text = e?.toString() || "";
      if (!text.includes("Account is encrypted and locked")) {
        console.error(e);
        if (text.includes("login.token")) await this.logout();
      }
    } finally {
      this.synchronizedPending = false;
      if (this.resolve_sync) {
        this.resolve_sync();
      }
      if (sessionGet("sync")) {
        ensureReactionsLoaded().catch(() => {});
        loadStoriesCacheFromDisk().then(() => refreshStoriesFeed(this)).catch(() => {});
        if (hasNewCalls) {
          invoke("get_calls", { forward: false, count: 100 })
            .then((calls) => {
              if (calls) {
                const normalized = Array.isArray(calls)
                  ? { history: calls, hasMore: false }
                  : (calls.history ? calls : { history: [], ...calls });
                currentSessionCalls.set(normalized);
              }
            })
            .catch(() => {});
        }
      }
    }

    return snapshot;
  }

  async sync() {
    if (this.syncing) {
      return this.syncing;
    }
    if (sessionGet("sync")) {
      return;
    }

    this.syncing = (async () => {
      try {
        const account = await getCurrentAccount();
        const t0 = Date.now();
        const res = await invoke("attach_ui_session", {
          accountId: account.id,
        });
        const rtt = Date.now() - t0;
        if (!res || res.error || !res.snapshot) {
          sessionSet("sync", false);
          return null;
        }
        sessionSet("connected", true);
        return await this.hydrateSessionSnapshot(account, res.snapshot, rtt);
      } catch (e) {
        sessionSet("sync", false);
        const text = e?.toString() || "";
        if (!text.includes("Account is encrypted and locked")) {
          console.error(e);
          if (text.includes("login.token")) await this.logout();
        }
        return null;
      } finally {
        this.synchronizedPending = false;
        if (this.resolve_sync) {
          this.resolve_sync();
        }
        this.syncing = null;
      }
    })();

    return await this.syncing;
  }

  async fetchContacts(userIds) {
    await this.waitSync();
    return invoke("fetch_contacts", { userIds });
  }

  async fetchPresence(userIds) {
    const ids = (Array.isArray(userIds) ? userIds : [userIds])
      .map(Number)
      .filter((id) => Number.isSafeInteger(id) && id > 0);
    if (ids.length === 0) return { presence: {} };
    await this.waitSync();
    const res = await invoke("fetch_presence", { userIds: ids });
    if (res?.presence && typeof res.presence === "object") {
      applyPresenceMap(res.presence, 0);
    }
    return res;
  }

  async getMessages(chatId, from_time = Date.now() + Number(sessionGet("drift") || 0), backward = 40, forward = 0) {
    await this.waitSync();

    let isInteractive = true;
    try {
      const account = await getCurrentAccount();
      if (account?.meta?.presence === false) {
        isInteractive = false;
      }
    } catch {}

    const payload = {
      chatId,
      options: {
        from_time,
        backward,
        forward,
        get_chat: false,
        get_messages: true,
        item_type: "REGULAR",
        interactive: isInteractive
      }
    };

    return await invoke("fetch_history", payload);
  }

  async loadMoreChats(count = 50) {
    await this.waitSync();
    if (!this._chatMarker || this._chatMarker <= 0 || this._loadingMoreChats) return [];
    this._loadingMoreChats = true;
    try {
      const res = await invoke("get_chats_list", { marker: Number(this._chatMarker), count: Number(count) });
      const chats = Array.isArray(res?.chats) ? res.chats : [];
      this._chatMarker = Number(res?.marker || 0);
      if (chats.length > 0) {
        await saveChats(chats).catch(() => {});
        const myId = get(currentUser);
        for (const c of chats) {
          if (c?.id != null) {
            getChat(c.id).chatInfo.set(c);
          }
        }
        currentRealChats.update((ids) => {
          const next = new Set((ids || []).map((id) => String(id)));
          const out = [...(ids || [])];
          for (const c of chats) {
            if (c?.id != null && !next.has(String(c.id)) && isChatInUserList(c, myId)) {
              next.add(String(c.id));
              out.push(c.id);
            }
          }
          return out;
        });
      }
      return chats;
    } catch {
      return [];
    } finally {
      this._loadingMoreChats = false;
    }
  }

  async getNewerMessages(chatId, from_time, forward = 40) {
    return this.getMessages(chatId, from_time, 0, forward);
  }

  async sendMessage(message, chatId, params) {
    await this.waitSync();
    const result = await invoke("send_message", { message, chatId, params });
    pluginEmit("message:sent", { message, chatId, params, result });
    return result;
  }

  async sendStickerMessage(chatId, stickerId, notify = true) {
    await this.waitSync();
    return await invoke("send_sticker_message", {
      chatId: Number(chatId),
      stickerId: Number(stickerId),
      notify,
    });
  }

  async react(chatId, messageId, reaction) {
    await this.waitSync();
    const payload = {
      chatId: Number(chatId),
      messageId: String(messageId ?? "0"),
    };
    if (reaction) {
      payload.reaction = String(reaction);
      return await invoke("add_reaction", payload);
    }
    return await invoke("remove_reaction", payload);
  }

  async setPresence(online) {
    return await invoke("set_presence", { online: Boolean(online) });
  }

  async votePoll(chatId, messageId, pollId, answerIds) {
    await this.waitSync();
    return await invoke("vote_poll", {
      chatId: Number(chatId),
      messageId: String(messageId),
      pollId: Number(pollId),
      answerIds: (answerIds || []).map(Number),
    });
  }

  async getPollUpdates(chatId, messageId, pollId) {
    await this.waitSync();
    return await invoke("get_poll_updates", {
      chatId: Number(chatId),
      messageId: String(messageId),
      pollId: Number(pollId),
    });
  }

  async getPollVoters(chatId, messageId, pollId, answerId, from = 0, count = 50) {
    await this.waitSync();
    return await invoke("get_poll_voters", {
      chatId: Number(chatId),
      messageId: String(messageId),
      pollId: Number(pollId),
      answerId: Number(answerId),
      from: Number(from),
      count: Number(count),
    });
  }

  async getDetailedReactions(chatId, messageId, count = 100) {
    await this.waitSync();
    return await invoke("get_detailed_reactions", {
      chatId: Number(chatId),
      messageId: String(messageId),
      count: Number(count),
    });
  }

  async pinMessage(chatId, messageId, notify = true) {
    await this.waitSync();
    return await invoke("pin_message", {
      chatId: Number(chatId),
      messageId: String(messageId ?? "0"),
      notify: Boolean(notify),
    });
  }

  async unpinMessage(chatId) {
    await this.waitSync();
    return await invoke("pin_message", {
      chatId: Number(chatId),
      messageId: "0",
      notify: false,
    });
  }

  async getPinnedMessageStates(chatIds) {
    await this.waitSync();
    return await invoke("get_pinned_message_states", {
      chatIds: (chatIds || []).map((id) => Number(id)),
    });
  }

  async getPinnedMessages(chatId) {
    await this.waitSync();
    return await invoke("get_pinned_messages", {
      chatId: Number(chatId),
    });
  }

  async updatePinnedMessages(chatId, action, messageIds = [], { forMe = false, notify = true } = {}) {
    await this.waitSync();
    return await invoke("update_pinned_messages", {
      chatId: Number(chatId),
      action: Number(action),
      messageIds: (messageIds || []).map((id) => String(id)),
      forMe: Boolean(forMe),
      notify: Boolean(notify),
    });
  }

  async deleteMessage(chatId, messageId, forMe) {
    await this.waitSync();
    try {
      const account = await getCurrentAccount();
      if (account?.id) {
        await invoke("remove_message_from_storage", {
          account: Number(account.id),
          chatId: Number(chatId),
          messageId: String(messageId),
        }).catch(() => {});
      }
    } catch {}
    return await invoke("delete_message", { chatId, messageId, forMe });
  }

  async deleteMessages(chatId, messageIds, forMe) {
    await this.waitSync();
    try {
      const account = await getCurrentAccount();
      if (account?.id) {
        for (const mid of messageIds) {
          invoke("remove_message_from_storage", {
            account: Number(account.id),
            chatId: Number(chatId),
            messageId: String(mid),
          }).catch(() => {});
        }
      }
    } catch {}
    return await invoke("delete_messages", {
      chatId: Number(chatId),
      messageIds: messageIds.map(String),
      forMe: Boolean(forMe),
    });
  }

  async getComplaintReasons() {
    await this.waitSync();
    return await invoke("get_complaint_reasons");
  }

  async sendComplaint(reasonId, typeId, ids, parentId = null) {
    await this.waitSync();
    return await invoke("send_complaint", {
      reasonId: Number(reasonId),
      typeId: Number(typeId),
      ids: ids.map(String),
      parentId: parentId != null ? Number(parentId) : null,
    });
  }

  async editMessage(chatId, messageId, text, attaches = [], elements = []) {
    await this.waitSync();
    let res;
    try {
      res = await invoke("edit_message", {
        chatId: Number(chatId),
        messageId: String(messageId),
        text: String(text || ""),
        attaches: attaches || [],
        elements: elements || [],
      });
    } catch (e) {
      const msg = parseApiError(e);
      const err = new Error(msg);
      err.payload = e;
      throw err;
    }
    if (res && res.error) {
      const msg = parseApiError(res);
      const err = new Error(msg);
      err.payload = res;
      throw err;
    }
    return res;
  }

  async sendButtonCallback(chatId, messageId, callbackId, payload) {
    await this.waitSync();
    return await invoke("send_button_callback", {
      chatId,
      messageId: messageId.toString(),
      callbackId,
      payload: payload ?? null,
    });
  }

  async sendBotStart(chatId, startPayload) {
    await this.waitSync();
    return await invoke("send_bot_start", {
      chatId,
      startPayload: startPayload ?? null,
    });
  }

  async getBotInfo(botId) {
    await this.waitSync();
    return await invoke("get_bot_info", { botId });
  }

  async getChatBotCommands(chatId) {
    await this.waitSync();
    return await invoke("get_chat_bot_commands", { chatId });
  }

  async suspendBot(botId, value = true) {
    await this.waitSync();
    return await invoke("suspend_bot", {
      botId: Number(botId),
      value: Boolean(value),
    });
  }

  async resolveLink(link) {
    await this.waitSync();
    return await invoke("resolve_link", { link });
  }

  async setChatMute(chatId, dontDisturbUntil) {
    await this.waitSync();
    const res = await invoke("set_chat_mute", {
      chatId: Number(chatId),
      dontDisturbUntil: Number(dontDisturbUntil),
    });
    if (!res || res.error || res.type) {
      throw res || new Error("set_chat_mute failed");
    }
    const chat = getChat(chatId);
    chat.chatInfo.update((c) => ({
      ...(c || chat.getInfo() || { id: chatId }),
      dontDisturbUntil: Number(dontDisturbUntil),
    }));
    return res;
  }

  async updateUserSettings(settings) {
    await this.waitSync();
    const account = await getCurrentAccount();
    return await invoke("update_user_settings", { accountId: account.id, settings });
  }

  async getBlacklist(from = 0, count = 100) {
    await this.waitSync();
    return await invoke("get_blacklist", { from, count });
  }

  async addToBlacklist(contactId) {
    await this.waitSync();
    return await invoke("add_to_blacklist", { contactId: Number(contactId) });
  }

  async removeFromBlacklist(contactId) {
    await this.waitSync();
    return await invoke("remove_from_blacklist", { contactId: Number(contactId) });
  }

  async getFolders(folderSync = null) {
    await this.waitSync();
    const res = await invoke("get_folders", { folderSync });
    if (res?.folders) {
      const sorted = sortFolders(res.folders, res.foldersOrder || []);
      currentFolders.set(sorted);
      return sorted;
    }
    return [];
  }

  async createFolder(folder) {
    const generatedId = folder?.id || (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `f_${Date.now()}_${Math.random().toString(36).slice(2)}`);
    return await this.updateFolder({ ...folder, id: generatedId });
  }

  async updateFolder(folder) {
    const stringId = String(folder?.id || (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `f_${Date.now()}_${Math.random().toString(36).slice(2)}`));
    const normalized = {
      ...folder,
      id: stringId,
      filters: (folder.filters || []).map(Number),
      include: (folder.include || []).map(Number),
      options: (folder.options || []).map(Number),
      favorites: (folder.favorites || []).map(Number),
    };

    currentFolders.update((folders) => {
      const list = folders || [];
      const idx = list.findIndex((f) => String(f.id) === stringId);
      if (idx !== -1) {
        const copy = [...list];
        copy[idx] = { ...copy[idx], ...normalized };
        return copy;
      }
      return [...list, normalized];
    });

    await this.waitSync();
    const res = await invoke("update_folder", {
      id: stringId,
      title: normalized.title,
      include: normalized.include,
      filters: normalized.filters,
      options: normalized.options,
      favorites: normalized.favorites,
    });
    if (res?.folders) {
      const sorted = sortFolders(res.folders, res.foldersOrder || []);
      currentFolders.set(sorted);
    } else if (res?.folder) {
      currentFolders.update(folders => {
        const idx = folders.findIndex(f => String(f.id) === String(res.folder.id));
        if (idx !== -1) {
          folders[idx] = res.folder;
          return [...folders];
        }
        return [...folders, res.folder];
      });
    }
    return res;
  }

  async reorderFolders(foldersOrder) {
    await this.waitSync();
    const res = await invoke("reorder_folders", { foldersOrder });
    currentFolders.update(folders => sortFolders(folders, foldersOrder));
    return res;
  }

  async deleteFolders(folderIds) {
    await this.waitSync();
    const res = await invoke("delete_folders", { folderIds });
    currentFolders.update(folders => folders.filter(f => !folderIds.includes(f.id)));
    return res;
  }

  async addContact(name, phone) {
    await this.waitSync();
    let oldContact;
    const formatted = normalizePhone(phone);

    try {
      let response = await invoke("get_by_phone", { phone: formatted });
      oldContact = response.contact;
      if (!oldContact) throw response;
    } catch (error) {
      return { success: false, ...error };
    }

    const contactId = oldContact.id;

    const response = await invoke("add_contact", { contactId, firstName: name });

    if (!response.contact) return { success: false, ...response };
    const result = response.contact;

    const contact = {
      baseUrl: result.baseUrl,
      baseRawUrl: result.baseRawUrl,
      accountStatus: result.accountStatus,
      photoId: result.photoId,
      id: result.id,
      names: result.names,
      options: result.options,
      status: result.status,
      updateTime: result.updateTime,
      gender: result.gender,
      description: result.description,
    };

    await updateContact(contact);

    currentRealContacts.update((contacts) => {
      if (!contacts.includes(contactId)) return [...contacts, contactId];
      return contacts;
    });

    return { success: true };
  }

  async removeContact(contactId) {
    await this.waitSync();
    const response = await invoke("remove_contact", { contactId });
    currentRealContacts.update((contacts) =>
      contacts.filter((x) => x !== contactId),
    );
    return { success: true };
  }

  async getVideoById(chatId, messageId, videoId, token = null) {
    await this.waitSync();
    return await invoke("get_video_by_id", {
      chatId: Number(chatId),
      messageId: String(messageId),
      videoId: Number(videoId),
      token: token ? String(token) : null,
    });
  }

  async getFileById(chatId, messageId, fileId) {
    await this.waitSync();
    return await invoke("get_file_by_id", {
      chatId: Number(chatId),
      messageId: String(messageId),
      fileId: Number(fileId),
    });
  }

  async searchPublic(query) {
    await this.waitSync();
    return await invoke("search_public", { query, count: 5, type: "ALL" });
  }

  async searchMsg(query) {
    await this.waitSync();
    return await invoke("search_msg", { query, count: 30 });
  }

  async getChats(chatIds) {
    await this.waitSync();
    const ids = (chatIds || []).map((id) => Number(typeof id === "object" && id !== null ? id.id : id));
    return await invoke("get_chats", { chatIds: ids });
  }

  async getChat(chatId) {
    const id = Number(typeof chatId === "object" && chatId !== null ? chatId.id : chatId);
    await this.waitSync();
    return await invoke("get_chats", { chatIds: [id] });
  }

  async getChatMedia(chatId, messageId = null, attachTypes = ["AUDIO", "VIDEO"], forward = 0, backward = 60) {
    await this.waitSync();
    return await invoke("get_chat_media", {
      chatId: Number(chatId),
      messageId: messageId ? String(messageId) : null,
      attachTypes,
      forward,
      backward
    });
  }

  async getSessions() {
    await this.waitSync();
    return await invoke("get_sessions");
  }

  async uploadAttachment(attach) {
    await this.waitSync();
    const { type, path, mime } = attach;

    let response;
    if (type === "AUDIO") {
      response = await invoke("get_audio_upload", { count: 1 });
    } else if (type === "VIDEO" && attach.videoType === 1) {
      response = await invoke("get_video_note_upload", { count: 1 });
    } else {
      response = await invoke("get_" + type.toLowerCase() + "_upload", {
        count: 1,
        profile: false,
      });
    }

    if (!response?.url && !response?.info) {
      alert("Не удалось получить ссылку на загрузку " + type);
      return null;
    }

    const payload = {
      path,
      attachType: type,
      mime,
      videoType: attach.videoType,
      fileName: attach.name || undefined,
    };

    if (type === "PHOTO") {
      payload.uploadUrl = response.url;
    } else if (type === "VIDEO" || type === "AUDIO") {
      const { token, url, videoId } = response.info[0];
      payload.token = token;
      payload.uploadUrl = url;
      payload.videoId = videoId;
    } else if (type === "FILE") {
      const { token, url, fileId } = response.info[0];
      payload.token = token;
      payload.uploadUrl = url;
      payload.fileId = fileId;
    }

    const processingPromise =
      (type === "VIDEO" && attach.videoType !== 1) ? this.waitForProcessing(payload.videoId) :
      type === "FILE" ? this.waitForProcessing(payload.fileId) :
      null;

    const data = await invoke("upload", payload);

    if (processingPromise) await processingPromise;

    if (data.error) {
      alert("Не удалось загрузить " + type + "\n" + data.error);
      return null;
    }

    const normalizedWave = (() => {
      const res = new Array(80).fill(0);
      if (Array.isArray(attach.wave) && attach.wave.length > 0) {
        if (attach.wave.length === 80) {
          for (let i = 0; i < 80; i++) {
            res[i] = Math.min(120, Math.max(0, Math.round(Number(attach.wave[i]) || 0)));
          }
        } else {
          const step = attach.wave.length / 80;
          for (let i = 0; i < 80; i++) {
            const idx = Math.min(Math.floor(i * step), attach.wave.length - 1);
            res[i] = Math.min(120, Math.max(0, Math.round(Number(attach.wave[idx]) || 0)));
          }
        }
      }
      return res;
    })();

    if (type === "AUDIO") {
      return {
        _type: "AUDIO",
        token: payload.token,
        videoId: payload.videoId,
        duration: Math.round(attach.duration || 0),
        wave: normalizedWave,
        localPath: attach.path,
      };
    }

    if (type === "VIDEO" && attach.videoType === 1) {
      return {
        _type: "VIDEO",
        videoType: 1,
        token: payload.token,
        videoId: payload.videoId,
        duration: Math.round(attach.duration || 0),
        wave: normalizedWave,
        localPath: attach.path,
      };
    }

    if (type === "VIDEO") {
      return {
        _type: "VIDEO",
        videoType: 0,
        token: payload.token,
        videoId: payload.videoId,
        localPath: attach.path,
        ...data,
      };
    }

    return { _type: type, ...data };
  }

  async requestTranscription(chatId, messageId, mediaId) {
    await this.waitSync();
    return await invoke("request_transcription", {
      chatId: Number(chatId),
      messageId: String(messageId),
      mediaId: String(mediaId || messageId),
    });
  }

  async updateProfile(firstName, lastName, description) {
    await this.waitSync();
    const result = await invoke("update_profile", {
      firstName,
      lastName,
      description,
    });

    const details = get(currentUserDetails);
    if (!details) return null;

    if (details.names?.[0]) {
      details.names[0].firstName = firstName;
      details.names[0].lastName = lastName;
    }
    if (description !== undefined) {
      details.description = description;
    }

    currentUserDetails.set({ ...details });
    const account = await getCurrentAccount().catch(() => null);
    if (account?.id) {
      await setAccountContact(account.id, details);
    }

    return result;
  }

  extractPhotoIdFromUrl(url) {
    if (typeof url !== "string" || !url) return null;
    try {
      const parsed = new URL(url);
      for (const key of ["photoId", "id", "i"]) {
        const val = parsed.searchParams.get(key);
        if (val && /^\d{5,20}$/.test(val)) {
          return Number(val);
        }
      }
      const segments = parsed.pathname.split("/").filter(Boolean);
      for (let i = segments.length - 1; i >= 0; i--) {
        const clean = segments[i].replace(/\.(jpg|jpeg|png|webp)$/i, "");
        if (/^\d{6,20}$/.test(clean)) {
          return Number(clean);
        }
      }
    } catch {}
    const match = url.match(/(?:photoId=|id=|\/)(\d{6,20})(?:[/?&.]|$)/);
    return match ? Number(match[1]) : null;
  }

  async fetchUserPhotos(userId, from = 0, count = 50) {
    await this.waitSync();
    const res = await invoke("get_contact_photos", {
      contactId: Number(userId),
      from: Number(from),
      count: Number(count),
    });
    const rawList = res?.photos || res?.urls || [];
    const rawIds = Array.isArray(res?.photoIds || res?.ids) ? (res.photoIds || res.ids) : [];
    const urls = [];
    const items = [];
    for (let idx = 0; idx < rawList.length; idx++) {
      const item = rawList[idx];
      if (typeof item === "string") {
        const clean = item.trim();
        if (clean && !urls.includes(clean)) {
          urls.push(clean);
          const pid = rawIds[idx] != null ? Number(rawIds[idx]) : this.extractPhotoIdFromUrl(clean);
          items.push({ url: clean, photoId: pid || null });
        }
      } else if (item && typeof item === "object") {
        const candidate = item.baseRawUrl || item.rawUrl || item.baseUrl || item.url;
        if (typeof candidate === "string") {
          const clean = candidate.trim();
          if (clean && !urls.includes(clean)) {
            urls.push(clean);
            const pid = item.photoId ?? item.id ?? rawIds[idx] ?? this.extractPhotoIdFromUrl(clean);
            items.push({ url: clean, photoId: pid != null ? Number(pid) : null });
          }
        }
      }
    }
    const total = res?.total != null ? Number(res.total) : urls.length;
    return { urls, items, total };
  }

  async pickAndUploadPhoto(isProfile = false) {
    await this.waitSync();
    const picked = await invoke("pick", { type: "PHOTO" }).catch(() => null);
    if (!picked || picked === "CANCEL") return null;

    const path = safeDecodeLocalUri(picked.uri);
    const mime = picked.mime_type || "image/jpeg";

    const uploadReq = await invoke("get_photo_upload", {
      count: 1,
      profile: Boolean(isProfile),
    });

    const uploadUrl = uploadReq?.url || uploadReq?.info?.[0]?.url;
    if (!uploadUrl) {
      throw new Error("Не удалось получить ссылку для загрузки фото");
    }

    const uploaded = await invoke("upload", {
      uploadUrl,
      path,
      attachType: "PHOTO",
      mime,
    });

    if (uploaded?.error) {
      throw new Error(String(uploaded.error));
    }

    let photoToken = uploaded?.photoToken || uploaded?.token || null;
    if (!photoToken && uploaded?.photos && typeof uploaded.photos === "object") {
      for (const entry of Object.values(uploaded.photos)) {
        if (entry && typeof entry === "object" && entry.token) {
          photoToken = String(entry.token);
          break;
        }
      }
    }

    if (!photoToken) {
      throw new Error("Сервер не вернул токен загруженного фото");
    }

    return { photoToken, localPath: path };
  }

  async uploadProfilePhoto() {
    const picked = await this.pickAndUploadPhoto(true);
    if (!picked) return null;

    const res = await invoke("set_profile_photo", {
      photoToken: picked.photoToken,
    });

    const contact = res?.profile?.contact || res?.contact;
    if (contact) {
      currentUserDetails.set(contact);
      await updateContact(contact);
      const account = await getCurrentAccount().catch(() => null);
      if (account?.id) {
        await setAccountContact(account.id, contact);
      }
      safeAvatarMapStore.update((map) => {
        const next = new Map(map);
        next.delete(Number(contact.id));
        return next;
      });
      clearSafeAvatarImageCache();
      invalidateStegoScan(contact.id);
      currentRealChats.update((ids) => [...(ids || [])]);
    }

    return contact || res;
  }

  async deleteProfilePhoto(photoId = null, photoUrl = null) {
    await this.waitSync();
    const details = get(currentUserDetails);
    let targetPhotoId = photoId != null ? Number(photoId) : 0;
    if (!targetPhotoId && photoUrl) {
      targetPhotoId = Number(this.extractPhotoIdFromUrl(photoUrl) || 0);
    }
    if (!targetPhotoId) {
      targetPhotoId = Number(details?.photoId || this.extractPhotoIdFromUrl(details?.baseRawUrl || details?.baseUrl) || 0);
    }
    if (!targetPhotoId) {
      throw new Error("Не удалось определить ID фотографии для удаления");
    }

    const res = await invoke("remove_contact_photo", {
      photoId: targetPhotoId,
    });

    const targetUserId = Number(details?.id || get(currentUser) || 0);
    if (targetUserId) {
      safeAvatarMapStore.update((map) => {
        const next = new Map(map);
        next.delete(targetUserId);
        return next;
      });
      clearSafeAvatarImageCache();
      invalidateStegoScan(targetUserId);
    }

    const contact = res?.profile?.contact || res?.contact;
    if (contact) {
      currentUserDetails.set(contact);
      await updateContact(contact);
      const account = await getCurrentAccount().catch(() => null);
      if (account?.id) {
        await setAccountContact(account.id, contact);
      }
      currentRealChats.update((ids) => [...(ids || [])]);
    } else if (details && Number(details.photoId) === targetPhotoId) {
      const updated = { ...details };
      delete updated.baseUrl;
      delete updated.baseRawUrl;
      delete updated.photoId;
      currentUserDetails.set(updated);
      await updateContact(updated);
      const account = await getCurrentAccount().catch(() => null);
      if (account?.id) {
        await setAccountContact(account.id, updated);
      }
      currentRealChats.update((ids) => [...(ids || [])]);
    }

    return contact || res;
  }

  async uploadChatPhoto(chatId) {
    const picked = await this.pickAndUploadPhoto(false);
    if (!picked) return null;

    const res = await invoke("set_chat_photo", {
      chatId: Number(chatId),
      photoToken: picked.photoToken,
    });

    const updatedChat = res?.chat;
    if (updatedChat) {
      safeAvatarMapStore.update((map) => {
        const next = new Map(map);
        next.delete(Number(chatId));
        return next;
      });
      const chat = getChat(chatId);
      let merged = null;
      chat.chatInfo.update((c) => {
        merged = { ...(c || chat.getInfo() || {}), ...updatedChat };
        return merged;
      });
      if (merged) {
        await saveChats([merged]).catch(() => {});
      }
      clearSafeAvatarImageCache();
      invalidateStegoScan(chatId);
      currentRealChats.update((ids) => [...(ids || [])]);
    }

    return updatedChat || res;
  }

  async #registerNewChat(result, title, type) {
    const data = result?.payload || result;
    const chat = data?.chat || result?.chat;
    const chatId = chat?.id || data?.chatId || result?.chatId || data?.message?.chatId;
    if (!chat && !chatId) return null;
    const finalChat = chat || { id: chatId, title, type };
    if (chatId) {
      getChat(chatId).chatInfo.update((prev) => ({ ...(prev || {}), ...finalChat }));
      await saveChats([finalChat]).catch(() => {});
      currentRealChats.update((x) => [...(x || []).filter((id) => id !== chatId), chatId]);
    }
    return finalChat;
  }

  async createGroup(title, participantIds = [], notify = true) {
    await this.waitSync();
    const result = await invoke("create_group", {
      title,
      participantIds: participantIds.map((id) => Number(id)),
      notify,
    });
    return this.#registerNewChat(result, title, "CHAT");
  }

  async createChannel(title, participantIds = [], description = null, notify = true) {
    await this.waitSync();
    let result;
    const payload = {
      title,
      participantIds: participantIds.map((id) => Number(id)),
      notify,
    };
    try {
      result = await invoke("create_channel", payload);
    } catch {
      result = await invoke("create_group", payload);
    }
    const finalChat = await this.#registerNewChat(result, title, "CHANNEL");
    if (description && finalChat?.id) {
      await invoke("change_group_profile", {
        chatId: Number(finalChat.id),
        title: null,
        description,
      }).catch(() => {});
    }
    return finalChat;
  }

  async joinChannel(link) {
    await this.waitSync();
    const response = await invoke("join_channel", { link });
    const { chat } = response;

    currentRealChats.update(chats => [ ...chats, chat.id ]);
    getChat(chat.id).chatInfo.update((prev) => ({ ...(prev || {}), ...chat }));

    await saveChats([ chat ]);

    return chat;
  }

  async leaveChannel(chat) {
    await this.waitSync();
    const channelId = chat.id;

    await invoke("leave_channel", { channelId });

    try {
      const account = await getCurrentAccount();
      if (account?.id) {
        await invoke("delete_chat_cache", {
          account: Number(account.id),
          chatId: Number(channelId),
          mediaType: null,
        });
      }
    } catch {}

    const myId = get(currentUser);
    const chatEntry = getChat(channelId);
    let updatedChat = null;
    chatEntry.chatInfo.update(prev => {
      const base = prev || chat;
      const parts = { ...(base.participants || {}) };
      if (myId) parts[myId] = 0;
      updatedChat = { ...base, status: "LEFT", participants: parts };
      return updatedChat;
    });
    if (updatedChat) {
      await saveChats([ updatedChat ]).catch(() => {});
    }

    currentRealChats.update(chats => {
      const idx = chats.indexOf(chat.id);
      if (idx !== -1) chats.splice(idx, 1);
      return chats;
    });

    if (chat.participants && myId) chat.participants[myId] = 0;
  }

  async leaveChat(chat) {
    await this.waitSync();
    const chatId = chat.id;

    await invoke("leave_group", { chatId });

    try {
      const account = await getCurrentAccount();
      if (account?.id) {
        await invoke("delete_chat_cache", {
          account: Number(account.id),
          chatId: Number(chatId),
          mediaType: null,
        });
      }
    } catch {}

    const myId = get(currentUser);
    const chatEntry = getChat(chatId);
    let updatedChat = null;
    chatEntry.chatInfo.update(prev => {
      const base = prev || chat;
      const parts = { ...(base.participants || {}) };
      if (myId) parts[myId] = 0;
      updatedChat = { ...base, status: "LEFT", participants: parts };
      return updatedChat;
    });
    if (updatedChat) {
      await saveChats([ updatedChat ]).catch(() => {});
    }

    currentRealChats.update(chats => {
      const idx = chats.indexOf(chat.id);
      if (idx !== -1) chats.splice(idx, 1);
      return chats;
    });
  }

  async deleteChatForAll(chat) {
    await this.waitSync();
    const chatId = chat.id;

    await invoke("delete_chat", {
      chatId: Number(chatId),
      lastEventTime: chat.lastEventTime || Date.now(),
      forAll: true,
    });

    try {
      const account = await getCurrentAccount();
      if (account?.id) {
        await invoke("delete_chat_cache", {
          account: Number(account.id),
          chatId: Number(chatId),
          mediaType: null,
        });
      }
    } catch {}

    const chatEntry = getChat(chatId);
    let updatedChat = null;
    chatEntry.chatInfo.update(prev => {
      const base = prev || chat;
      updatedChat = { ...base, status: "DELETED" };
      return updatedChat;
    });
    if (updatedChat) {
      await saveChats([ updatedChat ]).catch(() => {});
    }

    currentRealChats.update(chats => {
      const idx = chats.indexOf(chat.id);
      if (idx !== -1) chats.splice(idx, 1);
      return chats;
    });
  }

  async updateChatProfile(chat) {
    await this.waitSync();
    const response = await invoke("change_group_profile", {
      chatId: chat.id,
      title: chat.title,
      description: chat.description
    });

    getChat(chat.id).chatInfo.set(chat);
    await saveChats([ chat ]);

    return response.chat;
  }

  async readMessage(chatId, messageId, remainingCount, markTime) {
    await this.waitSync();
    const response = await invoke("read_message", {
      chatId: Number(chatId),
      messageId: String(messageId),
      mark: markTime != null ? Number(markTime) : null,
    });

    if (!response || response.error || (response.type && response.type !== "ApiResponse")) {
      throw response instanceof Error
        ? response
        : new Error(response?.message || response?.text || response?.error || "Failed to mark message as read");
    }

    let updatedChat = null;
    getChat(chatId).chatInfo.update(chat => {
      if (!chat) return chat;
      const unread = response?.unread != null
        ? Number(response.unread)
        : (remainingCount != null ? Number(remainingCount) : chat.newMessages);
      const mark = response?.mark != null ? Number(response.mark) : (markTime != null ? Number(markTime) : Date.now());
      const myId = Number(get(currentUser));
      const participants = { ...(chat.participants || {}), [myId]: mark };
      updatedChat = {
        ...chat,
        newMessages: unread,
        participants,
        hasReaction: false,
        unreadReactions: 0,
        lastReaction: null,
      };
      return updatedChat;
    });

    if (updatedChat) {
      await saveChats([ updatedChat ]).catch(() => {});
      currentRealChats.update((ids) => [...(ids || [])]);
    }

    return response;
  }

  async markAsRead(chatId, messageId = null, markTime = null) {
    const rawId = Number(typeof chatId === "object" && chatId !== null ? chatId.id : chatId);
    const chatEntry = getChat(rawId);
    const info = chatEntry?.getInfo ? chatEntry.getInfo() : null;
    const msgId = messageId || info?.lastMessage?.id || 0;
    const time = markTime != null ? Number(markTime) : (info?.lastEventTime || Date.now());
    return await this.readMessage(rawId, msgId, 0, time);
  }

  async refreshInviteLink(chatId) {
    await this.waitSync();
    const response = await invoke("refresh_invite_link", { chatId });

    if (!response.chat) throw new Error("Неизвестный ответ сервера");

    getChat(chatId).chatInfo.update(chat => {
      if (!chat) return chat;
      return { ...chat, link: response.chat.link };
    });

    return response;
  }

  async getCalls() {
    await this.waitSync();
    return await invoke("get_calls", { forward: false, count: 100 });
  }

  async beginCall(calleeId, isVideo, conversationId, internalParams) {
    await this.waitSync();
    return await invoke('begin_call', {
      calleeId: Number(calleeId),
      isVideo: Boolean(isVideo),
      conversationId: String(conversationId),
      internalParams: String(internalParams),
    });
  }

  async openConference(conversationId) {
    await this.waitSync();
    return await invoke('open_conference', { conversationId: String(conversationId) });
  }

  async enterCallByLink(joinLink, isVideo, internalParams) {
    await this.waitSync();
    return await invoke('enter_call_by_link', {
      joinLink: String(joinLink),
      isVideo: Boolean(isVideo),
      internalParams: String(internalParams),
    });
  }

  async makeCallInviteLink(conversationId) {
    await this.waitSync();
    return await invoke('make_call_invite_link', { conversationId: String(conversationId) });
  }

  async eraseCallRecords(historyIds) {
    await this.waitSync();
    return await invoke('erase_call_records', { historyIds: historyIds.map(Number) });
  }

  async call(actionId, payload) {
    await this.waitSync();
    return await invoke("call", { actionId, payload });
  }

  async _command(cmd, options) {
    return await invoke(cmd, options);
  }

  async openWebApp(botId, startParam = null, chatId = null) {
    await this.waitSync();
    return await invoke("open_web_app", {
      botId: Number(botId),
      startParam: startParam || null,
      chatId: chatId != null ? Number(chatId) : null,
    });
  }

  async sharePhoneWithBot(botId) {
    await this.waitSync();
    return await invoke("share_phone_with_bot", {
      botId: Number(botId),
    });
  }

  async submitExternalCallback(url) {
    await this.waitSync();
    return await invoke("submit_external_callback", { url });
  }

  async launchWebApp(botId, { startParam = null, chatId = null } = {}) {
    const resp = await this.openWebApp(botId, startParam, chatId);
    if (!resp || !resp.url) {
      throw new Error("Не удалось получить адрес мини-приложения");
    }
    return {
      url: resp.url,
      queryId: resp.query_id || resp.queryId || null,
      botId: Number(botId),
    };
  }

  async launchSferum() {
    const stored = await invoke("common_store_load", { store: "known_app_ids" }).catch(() => null);
    const botId = stored?.sferumId ? Number(stored.sferumId) : 2340831;
    return await this.launchWebApp(botId);
  }

  async launchDigitalId() {
    const stored = await invoke("common_store_load", { store: "known_app_ids" }).catch(() => null);
    const botId = stored?.digitalId ? Number(stored.digitalId) : 8250447;
    return await this.launchWebApp(botId);
  }

  async processExternalCallback(url) {
    let normalized = String(url).trim();
    if (normalized.startsWith("max://")) {
      const withoutScheme = normalized.slice(6);
      normalized = withoutScheme.startsWith("max.ru")
        ? `https://${withoutScheme}`
        : `https://max.ru/${withoutScheme.replace(/^\/+/, "")}`;
    }
    const uri = new URL(normalized);
    if (uri.searchParams.get("externalCallback") !== "1" && !normalized.includes("externalCallback=1")) {
      throw new Error("Некорректный callback адрес");
    }
    const raw = await this.submitExternalCallback(normalized);
    let botId = null;
    let startParam = null;

    const parsePayload = (obj) => {
      if (!obj || typeof obj !== "object") return;
      if (obj.botId != null || obj.bot_id != null) {
        botId = Number(obj.botId ?? obj.bot_id);
        startParam = (obj.startParam ?? obj.start_param)?.toString() || null;
        return;
      }
      for (const k of ["data", "result", "response", "payload"]) {
        if (obj[k]) parsePayload(obj[k]);
      }
    };

    parsePayload(raw);

    if (!botId) {
      const stored = await invoke("common_store_load", { store: "known_app_ids" }).catch(() => null);
      botId = stored?.digitalId ? Number(stored.digitalId) : 8250447;
    }
    const launch = await this.launchWebApp(botId, { startParam });
    return {
      ...launch,
      startParam,
    };
  }

  async fetchGroupMembers(chatId, markerOrCount = null, countOrMarker = 50) {
    await this.waitSync();
    let count = 50;
    let marker = null;
    if (typeof markerOrCount === "number" && markerOrCount <= 100 && markerOrCount > 0) {
      count = markerOrCount;
      marker = countOrMarker != null ? Number(countOrMarker) : null;
    } else {
      marker = markerOrCount != null ? Number(markerOrCount) : null;
      if (typeof countOrMarker === "number" && countOrMarker <= 100 && countOrMarker > 0) {
        count = countOrMarker;
      }
    }
    const res = await invoke("fetch_group_members", {
      chatId: Number(chatId),
      count: Math.min(Math.max(Number(count) || 50, 1), 50),
      marker: marker != null ? Number(marker) : null
    });
    const members = res?.members || [];
    const nextMarker = res?.marker ?? null;
    this._syncMemberContactsAndPresence(members);
    return { members, marker: nextMarker };
  }

  _syncMemberContactsAndPresence(members) {
    const presenceUpdates = {};
    for (const m of members) {
      if (m.contact) {
        updateContact(m.contact);
      }
      if (m.presence && m.contact?.id) {
        presenceUpdates[m.contact.id] = m.presence;
      }
    }
    if (Object.keys(presenceUpdates).length > 0) {
      applyPresenceMap(presenceUpdates, 0);
    }
  }

  async searchGroupMembers(chatId, query) {
    await this.waitSync();
    const res = await invoke("search_group_members", {
      chatId: Number(chatId),
      query: String(query || "")
    });
    const members = res?.members || [];
    this._syncMemberContactsAndPresence(members);
    return members;
  }

  async addGroupMembers(chatId, userIds, showHistory = true) {
    await this.waitSync();
    const ids = (userIds || []).map(Number);
    const res = await invoke("add_group_members", {
      chatId: Number(chatId),
      userIds: ids,
      showHistory: Boolean(showHistory)
    });
    if (res?.chat) {
      getChat(chatId).chatInfo.update(c => ({ ...(c || {}), ...res.chat }));
    }
    return res;
  }

  async kickGroupMember(chatId, userIds, cleanPeriod = 0) {
    await this.waitSync();
    const ids = (Array.isArray(userIds) ? userIds : [userIds]).map(Number);
    const res = await invoke("kick_group_member", {
      chatId: Number(chatId),
      userIds: ids,
      cleanMsgPeriod: Number(cleanPeriod)
    });
    if (res?.chat) {
      getChat(chatId).chatInfo.update(c => ({ ...(c || {}), ...res.chat }));
    }
    return res;
  }

  async grantGroupAdmin(chatId, userId, permissions = [], alias = null) {
    await this.waitSync();
    const res = await invoke("grant_group_admin", {
      chatId: Number(chatId),
      userId: Number(userId),
      permissions: permissions || [],
      alias: alias ? String(alias) : null
    });
    if (res?.chat) {
      getChat(chatId).chatInfo.update(c => ({ ...(c || {}), ...res.chat }));
    }
    return res;
  }

  async revokeGroupAdmin(chatId, userId) {
    await this.waitSync();
    const res = await invoke("revoke_group_admin", {
      chatId: Number(chatId),
      userId: Number(userId)
    });
    if (res?.chat) {
      getChat(chatId).chatInfo.update(c => ({ ...(c || {}), ...res.chat }));
    }
    return res;
  }

  async setGroupOptions(chatId, options = {}) {
    await this.waitSync();
    const allCanPin = options.allCanPinMessage ?? options.ALL_CAN_PIN_MESSAGE ?? null;
    const onlyOwnerIcon = options.onlyOwnerCanChangeIconTitle ?? options.ONLY_OWNER_CAN_CHANGE_ICON_TITLE ?? null;
    const onlyAdminAdd = options.onlyAdminCanAddMember ?? options.ONLY_ADMIN_CAN_ADD_MEMBER ?? null;
    const onlyAdminCall = options.onlyAdminCanCall ?? options.ONLY_ADMIN_CAN_CALL ?? null;
    const membersLink = options.membersCanSeePrivateLink ?? options.MEMBERS_CAN_SEE_PRIVATE_LINK ?? null;

    const res = await invoke("set_group_options", {
      chatId: Number(chatId),
      allCanPinMessage: allCanPin,
      onlyOwnerCanChangeIconTitle: onlyOwnerIcon,
      onlyAdminCanAddMember: onlyAdminAdd,
      onlyAdminCanCall: onlyAdminCall,
      membersCanSeePrivateLink: membersLink
    });

    let targetChat = null;
    getChat(chatId).chatInfo.update((existing) => {
      if (!existing) return existing;
      const nextOpts = { ...(existing.options || {}), ...(res?.chat?.options || {}) };
      if (allCanPin !== null) {
        nextOpts.ALL_CAN_PIN_MESSAGE = allCanPin;
        nextOpts.allCanPinMessage = allCanPin;
      }
      if (onlyOwnerIcon !== null) {
        nextOpts.ONLY_OWNER_CAN_CHANGE_ICON_TITLE = onlyOwnerIcon;
        nextOpts.onlyOwnerCanChangeIconTitle = onlyOwnerIcon;
      }
      if (onlyAdminAdd !== null) {
        nextOpts.ONLY_ADMIN_CAN_ADD_MEMBER = onlyAdminAdd;
        nextOpts.onlyAdminCanAddMember = onlyAdminAdd;
      }
      if (onlyAdminCall !== null) {
        nextOpts.ONLY_ADMIN_CAN_CALL = onlyAdminCall;
        nextOpts.onlyAdminCanCall = onlyAdminCall;
      }
      if (membersLink !== null) {
        nextOpts.MEMBERS_CAN_SEE_PRIVATE_LINK = membersLink;
        nextOpts.membersCanSeePrivateLink = membersLink;
      }
      const updated = {
        ...existing,
        ...(res?.chat || {}),
        options: nextOpts,
      };
      targetChat = updated;
      return updated;
    });

    if (targetChat) {
      await saveChats([targetChat]).catch(() => {});
    }

    return res;
  }

  async fetchJoinRequests(chatId) {
    await this.waitSync();
    const res = await invoke("fetch_join_requests", { chatId: Number(chatId) });
    return res?.members || res?.joinRequests || res || [];
  }

  async confirmJoinRequests(chatId, userIds, showHistory = true) {
    await this.waitSync();
    const ids = (Array.isArray(userIds) ? userIds : [userIds]).map(Number);
    return await invoke("confirm_join_requests", {
      chatId: Number(chatId),
      userIds: ids,
      showHistory: Boolean(showHistory)
    });
  }

  async declineJoinRequests(chatId, userIds) {
    await this.waitSync();
    const ids = (Array.isArray(userIds) ? userIds : [userIds]).map(Number);
    return await invoke("decline_join_requests", {
      chatId: Number(chatId),
      userIds: ids
    });
  }

  async purgeChatHistory(chatId, forAll = false) {
    await this.waitSync();
    const res = await invoke("purge_chat_history", {
      chatId: Number(chatId),
      lastEventTime: Date.now(),
      forAll: Boolean(forAll)
    });
    const c = getChat(chatId);
    if (c) {
      if (c.clearLocalMessages) {
        await c.clearLocalMessages().catch(() => {});
      }
      c.receivedMessage?.set({ chatId: Number(chatId), type: "CLEAR_HISTORY" });
    }
    getChat(chatId).chatInfo.update((ch) => {
      if (!ch) return ch;
      return {
        ...ch,
        lastMessage: null,
        newMessages: 0,
      };
    });
    return res;
  }

  async fetchChatMedia(chatId, messageId = null, attachTypes = ["PHOTO", "VIDEO"], forward = 0, backward = 50) {
    await this.waitSync();
    const res = await invoke("get_chat_media", {
      chatId: Number(chatId),
      messageId: messageId ? String(messageId) : null,
      attachTypes,
      forward: Number(forward),
      backward: Number(backward)
    });
    return res;
  }

  async setChannelAccess(chatId, access, link = null) {
    await this.waitSync();
    const res = await invoke("set_channel_access", {
      chatId: Number(chatId),
      access: String(access),
      link: link ? String(link) : null,
    });
    if (res?.chat) {
      getChat(chatId).chatInfo.update((c) => ({ ...(c || {}), ...res.chat }));
    }
    return res;
  }

  async revokeChannelInviteLink(chatId) {
    await this.waitSync();
    const res = await invoke("revoke_channel_invite_link", {
      chatId: Number(chatId),
    });
    if (res?.chat) {
      getChat(chatId).chatInfo.update((c) => ({ ...(c || {}), ...res.chat }));
    }
    return res;
  }

  async setChannelComments(chatId, enabled) {
    return this.setChannelOptions(chatId, { comments: Boolean(enabled) });
  }

  async setChannelOptions(chatId, options = {}) {
    await this.waitSync();
    const existingChat = getChat(chatId).getInfo();
    const curOpts = existingChat?.options || {};
    const comments = options.comments !== undefined ? options.comments : (options.COMMENTS !== undefined ? options.COMMENTS : Boolean(curOpts.COMMENTS ?? curOpts.comments));
    const signatures = options.signatures !== undefined ? options.signatures : (options.SIGNATURES !== undefined ? options.SIGNATURES : Boolean(curOpts.SIGNATURES ?? curOpts.signatures));
    const joinRequest = options.joinRequest !== undefined ? options.joinRequest : (options.JOIN_REQUEST !== undefined ? options.JOIN_REQUEST : Boolean(curOpts.JOIN_REQUEST ?? curOpts.joinRequest));

    const res = await invoke("set_channel_options", {
      chatId: Number(chatId),
      comments: Boolean(comments),
      signatures: Boolean(signatures),
      joinRequest: Boolean(joinRequest),
    });
    const nextOpts = {
      ...(curOpts || {}),
      COMMENTS: Boolean(comments),
      comments: Boolean(comments),
      SIGNATURES: Boolean(signatures),
      signatures: Boolean(signatures),
      JOIN_REQUEST: Boolean(joinRequest),
      joinRequest: Boolean(joinRequest),
      ...(res?.chat?.options || {}),
    };
    getChat(chatId).chatInfo.update((c) => ({
      ...(c || {}),
      ...(res?.chat || {}),
      options: nextOpts,
    }));
    return res;
  }

  async transferChannelOwnership(chatId, newOwnerId) {
    await this.waitSync();
    const res = await invoke("transfer_channel_ownership", {
      chatId: Number(chatId),
      newOwnerId: Number(newOwnerId),
    });
    if (res?.chat) {
      getChat(chatId).chatInfo.update((c) => ({ ...(c || {}), ...res.chat, owner: Number(newOwnerId) }));
    }
    return res;
  }

  async grantChannelAdmin(chatId, userId, permissions, alias = null) {
    await this.waitSync();
    const res = await invoke("grant_channel_admin", {
      chatId: Number(chatId),
      userId: Number(userId),
      permissions: Number(permissions),
      alias: alias ? String(alias) : null,
    });
    if (res?.chat) {
      getChat(chatId).chatInfo.update((c) => ({ ...(c || {}), ...res.chat }));
    }
    return res;
  }

  async revokeChannelAdmin(chatId, userId) {
    await this.waitSync();
    const res = await invoke("revoke_channel_admin", {
      chatId: Number(chatId),
      userId: Number(userId),
    });
    if (res?.chat) {
      getChat(chatId).chatInfo.update((c) => ({ ...(c || {}), ...res.chat }));
    }
    return res;
  }
}

Object.assign(MobileApi.prototype, storiesApiMixin);


