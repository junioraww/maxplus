import { invoke, addPluginListener } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getContactDirect } from '$lib/stores/contacts';
import { getCurrentAccount } from '$lib/stores/accounts';
import { getProxiedMediaUrl } from '$lib/utils/images';

let cachedPlatform = null;
let listenersInitialized = false;

export async function getPlatformName() {
  if (cachedPlatform) return cachedPlatform;
  try {
    const { platform } = await import('@tauri-apps/plugin-os');
    cachedPlatform = platform();
  } catch {
    cachedPlatform = 'unknown';
  }
  return cachedPlatform;
}

export async function isMobileNativeAudioSupported(trackType) {
  if (trackType !== 'voice' && trackType !== 'audio_file') return false;
  const p = await getPlatformName();
  return p === 'android' || p === 'ios';
}

export async function resolveTrackArtworkUrl(track) {
  if (!track) return null;
  if (track.artworkUrl) return track.artworkUrl;

  try {
    const account = await getCurrentAccount();
    const accountId = Number(account?.id || 0);
    const targetId = track.senderId || track.chatId;

    if (targetId && Number(targetId) > 0) {
      const contact = await getContactDirect(targetId).catch(() => null);
      const rawUrl = contact?.baseUrl || contact?.photoUrl || contact?.avatarUrl || null;
      if (rawUrl) {
        try {
          const cached = await invoke('get_cached_file', {
            account: accountId,
            src: rawUrl,
          }).catch(() => null);
          if (cached) return cached.startsWith('file://') ? cached : `file://${cached}`;
        } catch {}
        return getProxiedMediaUrl(rawUrl);
      }
    }
  } catch {}
  return null;
}

export function buildTrackNotificationMeta(track, playlist) {
  const type = track?.type || 'voice';
  const items = playlist?.items || [];
  const idx = playlist?.currentIndex ?? -1;
  const hasPrev = items.length > 1 && idx > 0;
  const hasNext = items.length > 1 && idx >= 0 && idx < items.length - 1;

  if (type === 'audio_file') {
    return {
      title: track.title || track.fileName || 'Аудиозапись',
      subtitle: track.artist || track.senderName || 'Аудиофайл',
      hasPrev,
      hasNext,
    };
  }

  if (type === 'video_note') {
    return {
      title: track.senderName || 'Собеседник',
      subtitle: track.chatTitle ? `Видеосообщение · ${track.chatTitle}` : 'Видеосообщение',
      hasPrev,
      hasNext,
    };
  }

  return {
    title: track.senderName || 'Собеседник',
    subtitle: track.chatTitle ? `Голосовое · ${track.chatTitle}` : 'Голосовое сообщение',
    hasPrev,
    hasNext,
  };
}

export async function nativeLoadAndPlay(payload) {
  try {
    return await invoke('plugin:media-player|load_and_play', { payload });
  } catch (e) {
    return { ok: false, error: e };
  }
}

export async function nativePause() {
  try {
    return await invoke('plugin:media-player|pause');
  } catch {
    return { ok: false };
  }
}

export async function nativeResume() {
  try {
    return await invoke('plugin:media-player|resume');
  } catch {
    return { ok: false };
  }
}

export async function nativeStop() {
  try {
    return await invoke('plugin:media-player|stop');
  } catch {
    return { ok: false };
  }
}

export async function nativeSeek(positionSec) {
  try {
    return await invoke('plugin:media-player|seek', { payload: { positionSec } });
  } catch {
    return { ok: false };
  }
}

export async function nativeSetSpeed(speed) {
  try {
    return await invoke('plugin:media-player|set_speed', { payload: { speed } });
  } catch {
    return { ok: false };
  }
}

export async function nativeUpdateMetadata(payload) {
  try {
    return await invoke('plugin:media-player|update_metadata', { payload });
  } catch {
    return { ok: false };
  }
}

export async function nativeSyncState(payload) {
  try {
    return await invoke('plugin:media-player|sync_state', { payload });
  } catch {
    return { ok: false };
  }
}

export async function initNativeMediaListeners(handlers) {
  if (listenersInitialized) return;
  listenersInitialized = true;

  const { onAction, onProgress, onEnded, onOpenMessage } = handlers;

  // Desktop events emitted via app.emit("media://action", ...)
  listen('media://action', (event) => {
    onAction?.(event?.payload);
  }).catch(() => {});

  // Mobile plugin triggers
  try {
    addPluginListener('media-player', 'action', (payload) => {
      onAction?.(payload);
    }).catch(() => {});

    addPluginListener('media-player', 'progress', (payload) => {
      onProgress?.(payload);
    }).catch(() => {});

    addPluginListener('media-player', 'ended', (payload) => {
      onEnded?.(payload);
    }).catch(() => {});

    addPluginListener('media-player', 'openMessage', (payload) => {
      onOpenMessage?.(payload);
    }).catch(() => {});
  } catch {}
}
