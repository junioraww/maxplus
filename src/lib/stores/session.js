import { writable, get as getStoreValue, readable } from "svelte/store";
import API from "$lib/stores/api";
import { saveChats, getChat } from "$lib/stores/messages";
import { showAlert } from "$lib/utils/alert";
import { openScreen, openDrawer, openSheet, openDialog, openViewer, dismissLayer } from "$lib/services/layerManager";
import { isSplitMode } from "$lib/stores/adaptiveLayout";

const data = writable({
  activeChat: null,
  openedChats: [],
  loaded: false,
  drift: 0,
});

export const pendingChatJump = writable(null);

export function clearPendingChatJump(chatId) {
  pendingChatJump.update((cur) => {
    if (!cur) return null;
    if (chatId != null && String(cur.chatId) !== String(chatId)) return cur;
    return null;
  });
}

export default data;

export function set(key, value) {
  data.update((current) => ({ ...current, [key]: value }));
}

export function get(key) {
  const current = getStoreValue(data);
  return current[key];
}

export const now = readable(Date.now(), (setVal) => {
  const interval = setInterval(() => {
    setVal(Date.now());
  }, 1000);

  return () => clearInterval(interval);
});

export async function openChat(rawChatId, jumpTarget = null) {
  if (rawChatId == null) return;
  const chatId = typeof rawChatId === "object" && rawChatId !== null ? rawChatId.id : rawChatId;
  if (chatId == null) return;

  if (jumpTarget && (jumpTarget.messageId != null || jumpTarget.time != null)) {
    pendingChatJump.set({
      chatId: String(chatId),
      messageId: jumpTarget.messageId != null ? String(jumpTarget.messageId) : null,
      time: jumpTarget.time != null ? Number(jumpTarget.time) : null,
      highlightQuery: jumpTarget.highlightQuery || "",
      ts: Date.now(),
    });
  }

  const currentData = getStoreValue(data) || {};
  const openedChats = Array.isArray(currentData.openedChats) ? currentData.openedChats : [];

  const chatEntry = getChat(chatId);
  let updatedChat = null;
  chatEntry.chatInfo.update((current) => {
    if (!current) return current;
    if (current.hasReaction || current.unreadReactions || current.lastReaction) {
      updatedChat = {
        ...current,
        hasReaction: false,
        unreadReactions: 0,
        lastReaction: null,
      };
      return updatedChat;
    }
    return current;
  });
  if (updatedChat) {
    saveChats([updatedChat]).catch(() => {});
  }

  const existingIndex = openedChats.findIndex(id => String(id) === String(chatId));
  const isTopActive = existingIndex !== -1 && existingIndex === openedChats.length - 1;

  if (!isTopActive) {
    let chat = chatEntry.getInfo();

    if (!chat) {
      const response = await getStoreValue(API).getChat(chatId);

      if (!response || !response.chats || !response.chats.length) {
        return showAlert("Не удалось получить информацию о чате.\nВозможно, чат закрыт.");
      }

      const info = response.chats[0];
      chatEntry.chatInfo.set(info);
      await saveChats([ info ]);
    }

    const splitActive = getStoreValue(isSplitMode);
    data.update(s => {
      const cur = Array.isArray(s.openedChats) ? s.openedChats : [];
      const nextOpened = splitActive
        ? [ chatId ]
        : [ ...cur.filter(id => String(id) !== String(chatId)), chatId ];
      return {
        ...s,
        activeChat: chatId,
        openedChats: nextOpened,
      };
    });
  } else if (typeof window !== "undefined") {
    data.update(s => ({ ...s, activeChat: chatId }));
    window.dispatchEvent(new CustomEvent("maxplus:refresh-chat", {
      detail: { chatId: String(chatId), reconnected: false }
    }));
  }
}

export function closeChat(chatId) {
  return data.update(session => {
    const cur = Array.isArray(session.openedChats) ? session.openedChats : [];
    const nextOpened = cur.filter(id => String(id) !== String(chatId));
    return {
      ...session,
      openedChats: nextOpened,
      activeChat: nextOpened.length > 0 ? nextOpened[nextOpened.length - 1] : null,
    };
  });
}

export function closeAllChats() {
  data.update((current) => ({
    ...current,
    openedChats: [],
    activeChat: null,
  }));
}

const SETTINGS_LOADERS = {
  profile: () => import("../../routes/settings/profile/+page.svelte"),
  notifications: () => import("../../routes/settings/notifications/+page.svelte"),
  folders: () => import("../../routes/settings/folders/+page.svelte"),
  privacy: () => import("../../routes/settings/privacy/+page.svelte"),
  lock: () => import("../../routes/settings/lock/+page.svelte"),
  two_factor: () => import("../../routes/settings/two_factor/+page.svelte"),
  appearance: () => import("../../routes/settings/appearance/+page.svelte"),
  language: () => import("../../routes/settings/language/+page.svelte"),
  messages: () => import("../../routes/settings/messages/+page.svelte"),
  media: () => import("../../routes/settings/media/+page.svelte"),
  battery: () => import("../../routes/settings/battery/+page.svelte"),
  dictionary: () => import("../../routes/settings/e2e/dictionary/+page.svelte"),
  logs: () => import("../../routes/settings/logs/+page.svelte"),
  about: () => import("../../routes/settings/about/+page.svelte"),
  sessions: () => import("../../routes/settings/sessions/+page.svelte"),
  contacts: () => import("../../routes/settings/contacts/+page.svelte"),
  plugins: () => import("../../routes/settings/plugins/+page.svelte"),
  advanced: () => import("../../routes/settings/advanced/+page.svelte"),
  proxy: () => import("../../routes/settings/proxy/+page.svelte"),
};

let activeSettingsLayerId = null;

export async function openSettingsPage(pageId) {
  if (!SETTINGS_LOADERS[pageId]) return null;
  const mod = await SETTINGS_LOADERS[pageId]();
  const component = mod.default || mod;
  let layerId = null;
  const res = openScreen(
    component,
    {
      isTab: false,
      from: "/?card=settings",
      onClose: () => {
        if (layerId) dismissLayer(layerId);
      },
      close: () => {
        if (layerId) dismissLayer(layerId);
      }
    },
    {
      onClose: () => {
        activeSettingsLayerId = null;
      }
    }
  );
  layerId = res.id;
  activeSettingsLayerId = res.id;
  return res;
}

export function closeSettingsPage() {
  if (activeSettingsLayerId) {
    const id = activeSettingsLayerId;
    activeSettingsLayerId = null;
    dismissLayer(id);
  }
}

let profileLayerStack = [];

export async function openProfile(config = {}) {
  const mod = await import("$components/ProfileModal.svelte");
  // Only dismiss existing profile if explicitly requested or if opening a new root chat profile
  if (config.replace && profileLayerStack.length > 0) {
    for (const id of profileLayerStack) {
      dismissLayer(id);
    }
    profileLayerStack = [];
  }
  const res = openScreen(mod.default || mod, config, {
    canSwipe: true,
    onClose: () => {
      profileLayerStack = profileLayerStack.filter(id => id !== res.id);
    }
  });
  profileLayerStack.push(res.id);
  return res;
}

export const openProfileModal = openProfile;

export function closeProfile() {
  if (profileLayerStack.length > 0) {
    const id = profileLayerStack.pop();
    dismissLayer(id);
  }
}

export const closeProfileModal = closeProfile;

let devSettingsLayerId = null;
export async function openDevSettings() {
  const mod = await import("$components/main/dev/Settings.svelte");
  const res = openScreen(mod.default || mod, {}, {
    transparent: true,
    noAnimation: true,
    closeDelay: 150,
    onClose: () => {
      devSettingsLayerId = null;
    }
  });
  devSettingsLayerId = res.id;
  return res;
}

export function closeDevSettings() {
  if (devSettingsLayerId) {
    const id = devSettingsLayerId;
    devSettingsLayerId = null;
    dismissLayer(id);
  }
}

let devicesLayerId = null;
export async function openDevicesSettings() {
  const mod = await import("$components/main/devices/Settings.svelte");
  const res = openScreen(mod.default || mod, {}, {
    transparent: true,
    noAnimation: true,
    closeDelay: 150,
    onClose: () => {
      devicesLayerId = null;
    }
  });
  devicesLayerId = res.id;
  return res;
}

export function closeDevicesSettings() {
  if (devicesLayerId) {
    const id = devicesLayerId;
    devicesLayerId = null;
    dismissLayer(id);
  }
}

let activeAvatarGalleryLayerId = null;

export async function openAvatarGallery(config = {}) {
  const mod = await import("$components/main/AvatarGalleryModal.svelte");
  if (activeAvatarGalleryLayerId) {
    dismissLayer(activeAvatarGalleryLayerId);
    activeAvatarGalleryLayerId = null;
  }
  const res = openViewer(mod.default || mod, config, {
    onClose: () => {
      activeAvatarGalleryLayerId = null;
    }
  });
  activeAvatarGalleryLayerId = res.id;
  return res;
}

export function closeAvatarGallery() {
  if (activeAvatarGalleryLayerId) {
    const id = activeAvatarGalleryLayerId;
    activeAvatarGalleryLayerId = null;
    dismissLayer(id);
  }
}

let activeMediaViewerLayerId = null;
export const mediaViewerOpen = writable(false);

export async function openMediaViewer(config = {}) {
  const ownerChatId = config.chatId;
  const mod = await import("$components/ChatWindow/MediaViewer.svelte");
  if (ownerChatId != null) {
    const s = getStoreValue(data);
    const isStillOpen = Array.isArray(s?.openedChats)
      ? s.openedChats.some((id) => String(id) === String(ownerChatId))
      : String(s?.activeChatId) === String(ownerChatId);
    if (!isStillOpen) return null;
  }
  if (activeMediaViewerLayerId) {
    dismissLayer(activeMediaViewerLayerId);
    activeMediaViewerLayerId = null;
  }
  const userOnClose = config.onClose;
  const props = { ...config };
  delete props.onClose;

  mediaViewerOpen.set(true);
  const res = openViewer(mod.default || mod, props, {
    onClose: (result) => {
      if (activeMediaViewerLayerId === res.id) {
        activeMediaViewerLayerId = null;
        mediaViewerOpen.set(false);
      }
      if (typeof userOnClose === "function") userOnClose(result);
    },
  });
  activeMediaViewerLayerId = res.id;
  return res;
}

export function closeMediaViewer() {
  if (activeMediaViewerLayerId) {
    const id = activeMediaViewerLayerId;
    activeMediaViewerLayerId = null;
    mediaViewerOpen.set(false);
    dismissLayer(id);
  }
}

export async function openStartConversation() {
  const mod = await import("$components/main/StartConversationScreen.svelte");
  return openScreen(mod.default || mod);
}

export async function openContactsImport(props = {}, canOpen = () => true) {
  const mod = await import("$components/contacts/ContactsImportScreen.svelte");
  if (!canOpen()) return;
  return openScreen(mod.default || mod, props);
}

let contactsLayerId = null;
export async function openContactsModal() {
  const mod = await import("$components/main/ContactsModal.svelte");
  const res = openSheet(mod.default || mod, {}, {
    dim: true,
    dimOpacity: 0.65,
    canSwipe: true,
    closeDelay: 200,
    onClose: () => {
      contactsLayerId = null;
    }
  });
  contactsLayerId = res.id;
  return res;
}

export function closeContactsModal() {
  if (contactsLayerId) {
    const id = contactsLayerId;
    contactsLayerId = null;
    dismissLayer(id);
  }
}

let contactModalLayerId = null;
export async function openContactAdd() {
  const mod = await import("$components/main/ContactAddBottomSheet.svelte");
  const res = openSheet(mod.default || mod, {}, {
    onClose: () => {
      contactModalLayerId = null;
    }
  });
  contactModalLayerId = res.id;
  return res;
}

export function closeContactAdd() {
  if (contactModalLayerId) {
    const id = contactModalLayerId;
    contactModalLayerId = null;
    dismissLayer(id);
  }
}

let safeAvatarPickerLayerId = null;
export async function openSafeAvatarPicker(config = {}) {
  const mod = await import("$components/main/SafeAvatarPickerModal.svelte");
  const res = openDialog(mod.default || mod, config, {
    dim: true,
    dimOpacity: 0.65,
    closeDelay: 200,
    onClose: () => {
      safeAvatarPickerLayerId = null;
    }
  });
  safeAvatarPickerLayerId = res.id;
  return res;
}

export function closeSafeAvatarPicker() {
  if (safeAvatarPickerLayerId) {
    const id = safeAvatarPickerLayerId;
    safeAvatarPickerLayerId = null;
    dismissLayer(id);
  }
}

let qrScannerLayerId = null;
export async function openQrScanner(config = {}) {
  const mod = await import("$components/main/QRScannerModal.svelte");
  const res = openSheet(mod.default || mod, config, {
    onClose: () => {
      qrScannerLayerId = null;
    }
  });
  qrScannerLayerId = res.id;
  return res;
}

export function closeQrScanner() {
  if (qrScannerLayerId) {
    const id = qrScannerLayerId;
    qrScannerLayerId = null;
    dismissLayer(id);
  }
}

let profileQrSheetLayerId = null;
export async function openProfileQrSheet() {
  if (profileQrSheetLayerId) return null;
  const mod = await import("$components/settings/ProfileQrSheet.svelte");
  let layerId = null;
  const res = openSheet(
    mod.default || mod,
    {
      onClose: () => {
        if (layerId) dismissLayer(layerId);
      },
      close: () => {
        if (layerId) dismissLayer(layerId);
      }
    },
    {
      onClose: () => {
        profileQrSheetLayerId = null;
      }
    }
  );
  layerId = res.id;
  profileQrSheetLayerId = res.id;
  return res;
}

export function closeProfileQrSheet() {
  if (profileQrSheetLayerId) {
    const id = profileQrSheetLayerId;
    profileQrSheetLayerId = null;
    dismissLayer(id);
  }
}

let vpnWarningSheetLayerId = null;
export async function openVpnWarningSheet(onDismiss = null) {
  if (vpnWarningSheetLayerId) return null;
  const mod = await import("$components/main/VpnWarningSheet.svelte");
  let layerId = null;
  const res = openSheet(
    mod.default || mod,
    {
      onClose: () => {
        if (layerId) dismissLayer(layerId);
      },
      close: () => {
        if (layerId) dismissLayer(layerId);
      }
    },
    {
      onClose: () => {
        vpnWarningSheetLayerId = null;
        if (onDismiss) onDismiss();
      }
    }
  );
  layerId = res.id;
  vpnWarningSheetLayerId = res.id;
  return res;
}

export function closeVpnWarningSheet() {
  if (vpnWarningSheetLayerId) {
    const id = vpnWarningSheetLayerId;
    vpnWarningSheetLayerId = null;
    dismissLayer(id);
  }
}

let inactiveTtlSheetLayerId = null;
export async function openInactiveTtlSheet() {
  if (inactiveTtlSheetLayerId) return null;
  const mod = await import("$components/settings/InactiveTtlSheet.svelte");
  let layerId = null;
  const res = openSheet(
    mod.default || mod,
    {
      onClose: () => {
        if (layerId) dismissLayer(layerId);
      },
      close: () => {
        if (layerId) dismissLayer(layerId);
      }
    },
    {
      onClose: () => {
        inactiveTtlSheetLayerId = null;
      }
    }
  );
  layerId = res.id;
  inactiveTtlSheetLayerId = res.id;
  return res;
}

export async function openFolderEdit(folder = { isNew: true }) {
  const mod = await import("$components/chats/FolderEditModal.svelte");
  return openScreen(mod.default || mod, { folder });
}

export async function openConfirmModal(config) {
  const mod = await import("$components/main/ConfirmModal.svelte");
  return openDialog(mod.default || mod, config);
}

export async function showConfirm(options) {
  const mod = await import("$components/main/ConfirmModal.svelte");
  return openDialog(mod.default || mod, options);
}
