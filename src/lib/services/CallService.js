import { invoke } from '$lib/utils/invoke';
import { invoke as rawInvoke, Channel } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { get } from 'svelte/store';
import { activeCall, patchCallState, resetCallState, CALL_PHASE, CALL_MODE, callUseStubs } from '$lib/stores/calls';
import {
  CallEncryptionSession,
  generateCallPqKeypair,
  encapsulateCallPq,
  decapsulateCallPq,
  computeCallControlMac,
  verifyCallControlMac,
} from '$lib/crypto/callEncryption';
import { mediaPipeline } from '$lib/services/MediaPipelineHost';
import { showAlert } from '$lib/utils/alert';
import API, { currentUser, currentRealChats } from '$lib/stores/api';
import { getChat } from '$lib/stores/messages';
import Session, { closeChat, openChat } from '$lib/stores/session';
import { queueCallHandshake } from '$lib/crypto/transports';
import { getCurrentAccount, getDevice } from '$lib/stores/accounts';
import { initHandshake, acceptHandshake, processAccept } from '$lib/crypto/asymmetric';
import { dismissRequest } from '$components/ChatWindow/e2e';
import { startIncomingRingtone, startOutgoingRingback, stopCallAudio, playRejectionTone } from '$lib/services/callAudio';
import { pauseCurrentMedia } from '$lib/stores/mediaPlayback';
import { showDesktopCallNotification, cancelDesktopCallNotification, isChatMuted } from '$lib/utils/notifications';
import { getContactDirect } from '$lib/stores/contacts';
import { NativeRustPeerConnection } from '$lib/services/NativeRustPeerConnection';
import { createSyntheticAudioStream, createSyntheticVideoStream } from '$lib/utils/mediaFallback';

import { platform } from '@tauri-apps/plugin-os';

let isLinuxClient = false;
try {
  isLinuxClient = platform() === 'linux';
} catch {
  isLinuxClient = typeof navigator !== 'undefined' && /linux/i.test(navigator.userAgent || navigator.platform || '') && !/android/i.test(navigator.userAgent || '');
}

const disabledCallE2ePeers = new Set();

export function markCallE2eDisabled(peerId) {
  if (peerId) disabledCallE2ePeers.add(String(peerId));
}

export function clearCallE2eDisabled(peerId) {
  if (peerId) disabledCallE2ePeers.delete(String(peerId));
}

export function isCallE2eDisabled(peerId) {
  return peerId ? disabledCallE2ePeers.has(String(peerId)) : false;
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

const WS2_VERSION = '5';
const WS2_CAPABILITIES = '3c02f';
const INTERNAL_PARAMS_PLATFORM = 'ANDROID';
const INTERNAL_PARAMS_SDK = '0.4.4';
const CLIENT_APP_KEY = 'CGPGAGLGDIHBABABA';
const DEFAULT_OS_VERSION = '34';
const DEFAULT_DEVICE = 'Android/Unknown';

const OFFER_CONSTRAINTS = {
  offerToReceiveAudio: true,
  offerToReceiveVideo: true,
};

const ICE_DEFAULTS = [
  { urls: 'stun:stun.l.google.com:19302' },
];

function _sanitizeLogArg(val, seen = new WeakSet()) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    return val
      .replace(/([?&]token=)[^&]+/gi, '$1[REDACTED]')
      .replace(/([?&]tkn=)[^&]+/gi, '$1[REDACTED]');
  }
  if (typeof val !== 'object') return val;
  if (seen.has(val)) return '[Circular]';
  seen.add(val);

  if (val instanceof Error) {
    return {
      name: val.name,
      message: _sanitizeLogArg(val.message, seen),
      stack: val.stack ? _sanitizeLogArg(val.stack, seen) : undefined,
    };
  }

  if (Array.isArray(val)) {
    return val.map(item => _sanitizeLogArg(item, seen));
  }

  const sensitiveKeys = /^(token|tkn|credential|password|trnp|secret)$/i;
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (sensitiveKeys.test(k) && typeof v === 'string') {
      out[k] = '[REDACTED]';
    } else {
      out[k] = _sanitizeLogArg(v, seen);
    }
  }
  return out;
}

function log(...args) {
  const sanitized = args.map(arg => _sanitizeLogArg(arg));
  console.log('[call]', ...sanitized);
}

function labelLocalTracks(sdp, userId, cameraTrackId, screenTrackId) {
  if (!sdp || !userId) return sdp;
  const prefix = `u${userId}`;
  let result = sdp;
  if (cameraTrackId) {
    const escaped = cameraTrackId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result
      .replace(new RegExp(`^a=msid:(\\S+) ${escaped}\\s*$`, 'gm'), `a=msid:$1 ${prefix}:sCAMERA`)
      .replace(new RegExp(`^(a=ssrc:\\d+ msid:\\S+) ${escaped}\\s*$`, 'gm'), `$1 ${prefix}:sCAMERA`)
      .replace(new RegExp(`^(a=ssrc:\\d+ label:)${escaped}\\s*$`, 'gm'), `$1${prefix}:sCAMERA`);
    if (!result.includes(`${prefix}:sCAMERA`) && !screenTrackId) {
      const sections = result.split(/(?=^m=)/m);
      result = sections.map(sec => {
        if (!sec.startsWith('m=video')) return sec;
        if (!/^a=(sendonly|sendrecv)\s*$/m.test(sec)) return sec;
        return sec
          .replace(/^a=msid:(\S+)\s+\S+/gm, `a=msid:$1 ${prefix}:sCAMERA`)
          .replace(/^(a=ssrc:\d+\s+msid:\S+)\s+\S+/gm, `$1 ${prefix}:sCAMERA`)
          .replace(/^(a=ssrc:\d+\s+label:)\S+/gm, `$1${prefix}:sCAMERA`);
      }).join('');
    }
  }
  if (screenTrackId) {
    const escaped = screenTrackId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result
      .replace(new RegExp(`^a=msid:(\\S+) ${escaped}\\s*$`, 'gm'), `a=msid:$1 ${prefix}:sSCREEN`)
      .replace(new RegExp(`^(a=ssrc:\\d+ msid:\\S+) ${escaped}\\s*$`, 'gm'), `$1 ${prefix}:sSCREEN`)
      .replace(new RegExp(`^(a=ssrc:\\d+ label:)${escaped}\\s*$`, 'gm'), `$1${prefix}:sSCREEN`);
    if (!result.includes(`${prefix}:sSCREEN`) && !cameraTrackId) {
      const sections = result.split(/(?=^m=)/m);
      result = sections.map(sec => {
        if (!sec.startsWith('m=video')) return sec;
        if (!/^a=(sendonly|sendrecv)\s*$/m.test(sec)) return sec;
        return sec
          .replace(/^a=msid:(\S+)\s+\S+/gm, `a=msid:$1 ${prefix}:sSCREEN`)
          .replace(/^(a=ssrc:\d+\s+msid:\S+)\s+\S+/gm, `$1 ${prefix}:sSCREEN`)
          .replace(/^(a=ssrc:\d+\s+label:)\S+/gm, `$1${prefix}:sSCREEN`);
      }).join('');
    }
  }
  return result;
}

function encodeDisplayLayout(trackKeys) {
  const parts = [];
  parts.push(0x94, 0x00, 0x00, 0x01, 0xc3);
  if (!trackKeys.length) {
    parts.push(0xc0);
  } else {
    const total = trackKeys.length * 2;
    if (total < 16) {
      parts.push(0x90 | total);
    } else {
      parts.push(0xdc, (total >> 8) & 0xff, total & 0xff);
    }
    for (const key of trackKeys) {
      const keyBytes = new TextEncoder().encode(key);
      if (keyBytes.length < 32) {
        parts.push(0xa0 | keyBytes.length);
      } else {
        parts.push(0xd9, keyBytes.length);
      }
      for (let i = 0; i < keyBytes.length; i++) parts.push(keyBytes[i]);
      parts.push(0x00, 0xc0, 0xcd, (640 >> 8) & 0xff, 640 & 0xff, 0xcd, (360 >> 8) & 0xff, 360 & 0xff, 0x00);
    }
  }
  parts.push(0xc0);
  return new Uint8Array(parts);
}

function sanitizeSdpBundle(sdp) {
  return sdp;
}

function extractVideoSlotMids(sdp) {
  if (!sdp) return new Set();
  const mids = new Set();
  let kind = null;
  let mid = null;
  let recvOnly = false;
  const flush = () => {
    if (kind === 'video' && recvOnly && mid) mids.add(mid);
  };
  for (const raw of sdp.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('m=')) {
      flush();
      kind = line.substring(2).split(/\s+/)[0];
      mid = null;
      recvOnly = false;
    } else if (line.startsWith('a=mid:')) {
      mid = line.substring(6).trim();
    } else if (line === 'a=recvonly') {
      recvOnly = true;
    }
  }
  flush();
  return mids;
}

function getRTCPeerConnection() {
  if (isLinuxClient) {
    return NativeRustPeerConnection;
  }
  if (typeof window !== 'undefined') {
    const pc = window.RTCPeerConnection || window.webkitRTCPeerConnection || window.mozRTCPeerConnection;
    if (pc) return pc;
  }
  if (typeof globalThis !== 'undefined') {
    const pc = globalThis.RTCPeerConnection || globalThis.webkitRTCPeerConnection;
    if (pc) return pc;
  }
  return NativeRustPeerConnection;
}

function getRTCSessionDescription() {
  if (typeof window !== 'undefined') {
    const sd = window.RTCSessionDescription || window.webkitRTCSessionDescription;
    if (sd) return sd;
  }
  if (typeof globalThis !== 'undefined') {
    const sd = globalThis.RTCSessionDescription;
    if (sd) return sd;
  }
  return class MockSessionDescription {
    constructor(init = {}) {
      this.type = init.type || 'offer';
      this.sdp = init.sdp || '';
    }
  };
}

function getRTCIceCandidate() {
  if (typeof window !== 'undefined') {
    const ic = window.RTCIceCandidate || window.webkitRTCIceCandidate;
    if (ic) return ic;
  }
  if (typeof globalThis !== 'undefined') {
    const ic = globalThis.RTCIceCandidate;
    if (ic) return ic;
  }
  return class MockIceCandidate {
    constructor(init = {}) {
      this.candidate = init.candidate || '';
      this.sdpMid = init.sdpMid || '0';
      this.sdpMLineIndex = init.sdpMLineIndex ?? 0;
    }
  };
}

class TauriCallWebSocket {
  readyState = WebSocket.CONNECTING;
  onopen = null;
  onmessage = null;
  onclose = null;
  onerror = null;
  #id = null;
  #channel = null;
  #pendingMessages = [];
  #closedEarly = false;
  #closed = false;

  constructor(url) {
    this.#open(url);
  }

  async #open(url) {
    try {
      const channel = new Channel();
      channel.onmessage = (payload) => {
        if (this.#closed) return;
        if (payload?.event === 'message') {
          const msg = { data: payload.data ?? '' };
          if (this.readyState === WebSocket.OPEN) {
            this.onmessage?.(msg);
          } else {
            this.#pendingMessages.push(msg);
          }
        } else if (payload?.event === 'close') {
          if (this.readyState === WebSocket.OPEN) {
            this.#cleanup(1000, '');
          } else {
            this.#closedEarly = true;
          }
        }
      };
      this.#channel = channel;

      const id = await rawInvoke('call_ws_connect', { url, onEvent: channel });
      if (this.#closed) {
        await rawInvoke('call_ws_close', { id }).catch(() => {});
        return;
      }
      this.#id = id;
      this.readyState = WebSocket.OPEN;
      this.onopen?.();
      while (this.#pendingMessages.length > 0 && !this.#closed) {
        const msg = this.#pendingMessages.shift();
        this.onmessage?.(msg);
      }
      if (this.#closedEarly && !this.#closed) {
        this.#cleanup(1000, '');
      }
    } catch (err) {
      this.#cleanup(1006, String(err || 'ws2 connect failed'));
      this.onerror?.(err);
    }
  }

  send(text) {
    if (this.readyState !== WebSocket.OPEN || this.#id == null) return;
    rawInvoke('call_ws_send', { id: this.#id, text: String(text) }).catch((err) => {
      log('[call:ws2:send-error]', err);
      this.onerror?.(err);
    });
  }

  close() {
    const id = this.#id;
    this.#cleanup(1000, '');
    if (id != null) {
      rawInvoke('call_ws_close', { id }).catch(() => {});
    }
  }

  #cleanup(code, reason) {
    if (this.#closed) return;
    this.#closed = true;
    this.readyState = WebSocket.CLOSED;
    this.#pendingMessages = [];
    if (this.#channel) {
      this.#channel.onmessage = () => {};
      this.#channel = null;
    }
    this.onclose?.({ code, reason });
  }
}

function openCallSocket(url) {
  if (typeof window !== 'undefined' && (window.__TAURI_INTERNALS__ || window.__TAURI__)) {
    return new TauriCallWebSocket(url);
  }
  return new WebSocket(url);
}

class VoiceChannel {
  #socket = null;
  #pendingRequests = new Map();
  #seq = 1;
  #listeners = new Map();
  #onClose = null;

  get isOpen() {
    return Boolean(this.#socket && this.#socket.readyState === WebSocket.OPEN);
  }

  connect(url, onClose) {
    this.#onClose = onClose;
    log('[call:ws2:connect]', url);
    this.#socket = openCallSocket(url);

    this.#socket.onmessage = (e) => {
      const dataStr = typeof e.data === 'string' ? e.data.trim() : '';
      if (dataStr === 'ping') {
        try {
          this.#socket?.send('pong');
        } catch {}
        return;
      }
      if (dataStr === 'pong') {
        return;
      }
      try {
        const parsed = JSON.parse(e.data);
        this.#dispatch(parsed);
      } catch (err) {
        log('[call:ws2:parse-error]', err, e.data);
      }
    };

    return new Promise((resolve, reject) => {
      let isSettled = false;
      const timer = setTimeout(() => {
        if (isSettled) return;
        isSettled = true;
        reject(new Error('ws2 connect timeout'));
      }, 10000);

      this.#socket.onopen = () => {
        if (isSettled) return;
        isSettled = true;
        clearTimeout(timer);
        log('[call:ws2:open]');
        resolve();
      };

      this.#socket.onclose = (ev) => {
        log('[call:ws2:close]', ev.code, ev.reason);
        if (!isSettled) {
          isSettled = true;
          clearTimeout(timer);
          reject(new Error(ev.reason || `ws2 closed with code ${ev.code}`));
        }
        if (ev.code !== 1000 && ev.reason) {
          patchCallState({ errorText: ev.reason });
        }
        onClose?.();
      };

      this.#socket.onerror = (ev) => {
        log('[call:ws2:error]', ev);
        if (!isSettled) {
          isSettled = true;
          clearTimeout(timer);
          reject(new Error('ws2 connection error'));
        }
        onClose?.();
      };
    });
  }

  #dispatch(msg) {
    const seq = msg.sequence;
    if (seq != null && this.#pendingRequests.has(seq)) {
      const { resolve, reject } = this.#pendingRequests.get(seq);
      this.#pendingRequests.delete(seq);
      if (msg.type === 'error' || msg.error) {
        reject(new Error(msg.message || msg.error || 'Server error'));
        return;
      }
      resolve(msg);
      return;
    }

    const name = msg.notification || msg.type;
    log(`[call:ws2:recv] ${name ?? 'NO-TYPE'}`, msg);

    if (msg.type === 'error' || msg.error) {
      const errorMsg = msg.message || msg.error || 'Server error';
      if (errorMsg === 'conversation-ended' || msg.error === 'conversation-ended') {
        log('[call:ws2:conversation-ended]');
        for (const fn of (this.#listeners.get('conversation-ended') || [])) fn(msg);
        this.destroy();
        return;
      }
      log('[call:ws2:server-error]', errorMsg);
      patchCallState({ errorText: errorMsg });
      showAlert(errorMsg);
    }

    if (name) {
      for (const fn of (this.#listeners.get(name) || [])) fn(msg);
      for (const fn of (this.#listeners.get('*') || [])) fn(msg);
    }
  }

  send(cmd, extra = {}) {
    const seq = this.#seq++;
    const msg = { command: cmd, sequence: seq, ...extra };
    log(`[call:ws2:send] ${cmd}`, msg);
    this.#socket.send(JSON.stringify(msg));
    return new Promise((resolve, reject) => {
      this.#pendingRequests.set(seq, { resolve, reject });
      setTimeout(() => {
        if (this.#pendingRequests.has(seq)) {
          this.#pendingRequests.delete(seq);
          reject(new Error(`ws2 timeout: ${cmd}`));
        }
      }, 15000);
    });
  }

  sendQuiet(cmd, extra = {}) {
    try {
      if (this.#socket && this.#socket.readyState === WebSocket.OPEN) {
        const seq = this.#seq++;
        this.#socket.send(JSON.stringify({ command: cmd, sequence: seq, ...extra }));
      }
    } catch {}
  }

  on(event, fn) {
    if (!this.#listeners.has(event)) this.#listeners.set(event, []);
    this.#listeners.get(event).push(fn);
    return () => {
      const arr = this.#listeners.get(event);
      if (arr) this.#listeners.set(event, arr.filter(f => f !== fn));
    };
  }

  close() {
    this.#pendingRequests.forEach(({ reject }) => reject(new Error('channel closed')));
    this.#pendingRequests.clear();
    this.#listeners.clear();
    this.#socket?.close();
    this.#socket = null;
  }
}

function parseParticipant(raw) {
  const externalId = raw.id?.external || raw.externalId || raw.userId || (typeof raw.id === 'string' || typeof raw.id === 'number' ? raw.id : null);
  const internalId = raw.id?.internal || raw.internalId || (typeof raw.id === 'string' || typeof raw.id === 'number' ? raw.id : null);
  const effectiveId = String(externalId || internalId || '');
  return {
    id: effectiveId,
    internalId: internalId ? String(internalId) : null,
    externalId: externalId ? String(externalId) : null,
    name: raw.name || raw.displayName || raw.firstName || '',
    avatar: raw.avatarUrl || raw.photo || raw.avatar || null,
    muted: raw.isAudioEnabled === false || raw.isMicrophoneEnabled === false,
    videoOn: Boolean(raw.isVideoEnabled),
    screenOn: Boolean(raw.isScreenSharingEnabled),
    speaking: false,
  };
}

function waitForFirstFrame(stream, timeoutMs = 700) {
  return new Promise((resolve) => {
    if (!stream || typeof document === 'undefined') return resolve();
    const track = stream.getVideoTracks?.[0];
    if (!track) return resolve();

    let resolved = false;
    const finish = () => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        video.srcObject = null;
        resolve();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    const video = document.createElement('video');
    video.poster = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>";
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    if (typeof video.requestVideoFrameCallback === 'function') {
      video.requestVideoFrameCallback(() => finish());
    } else {
      video.onloadeddata = () => finish();
    }
    video.play().catch(() => finish());
  });
}

class MaxCallSession {
  #voiceChannel = null;
  #pc = null;
  #pcBuildPromise = null;
  #turnRelayId = null;
  #sfuCommandChannel = null;
  #sfuNotificationChannel = null;
  #slotParticipants = new Map();
  #localStream = null;
  #cameraStream = null;
  #cameraFacing = 'user';
  #screenStream = null;
  #screenSender = null;
  #encryption = new CallEncryptionSession();
  #destroyed = false;
  #isActive = false;
  #conversationId = null;
  #contactPeerId = null;
  #ws2PeerId = null;
  #peerType = 'USER';
  #peerDeviceIdx = 0;
  #pendingOffer = false;
  #pendingLocalCandidates = [];
  #allLocalCandidates = [];
  #syntheticAudio = null;
  #syntheticVideo = null;
  #myCallUserId = null;
  #topology = null;
  #iceServers = ICE_DEFAULTS;
  #pendingCandidates = [];
  #remoteDescSet = false;
  #role = null;
  #sfuSessionId = null;
  #dtlsFingerprint = null;
  #localDtlsFingerprint = null;
  #remoteDtlsFingerprint = null;
  #androidScreenCapture = null;
  #unlistenScreenCaptureStopped = null;
  #attachedCanvases = new Set();
  #cameraToggling = false;
  #remoteStream = null;
  #participantStreams = new Map();
  #signalQueue = Promise.resolve();
  #iceRestarting = false;
  #isSfuPc = false;
  #useStubs = false;
  #controlChannel = null;
  #pendingCallPqHandleId = null;
  #activeChatAuthSecret = null;
  #wantVideo = false;
  #mediaCaptured = false;
  #mediaPromise = null;

  constructor() {
    if (isLinuxClient) {
      this.#encryption.setBypassEncrypt(true);
      this.#encryption.setBypassDecrypt(true);
    }
    mediaPipeline.onTrackChange = async ({ videoTrack, audioTrack }) => {
      if (videoTrack && this.#pc && !get(activeCall).screenOn && this.#cameraStream) {
        const transceivers = typeof this.#pc.getTransceivers === 'function' ? this.#pc.getTransceivers() : [];
        const transceiver = transceivers.find(t => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video');
        const sender = transceiver?.sender || (typeof this.#pc.getSenders === 'function' ? this.#pc.getSenders().find(s => s.track?.kind === 'video') : null);
        if (sender) {
          try {
            await sender.replaceTrack(videoTrack);
            this.#encryption.applyToSender(sender, 'video');
          } catch {}
        }
      }
      if (audioTrack && this.#pc && this.#localStream) {
        const transceivers = typeof this.#pc.getTransceivers === 'function' ? this.#pc.getTransceivers() : [];
        const transceiver = transceivers.find(t => t.receiver?.track?.kind === 'audio' || t.sender?.track?.kind === 'audio');
        const sender = transceiver?.sender || (typeof this.#pc.getSenders === 'function' ? this.#pc.getSenders().find(s => s.track?.kind === 'audio') : null);
        if (sender) {
          try {
            await sender.replaceTrack(audioTrack);
            this.#encryption.applyToSender(sender, 'audio');
          } catch {}
        }
      }
    };
  }

  get encryption() { return this.#encryption; }

  #applyTrackLabels(sdp) {
    const isVideo = Boolean(get(activeCall).videoOn);
    const camTrack = this.#cameraStream?.getVideoTracks()[0]?.id || (isLinuxClient && isVideo ? 'camera0' : null);
    const scrTrack = this.#screenStream?.getVideoTracks()[0]?.id || null;
    return labelLocalTracks(sdp, this.#myCallUserId, camTrack, scrTrack);
  }

  #onSfuSlots(slots) {
    if (!slots || typeof slots !== 'object') return;
    for (const [key, slot] of Object.entries(slots)) {
      if (typeof slot !== 'number' || slot < 0) continue;
      const match = key.split(':')[0].match(/^u?(\d+)/);
      if (match) {
        this.#slotParticipants.set(Number(slot), String(match[1]));
      }
    }
  }

  async #prepareVideoSlot(pc, offerSdp) {
    const mids = extractVideoSlotMids(offerSdp);
    if (!mids || mids.size === 0 || !pc || typeof pc.getTransceivers !== 'function') return;
    const transceivers = pc.getTransceivers();
    for (const tr of transceivers) {
      if (!mids.has(tr.mid)) continue;
      const isScreen = Boolean(get(activeCall).screenOn);
      const isVideo = Boolean(get(activeCall).videoOn);
      const track = (isScreen && this.#screenStream?.getVideoTracks()[0])
        || (isVideo && (mediaPipeline.getProcessedVideoTrack() || this.#cameraStream?.getVideoTracks()[0]))
        || null;
      if (track) {
        try {
          await tr.sender?.replaceTrack(track);
          if (isScreen && this.#screenStream?.getVideoTracks()[0]) {
            this.#screenSender = tr.sender;
          }
        } catch {}
      }
      try {
        if (typeof tr.setDirection === 'function') {
          await tr.setDirection(track ? 'sendonly' : 'recvonly');
        } else {
          tr.direction = track ? 'sendonly' : 'recvonly';
        }
      } catch {}
      return;
    }
  }

  #sendSfuDisplayLayout() {
    if (!this.#sfuCommandChannel || this.#sfuCommandChannel.readyState !== 'open') return;
    const participants = get(activeCall).participants || [];
    const keys = [];
    for (const p of participants) {
      if (p.screenOn) keys.push(`u${p.id}:sSCREEN`);
      if (p.videoOn) keys.push(`u${p.id}:sCAMERA`);
    }
    try {
      const bytes = encodeDisplayLayout(keys);
      this.#sfuCommandChannel.send(bytes);
    } catch {}
  }

  async begin({ endpoint, conversationId, role, isVideo, mode, peerId = null, convParams = null }) {
    this.#conversationId = conversationId;
    this.#role = role;
    this.#contactPeerId = peerId;
    this.#wantVideo = Boolean(isVideo);
    this.#mediaCaptured = false;
    this.#mediaPromise = null;
    this.#pendingOffer = role === 'originator';
    this.#pendingLocalCandidates = [];
    this.#allLocalCandidates = [];
    this.#isActive = false;
    let myCallUserId = null;
    try {
      const parsedUrl = new URL(endpoint);
      myCallUserId = parsedUrl.searchParams.get('userId');
    } catch {}
    if (!myCallUserId && convParams?.turnUser) {
      const parts = String(convParams.turnUser).split(':');
      if (parts.length > 0) {
        myCallUserId = parts[parts.length - 1];
      }
    }
    if (!myCallUserId) {
      const curUser = get(currentUser);
      const uid = curUser?.id ?? curUser?.userId ?? (typeof curUser === 'number' || typeof curUser === 'string' ? curUser : null);
      if (uid) myCallUserId = String(uid);
    }
    this.#myCallUserId = myCallUserId ? String(myCallUserId) : null;
    patchCallState({ myCallUserId: this.#myCallUserId });
    if (convParams) {
      const parsedIce = this.#parseIceServers(convParams);
      if (parsedIce.length) {
        this.#iceServers = parsedIce;
      }
    }
    log(`begin session: role=${role} isVideo=${isVideo} mode=${mode} convId=${conversationId} myCallUserId=${myCallUserId}`);

    if (role === 'responder') {
      patchCallState({ phase: CALL_PHASE.CONNECTING, connectionStatus: 'connecting' });
    }

    try {
      this.#unlistenScreenCaptureStopped = await listen('screen_capture_stopped', () => {
        if (get(activeCall).screenOn) {
          this.enableScreen(false);
        }
      });
    } catch {}

    await this.#encryption.initPlain();
    if (this.#destroyed) return;

    let isAutoSecure = false;
    const targetPeerId = peerId || this.#contactPeerId;
    const isGroupCall = Boolean(get(activeCall).isGroup || (get(activeCall).participants && get(activeCall).participants.length > 1));
    if (targetPeerId && !isGroupCall) {
      const resolved = await this.#resolveSharedSecret(targetPeerId);
      if (this.#destroyed) return;
      if (resolved?.secret) {
        clearCallE2eDisabled(targetPeerId);
        this.#activeChatAuthSecret = resolved.secret;
        await this.#encryption.initFromChatSecret(resolved.secret, conversationId, role === 'originator');
        if (this.#destroyed) return;
        isAutoSecure = true;
        const displayFp = resolved.fingerprint || this.#encryption.fingerprint;
        patchCallState({
          mode: CALL_MODE.SECURE,
          secureStatus: 'active',
          secureKeyFingerprint: displayFp,
          secureIncludesPassword: Boolean(resolved?.hasPassword),
        });
        await this.#syncEncryptionToMedia();
        if (this.#destroyed) return;
      }
    }

    if (!isAutoSecure && mode === CALL_MODE.SECURE) {
      patchCallState({
        mode: CALL_MODE.SECURE,
        secureStatus: 'unsupported',
        secureKeyFingerprint: null,
      });
    } else if (!isAutoSecure) {
      patchCallState({
        mode: CALL_MODE.PLAIN,
        secureStatus: 'plain',
        secureKeyFingerprint: null,
      });
    }

    if (role === 'responder') {
      this.#ensureMediaCaptured();
    }

    await this.#openVoiceChannel(endpoint);
  }


  async #resolveTargetChatId(peerId) {
    const targetId = peerId || this.#contactPeerId || get(activeCall).peerId;
    if (!targetId) return null;
    try {
      const account = await getCurrentAccount().catch(() => null);
      if (!account?.id) return null;
      const myId = Number(account.id);
      let xorChatId = null;
      try {
        xorChatId = Number(BigInt(myId) ^ BigInt(targetId));
      } catch {}

      if (xorChatId != null) {
        const direct = getChat(xorChatId).getInfo();
        if (direct?.id) return Number(direct.id);
      }
      const realIds = get(currentRealChats) || [];
      let chats = realIds.map(id => getChat(id).getInfo()).filter(Boolean);
      if (!chats.length) {
        try {
          const loaded = await invoke('load_chats', { account: myId });
          if (Array.isArray(loaded)) chats = loaded;
        } catch {}
      }
      for (const c of chats) {
        if (!c?.id) continue;
        const pList = c.participants ? (Array.isArray(c.participants) ? c.participants.map(p => typeof p === 'object' ? p?.id : p) : Object.keys(c.participants)) : [];
        const isMatch = pList.some(p => String(p) === String(targetId))
          || String(c.owner) === String(targetId)
          || String(c.ownerId) === String(targetId)
          || String(c.userId) === String(targetId)
          || (xorChatId && Number(c.id) === xorChatId);
        if (isMatch) return Number(c.id);
      }
      if (xorChatId != null) return Number(xorChatId);
      return targetId ? Number(targetId) : null;
    } catch {}
    return null;
  }

  async #resolveSharedSecret(peerId, knownChatId = null) {
    const targetId = peerId || this.#contactPeerId || get(activeCall).peerId;
    if (!targetId && !knownChatId) return null;
    try {
      const account = await getCurrentAccount().catch(() => null);
      if (!account?.id) return null;
      const myId = Number(account.id);
      let xorChatId = null;
      if (targetId) {
        try {
          xorChatId = Number(BigInt(myId) ^ BigInt(targetId));
        } catch {}
      }
      const chatId = knownChatId || (await this.#resolveTargetChatId(targetId));
      const candidates = new Set();
      if (knownChatId) candidates.add(Number(knownChatId));
      if (chatId) candidates.add(Number(chatId));
      if (xorChatId) candidates.add(Number(xorChatId));
      if (targetId) candidates.add(Number(targetId));

      for (const cid of candidates) {
        if (!cid) continue;
        const settings = await invoke('get_chat_settings', {
          account: Number(account.id),
          chatId: cid,
        }).catch(() => null);
        const dhSecret = settings?.session?.shared_secret || null;
        const password = settings?.password ? String(settings.password).trim() : null;
        if (dhSecret || password) {
          const callFp = await invoke('get_call_encryption_fingerprint', {
            dhSecret: dhSecret ? String(dhSecret) : null,
            password: password ? String(password) : null,
          }).catch(() => null);
          const secret = (dhSecret && password)
            ? `${dhSecret}:${password}`
            : (dhSecret || password);
          return {
            secret,
            fingerprint: callFp || settings?.session?.fingerprint || null,
            chatId: cid,
            hasPassword: Boolean(password),
          };
        }
      }
    } catch {}
    return null;
  }

  async enableSecureMode() {
    try {
      if (this.#encryption.mode === CALL_MODE.SECURE && get(activeCall).secureStatus === 'active') {
        const fp = get(activeCall).secureKeyFingerprint;
        showAlert('E2E шифрование активно' + (fp ? ` (${fp})` : ''));
        return;
      }

      const myId = String(this.#myCallUserId || get(currentUser)?.id || '');
      const participants = get(activeCall).participants || [];
      const remoteParticipant = participants.find(p => String(p.id) !== myId);
      const targetPeerId = (this.#contactPeerId && String(this.#contactPeerId) !== myId ? this.#contactPeerId : null)
        || (get(activeCall).peerId && String(get(activeCall).peerId) !== myId ? get(activeCall).peerId : null)
        || (remoteParticipant?.externalId && String(remoteParticipant.externalId) !== myId ? remoteParticipant.externalId : null)
        || (remoteParticipant ? String(remoteParticipant.id) : null)
        || (this.#ws2PeerId && String(this.#ws2PeerId) !== myId ? this.#ws2PeerId : null);

      if (targetPeerId) {
        clearCallE2eDisabled(targetPeerId);
        const resolved = await this.#resolveSharedSecret(targetPeerId);
        if (resolved?.secret) {
          await this.#encryption.initFromChatSecret(resolved.secret, this.#conversationId, this.#role === 'originator');
          await this.#syncEncryptionToMedia();
          const displayFp = resolved.fingerprint || this.#encryption.fingerprint;
          patchCallState({
            mode: CALL_MODE.SECURE,
            secureStatus: 'active',
            secureKeyFingerprint: displayFp,
            secureIncludesPassword: Boolean(resolved?.hasPassword),
          });
          showAlert('E2E шифрование активно' + (displayFp ? ` (${displayFp})` : ''));
          return;
        }

        const account = await getCurrentAccount().catch(() => null);
        const targetChatId = await this.#resolveTargetChatId(targetPeerId);
        if (account?.id && targetChatId) {
          patchCallState({ mode: CALL_MODE.SECURE, secureStatus: 'pending', secureKeyFingerprint: null });
          showAlert('Запрос на шифрование отправлен...');
          const initPacket = await initHandshake(Number(account.id), Number(targetChatId), 'ru');
          try {
            const sendRes = await get(API).sendMessage(initPacket, targetChatId, { notify: true });
            const sentMsgId = sendRes?.payload?.message?.id || sendRes?.message?.id || sendRes?.id;
            dismissRequest(targetChatId, sentMsgId);
          } catch {}
          return;
        }
      }

      patchCallState({ mode: CALL_MODE.SECURE, secureStatus: 'unsupported', secureKeyFingerprint: null });
      showAlert('Не удалось определить диалог для отправки запроса E2E');
    } catch (e) {
      log('enableSecureMode error:', e);
      showAlert('Не удалось включить E2E шифрование');
    }
  }

  #sendControlOverDataChannel(msg) {
    const payload = JSON.stringify(msg);
    try {
      if (this.#controlChannel && this.#controlChannel.readyState === 'open') {
        this.#controlChannel.send(payload);
        return true;
      }
    } catch {}
    return false;
  }

  #e2eHandshakeAcked = false;

  async sendE2eHandshakePacket(packetBase64, chatId) {
    this.#e2eHandshakeAcked = false;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (this.#controlChannel && this.#controlChannel.readyState === 'open') {
        this.#controlChannel.send(JSON.stringify({
          type: 'e2e_handshake',
          chatId: Number(chatId),
          packetBase64,
        }));
        const ackDeadline = Date.now() + 3000;
        while (Date.now() < ackDeadline && !this.#e2eHandshakeAcked) {
          const phase = get(activeCall)?.phase;
          if (!phase || phase === CALL_PHASE.IDLE || phase === CALL_PHASE.ENDED) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        return true;
      }
      const phase = get(activeCall)?.phase;
      if (!phase || phase === CALL_PHASE.IDLE || phase === CALL_PHASE.ENDED) {
        return false;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    return false;
  }

  async disableSecureMode() {
    const targetPeerId = this.#contactPeerId || get(activeCall).peerId;
    if (targetPeerId) {
      markCallE2eDisabled(targetPeerId);
    }
    this.#sendControlOverDataChannel({ type: 'call_e2e_disable' });
    await this.#encryption.initPlain();
    patchCallState({
      mode: CALL_MODE.PLAIN,
      secureStatus: 'plain',
      secureKeyFingerprint: null,
      incomingSecureRequest: null,
    });
    await this.#syncEncryptionToMedia();
    showAlert('E2E шифрование выключено');
  }

  async handleRemoteE2eDisable() {
    const targetPeerId = this.#contactPeerId || get(activeCall).peerId;
    if (targetPeerId) {
      markCallE2eDisabled(targetPeerId);
    }
    await this.#encryption.initPlain();
    patchCallState({
      mode: CALL_MODE.PLAIN,
      secureStatus: 'plain',
      secureKeyFingerprint: null,
      incomingSecureRequest: null,
    });
    await this.#syncEncryptionToMedia();
    showAlert('Собеседник выключил E2E шифрование');
  }

  async acceptSecureRequest(req) {
    const targetReq = req || get(activeCall).incomingSecureRequest;
    patchCallState({ incomingSecureRequest: null });
    if (!targetReq?.handshakeData) return;
    try {
      const account = await getCurrentAccount().catch(() => null);
      if (!account?.id) return;
      const targetPeerId = this.#contactPeerId || get(activeCall).peerId;
      if (targetPeerId) {
        clearCallE2eDisabled(targetPeerId);
      }
      const targetChatId = Number(targetReq.chatId || (await this.#resolveTargetChatId(this.#contactPeerId)));
      dismissRequest(targetChatId, targetReq.messageId, targetReq.handshakeData);
      const replyPacket = await acceptHandshake(Number(account.id), targetChatId, targetReq.handshakeData, 'ru');
      const resolved = await this.#resolveSharedSecret(targetPeerId, targetChatId);
      try {
        await get(API).sendMessage(replyPacket, targetChatId, { notify: true });
      } catch {}
      if (resolved?.secret) {
        await this.#encryption.initFromChatSecret(resolved.secret, this.#conversationId, this.#role === 'originator');
        await this.#syncEncryptionToMedia();
      }
      const displayFp = resolved?.fingerprint || this.#encryption.fingerprint;
      patchCallState({
        mode: CALL_MODE.SECURE,
        secureStatus: 'active',
        secureKeyFingerprint: displayFp,
      });
      showAlert('E2E шифрование установлено' + (displayFp ? ` (${displayFp})` : ''));
    } catch (e) {
      log('acceptSecureRequest failed:', e);
      showAlert('Не удалось принять запрос на шифрование');
    }
  }

  denySecureRequest() {
    const targetReq = get(activeCall).incomingSecureRequest;
    if (targetReq?.chatId) {
      dismissRequest(targetReq.chatId, targetReq.messageId, targetReq.handshakeData);
    }
    patchCallState({ incomingSecureRequest: null });
  }

  async handleAcceptFromPeer(data) {
    try {
      const account = await getCurrentAccount().catch(() => null);
      const targetChatId = Number(data.chatId || (await this.#resolveTargetChatId(this.#contactPeerId)));
      let fp = data.fingerprint;
      if (data.handshakeData && account?.id && targetChatId) {
        dismissRequest(targetChatId, null, data.handshakeData);
        fp = await processAccept(Number(account.id), targetChatId, data.handshakeData);
      }
      const resolved = await this.#resolveSharedSecret(this.#contactPeerId || get(activeCall).peerId, targetChatId);
      if (resolved?.secret) {
        await this.#encryption.initFromChatSecret(resolved.secret, this.#conversationId, this.#role === 'originator');
        await this.#syncEncryptionToMedia();
      }
      const displayFp = fp || resolved?.fingerprint || this.#encryption.fingerprint;
      patchCallState({
        mode: CALL_MODE.SECURE,
        secureStatus: 'active',
        secureKeyFingerprint: displayFp,
        secureIncludesPassword: Boolean(resolved?.hasPassword),
        incomingSecureRequest: null,
      });
      showAlert('E2E шифрование установлено' + (displayFp ? ` (${displayFp})` : ''));
    } catch (e) {
      log('handleAcceptFromPeer error:', e);
    }
  }

  async syncFromChat(chatId) {
    const targetChatId = Number(chatId);
    const resolved = await this.#resolveSharedSecret(this.#contactPeerId || get(activeCall).peerId, targetChatId);
    if (resolved?.secret) {
      await this.#encryption.initFromChatSecret(resolved.secret, this.#conversationId, this.#role === 'originator');
      await this.#syncEncryptionToMedia();
      const displayFp = resolved.fingerprint || this.#encryption.fingerprint;
      patchCallState({
        mode: CALL_MODE.SECURE,
        secureStatus: 'active',
        secureKeyFingerprint: displayFp,
        secureIncludesPassword: Boolean(resolved?.hasPassword),
        incomingSecureRequest: null,
      });
      showAlert('E2E шифрование активно' + (displayFp ? ` (${displayFp})` : ''));
    }
  }

  setBypassEncrypt(bypass) {
    this.#encryption.setBypassEncrypt(bypass);
  }

  setBypassDecrypt(bypass) {
    this.#encryption.setBypassDecrypt(bypass);
  }

  #setupDataChannel(dc) {
    if (!dc) return;
    if (dc.label === 'callControl') {
      this.#controlChannel = dc;
      if (isLinuxClient) {
        this.#encryption.setBypassEncrypt(true);
        this.#encryption.setBypassDecrypt(true);
      }
      const sendCaps = async () => {
        try {
          dc.send(JSON.stringify({
            type: 'peer_caps',
            supportsSframe: !isLinuxClient,
            supportsLinuxFrameCryptor: isLinuxClient,
            supportsPqCallKem: true,
          }));
          if (this.#role === 'originator' && this.#encryption.mode === CALL_MODE.SECURE && this.#activeChatAuthSecret) {
            const kp = await generateCallPqKeypair().catch(() => null);
            if (kp?.pkHex && !kp.isClassicFallback) {
              this.#pendingCallPqHandleId = kp.handleId;
              const mac = await computeCallControlMac(this.#activeChatAuthSecret, `pq_init:${this.#conversationId}:${kp.pkHex}`);
              dc.send(JSON.stringify({
                type: 'call_pq_init',
                pkHex: kp.pkHex,
                mac,
              }));
            }
          }
        } catch {}
      };
      if (dc.readyState === 'open') {
        sendCaps();
      } else {
        dc.onopen = sendCaps;
      }
      dc.onmessage = async (event) => {
        try {
          const raw = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data);
          const data = JSON.parse(raw);
          if (data?.type === 'peer_caps') {
            const peerIsLinux = Boolean(data.supportsLinuxFrameCryptor);
            const bothLinux = isLinuxClient && peerIsLinux;
            if (bothLinux) {
              this.#encryption.setBypassEncrypt(false);
              this.#encryption.setBypassDecrypt(false);
              await this.#syncEncryptionToMedia();
            } else if (isLinuxClient !== peerIsLinux || (!data.supportsSframe && !bothLinux)) {
              this.#encryption.setBypassEncrypt(true);
              this.#encryption.setBypassDecrypt(true);
              if (this.#pc && typeof this.#pc.setEncryptionKeys === 'function') {
                this.#pc.setEncryptionKeys({ mode: 'plain' }).catch(() => {});
              }
            }
          } else if (data?.type === 'call_pq_init' && data.pkHex && this.#activeChatAuthSecret) {
            const ok = await verifyCallControlMac(this.#activeChatAuthSecret, `pq_init:${this.#conversationId}:${data.pkHex}`, data.mac);
            if (ok) {
              const encap = await encapsulateCallPq(data.pkHex);
              await this.#encryption.initFromEphemeralPqSecret(
                encap.ssHex,
                this.#activeChatAuthSecret,
                this.#conversationId,
                this.#role === 'originator',
                1
              );
              await this.#syncEncryptionToMedia();
              patchCallState({
                secureKeyFingerprint: this.#encryption.fingerprint,
              });
              const mac = await computeCallControlMac(this.#activeChatAuthSecret, `pq_accept:${this.#conversationId}:${encap.ctHex}`);
              dc.send(JSON.stringify({
                type: 'call_pq_accept',
                ctHex: encap.ctHex,
                mac,
              }));
            }
          } else if (data?.type === 'call_pq_accept' && data.ctHex && this.#pendingCallPqHandleId != null && this.#activeChatAuthSecret) {
            const ok = await verifyCallControlMac(this.#activeChatAuthSecret, `pq_accept:${this.#conversationId}:${data.ctHex}`, data.mac);
            if (ok) {
              const handleId = this.#pendingCallPqHandleId;
              this.#pendingCallPqHandleId = null;
              const ssHex = await decapsulateCallPq(handleId, data.ctHex);
              await this.#encryption.initFromEphemeralPqSecret(
                ssHex,
                this.#activeChatAuthSecret,
                this.#conversationId,
                this.#role === 'originator',
                1
              );
              await this.#syncEncryptionToMedia();
              patchCallState({
                secureKeyFingerprint: this.#encryption.fingerprint,
              });
            }
          } else if (data?.type === 'call_e2e_disable') {
            this.handleRemoteE2eDisable();
          } else if (data?.type === 'e2e_handshake' && data.packetBase64) {
            try {
              dc.send(JSON.stringify({ type: 'e2e_handshake_ack' }));
            } catch {}
            const detail = {
              chatId: data.chatId,
              peerId: this.#contactPeerId || get(activeCall).peerId,
              packetBase64: data.packetBase64,
            };
            queueCallHandshake(detail);
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('e2e-call-handshake', { detail }));
            }
            if (detail.chatId != null) {
              try { openChat(detail.chatId); } catch {}
            }
            setTimeout(() => {
              this.hangup?.().catch(() => {});
            }, 300);
          } else if (data?.type === 'e2e_handshake_ack') {
            this.#e2eHandshakeAcked = true;
          } else if (data?.type === 'call_e2e_enable') {
            const destId = this.#contactPeerId || get(activeCall).peerId;
            if (destId) {
              clearCallE2eDisabled(destId);
              this.#resolveSharedSecret(destId).then(async (resolved) => {
                if (resolved?.secret) {
                  await this.#encryption.initFromChatSecret(resolved.secret, this.#conversationId, this.#role === 'originator');
                  await this.#syncEncryptionToMedia();
                  const displayFp = data.fingerprint || resolved.fingerprint || this.#encryption.fingerprint;
                  patchCallState({
                    mode: CALL_MODE.SECURE,
                    secureStatus: 'active',
                    secureKeyFingerprint: displayFp,
                    secureIncludesPassword: Boolean(resolved?.hasPassword),
                  });
                } else {
                  patchCallState({
                    mode: CALL_MODE.SECURE,
                    secureStatus: 'active',
                    secureKeyFingerprint: data.fingerprint || null,
                  });
                }
              }).catch(() => {});
            } else {
              patchCallState({
                mode: CALL_MODE.SECURE,
                secureStatus: 'active',
                secureKeyFingerprint: data.fingerprint || null,
              });
            }
          }
        } catch {}
      };
      return;
    }
    if (dc.label === 'producerCommand') {
      this.#sfuCommandChannel = dc;
      dc.onopen = () => {
        this.#sendSfuDisplayLayout();
      };
      return;
    }
    if (dc.label === 'producerNotification') {
      this.#sfuNotificationChannel = dc;
      dc.onmessage = (event) => {
        try {
          const raw = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data);
          const data = JSON.parse(raw);
          if (data?.slots) {
            this.#onSfuSlots(data.slots);
          }
        } catch {}
      };
      return;
    }
  }

  #requestVideoKeyframe() {
    if (!this.#pc) return;
    const senders = typeof this.#pc.getSenders === 'function' ? this.#pc.getSenders() : [];
    for (const sender of senders) {
      if (sender.track?.kind === 'video') {
        if (typeof sender.generateKeyFrame === 'function') {
          sender.generateKeyFrame().catch(() => {});
        } else if (sender.track) {
          sender.replaceTrack(sender.track).catch(() => {});
        }
      }
    }
  }

  async #syncEncryptionToMedia() {
    if (!this.#encryption) return;
    if (this.#pc && typeof this.#pc.setEncryptionKeys === 'function') {
      const usePlainOnNative = this.#encryption.mode === 'plain' || (isLinuxClient && (this.#encryption.bypassEncrypt || this.#encryption.bypassDecrypt));
      const keys = usePlainOnNative ? { mode: 'plain' } : this.#encryption.getExportedKeys();
      await this.#pc.setEncryptionKeys(keys);
    }
    if (this.#pc) {
      const transceivers = typeof this.#pc.getTransceivers === 'function' ? this.#pc.getTransceivers() : [];
      for (const tc of transceivers) {
        const kind = tc.receiver?.track?.kind || tc.sender?.track?.kind || (tc.mid && String(tc.mid).includes('video') ? 'video' : null) || 'audio';
        if (tc.sender) {
          this.#encryption.applyToSender(tc.sender, kind);
        }
        if (tc.receiver) {
          this.#encryption.applyToReceiver(tc.receiver, kind);
        }
      }
      if (typeof this.#pc.getSenders === 'function') {
        for (const sender of this.#pc.getSenders()) {
          const kind = sender.track?.kind || 'audio';
          this.#encryption.applyToSender(sender, kind);
        }
      }
      if (typeof this.#pc.getReceivers === 'function') {
        for (const receiver of this.#pc.getReceivers()) {
          const kind = receiver.track?.kind || 'audio';
          this.#encryption.applyToReceiver(receiver, kind);
        }
      }
      if (this.#encryption.mode === 'secure' && (this.#cameraStream || this.#screenStream)) {
        try {
          this.#requestVideoKeyframe();
        } catch {}
      }
    }
  }

  #embedLocalCandidates(sdp) {
    if (!sdp || this.#allLocalCandidates.length === 0) return sdp;
    const lines = sdp.split(/\r?\n/);
    const sections = [];
    let currentSection = [];
    for (const line of lines) {
      if (line.startsWith('m=')) {
        if (currentSection.length > 0) sections.push(currentSection);
        currentSection = [line];
      } else {
        currentSection.push(line);
      }
    }
    if (currentSection.length > 0) sections.push(currentSection);

    const processedSections = sections.map((sec, idx) => {
      if (idx === 0 && !sec[0].startsWith('m=')) return sec;
      let secMid = null;
      const secCandidates = new Set();
      for (const line of sec) {
        if (line.startsWith('a=mid:')) {
          secMid = line.substring(6).trim();
        } else if (line.startsWith('a=candidate:')) {
          secCandidates.add(line.trim());
        }
      }
      const mLineIdx = idx - (sections[0][0].startsWith('m=') ? 0 : 1);
      const toAppend = [];
      for (const c of this.#allLocalCandidates) {
        const raw = c.candidate || '';
        if (!raw) continue;
        const candLine = raw.startsWith('a=') ? raw.trim() : `a=${raw.trim()}`;
        if (secCandidates.has(candLine)) continue;
        const midMatch = c.sdpMid != null && secMid != null && String(c.sdpMid) === String(secMid);
        const indexMatch = c.sdpMLineIndex != null && Number(c.sdpMLineIndex) === mLineIdx;
        if (midMatch || indexMatch || (c.sdpMid == null && c.sdpMLineIndex == null)) {
          toAppend.push(candLine);
          secCandidates.add(candLine);
        }
      }
      if (toAppend.length > 0) {
        return [...sec, ...toAppend];
      }
      return sec;
    });

    return processedSections.map(s => s.join('\r\n')).join('\r\n') + '\r\n';
  }

  #extractAndApplyFingerprint(sdp, isLocal = false) {
    if (!sdp) return;
    const m = sdp.match(/^a=fingerprint:\S+\s+([0-9A-Fa-f:]+)/m);
    if (!m) return;
    const fp = m[1];
    this.#dtlsFingerprint = fp;
    if (isLocal) {
      this.#localDtlsFingerprint = fp;
    } else {
      this.#remoteDtlsFingerprint = fp;
    }
  }

  #formatFingerprintCode(fp) {
    if (!fp) return null;
    const clean = fp.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
    const hex = clean.slice(0, 16);
    return hex.match(/.{4}/g)?.join('-') || hex;
  }

  async #openVoiceChannel(endpoint) {
    const ch = new VoiceChannel();
    this.#voiceChannel = ch;
    const url = this.#buildWs2Url(endpoint);

    ch.on('connection', (msg) => this.#onConnection(msg));
    ch.on('producer-updated', (msg) => this.#onProducerUpdated(msg));
    ch.on('transmitted-data', (msg) => this.#onRemoteSignal(msg));
    ch.on('registered-peer', (msg) => this.#onRegisteredPeer(msg));
    ch.on('accepted-call', (msg) => this.#onAcceptedCall(msg));
    ch.on('conversation-ended', () => {
      this.destroy();
    });
    ch.on('hungup', (msg) => {
      log('hungup', msg);
      if (get(activeCall).phase === CALL_PHASE.OUTGOING || get(activeCall).phase === CALL_PHASE.INCOMING) {
        playRejectionTone();
      }
      const pid = String(msg.participantId || msg.participant?.id || '');
      if (pid === String(this.#myCallUserId)) {
        this.destroy();
        return;
      }
      if (!get(activeCall).isGroup) {
        this.destroy();
        return;
      }
      const cur = get(activeCall).participants.filter(p => p.id !== pid);
      patchCallState({ participants: cur });
    });
    ch.on('closed-conversation', () => {
      log('closed-conversation');
      this.destroy();
    });

    await ch.connect(url, () => this.#onChannelLost());
    ch.on('media-settings-changed', (msg) => this.#onPeerMedia(msg));
    ch.on('topology-changed', (msg) => this.#onTopologyChanged(msg));

    ch.on('participant-joined', (msg) => this.#onParticipantJoined(msg));
    ch.on('participant-added', (msg) => this.#onParticipantJoined(msg));
    ch.on('participant-left', (msg) => this.#onParticipantLeft(msg));
    ch.on('participant-removed', (msg) => this.#onParticipantLeft(msg));
    ch.on('session-state', (msg) => this.#onSessionState(msg));
    ch.on('participants-state-changed', (msg) => this.#onSessionState(msg));
  }

  #onRegisteredPeer(msg) {
    const pid = msg.participantId || msg.userId || msg.id;
    if (pid && String(pid) !== String(this.#myCallUserId)) {
      this.#ws2PeerId = String(pid);
      this.#transmitPendingOffer();
    }
  }

  #onCallActivated() {
    this.#isActive = true;
    patchCallState({ phase: CALL_PHASE.ACTIVE, startedAt: get(activeCall).startedAt || Date.now() });
    CallService._showOngoingNotification();
    if (get(activeCall).mode === CALL_MODE.SECURE && this.#encryption.mode !== 'secure') {
      this.enableSecureMode().catch(() => {});
    }
  }

  #onAcceptedCall(msg) {
    log('accepted-call received');
    stopCallAudio();
    this.#onCallActivated();
    const pid = msg.participantId || msg.userId || msg.id;
    if (pid && String(pid) !== String(this.#myCallUserId)) {
      this.#ws2PeerId = String(pid);
      this.#transmitPendingOffer();
    }
  }

  async #rebuildSfuPc() {
    log('Rebuilding RTCPeerConnection for SFU');
    if (this.#sfuCommandChannel) {
      try { this.#sfuCommandChannel.close(); } catch {}
      this.#sfuCommandChannel = null;
    }
    if (this.#sfuNotificationChannel) {
      try { this.#sfuNotificationChannel.close(); } catch {}
      this.#sfuNotificationChannel = null;
    }
    if (this.#pc) {
      try { await this.#pc.close(); } catch {}
      this.#pc = null;
    }
    if (this.#turnRelayId != null) {
      const relayId = this.#turnRelayId;
      this.#turnRelayId = null;
      rawInvoke('turn_relay_stop', { id: relayId }).catch(() => {});
    }
    this.#remoteDescSet = false;
    this.#screenSender = null;
    this.#pendingCandidates = [];
    this.#pendingLocalCandidates = [];
    this.#allLocalCandidates = [];

    const pc = await this.#buildPeerConnection();
    this.#isSfuPc = true;
    return pc;
  }

  async #onTopologyChanged(msg) {
    const topo = msg.topology;
    if (!topo) return;
    log('topology-changed ->', topo);
    const switchingToSfu = topo === 'SERVER' && this.#topology !== 'SERVER';
    this.#topology = topo;
    if (switchingToSfu) {
      this.#isActive = true;
      patchCallState({ phase: CALL_PHASE.ACTIVE });
      if (this.#pc && !this.#isSfuPc) {
        await this.#rebuildSfuPc();
      }
      if (this.#pc && typeof this.#pc.createDataChannel === 'function') {
        try {
          const cmdDc = this.#pc.createDataChannel('producerCommand', { ordered: true });
          this.#setupDataChannel(cmdDc);
        } catch {}
        try {
          const notifDc = this.#pc.createDataChannel('producerNotification', { ordered: true });
          this.#setupDataChannel(notifDc);
        } catch {}
      }
      await this.#voiceChannel?.send('allocate-consumer', {
        capabilities: {
          maxH264Decoders: 10,
          producerNotificationDataChannelVersion: 7,
          producerCommandDataChannelVersion: 2,
          audioMix: true,
          consumerUpdate: true,
          onDemandTracks: true,
          singleSession: true,
          unifiedPlan: true,
          fastScreenShare: true,
          consumerFastScreenShareQualityOnDemand: true,
          red: true,
          videoTracksCount: 10,
          csrcAccessible: true,
        },
      }).catch(() => {});
    }
  }

  async #transmitPendingOffer() {
    if (!this.#pendingOffer || !this.#ws2PeerId || !this.#pc?.localDescription) return;
    const sdp = sanitizeSdpBundle(this.#applyTrackLabels(this.#pc.localDescription.sdp));
    if (!sdp || typeof sdp !== 'string' || !sdp.trim().startsWith('v=')) return;
    this.#pendingOffer = false;
    try {
      await this.#voiceChannel?.send('transmit-data', {
        participantId: Number(this.#ws2PeerId),
        participantType: this.#peerType || 'USER',
        deviceIdx: this.#peerDeviceIdx ?? 0,
        data: {
          sdp: {
            type: this.#pc.localDescription.type || 'offer',
            sdp,
          },
        },
        capabilities: WS2_CAPABILITIES,
      });
      await this.#flushPendingLocalCandidates();
    } catch (err) {
      log('Failed to transmit pending offer:', err);
    }
  }

  async #flushPendingLocalCandidates() {
    const targetPeerId = this.#ws2PeerId || this.#contactPeerId;
    if (!targetPeerId || !this.#voiceChannel) return;
    for (const cand of this.#pendingLocalCandidates) {
      await this.#voiceChannel.send('transmit-data', {
        participantId: Number(targetPeerId),
        participantType: this.#peerType || 'USER',
        deviceIdx: this.#peerDeviceIdx ?? 0,
        data: {
          candidate: {
            candidate: cand.candidate,
            sdpMid: cand.sdpMid,
            sdpMLineIndex: cand.sdpMLineIndex ?? 0,
          },
        },
        capabilities: WS2_CAPABILITIES,
      }).catch((err) => {
        log('Failed to flush local candidate:', err?.message || err);
      });
    }
    this.#pendingLocalCandidates = [];
  }

  #buildWs2Url(endpoint) {
    try {
      const u = new URL(endpoint);
      if (this.#myCallUserId && !u.searchParams.has('userId')) {
        u.searchParams.set('userId', String(this.#myCallUserId));
      }
      u.searchParams.set('version', WS2_VERSION);
      u.searchParams.set('capabilities', WS2_CAPABILITIES);
      u.searchParams.set('platform', INTERNAL_PARAMS_PLATFORM);
      u.searchParams.set('clientType', 'ONE_ME');
      u.searchParams.set('appVersion', `sdk-${INTERNAL_PARAMS_SDK}`);
      u.searchParams.set('osVersion', DEFAULT_OS_VERSION);
      u.searchParams.set('device', DEFAULT_DEVICE);
      if (this.#role === 'originator') {
        u.searchParams.set('tgt', 'start');
      } else {
        u.searchParams.delete('tgt');
      }
      const built = u.toString();
      log('ws2 url generated:', built);
      return built;
    } catch {
      return endpoint;
    }
  }

  #ensureMediaCaptured() {
    if (!this.#mediaPromise) {
      this.#mediaPromise = this.#captureMedia(this.#wantVideo);
    }
    return this.#mediaPromise;
  }

  async #captureMedia(isVideo) {
    if (this.#destroyed) return;
    this.#mediaCaptured = true;
    if (this.#useStubs || get(callUseStubs)) {
      this.#syntheticAudio = createSyntheticAudioStream();
      this.#localStream = this.#syntheticAudio.stream;
      patchCallState({ localStream: this.#localStream });
    } else {
      try {
        let audioConstraint = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
        if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
          const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
          if (this.#destroyed) return;
          const physicalMic = devices.find(d => d.kind === 'audioinput' && !/virtual|audiorelay/i.test(d.label || ''));
          if (physicalMic?.deviceId) {
            audioConstraint = { ...audioConstraint, deviceId: { exact: physicalMic.deviceId } };
          }
        }
        try {
          this.#localStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
        } catch {
          this.#localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        }
        if (this.#destroyed) {
          this.#localStream?.getTracks().forEach(t => t.stop());
          this.#localStream = null;
          return;
        }
        patchCallState({ localStream: this.#localStream });
      } catch (e) {
        log('getUserMedia audio unavailable:', e?.name, e?.message);
        if (e?.name === 'NotAllowedError' || e?.name === 'PermissionDeniedError') {
          patchCallState({ muted: true, localStream: null });
        } else {
          try {
            this.#syntheticAudio = createSyntheticAudioStream();
            this.#localStream = this.#syntheticAudio.stream;
            patchCallState({ localStream: this.#localStream });
          } catch (err) {
            log('synthetic audio failed:', err);
            patchCallState({ muted: true, localStream: null });
          }
        }
      }
    }

    mediaPipeline.setSourceTracks(this.#cameraStream?.getVideoTracks()[0] || null, this.#localStream?.getAudioTracks()[0] || null);

    if (isVideo && !this.#destroyed) {
      try {
        await this.enableCamera(true);
      } catch (camErr) {
        log('[call:media] video capture failed, continuing audio-only:', camErr?.name || camErr);
        patchCallState({ videoOn: false, cameraLoading: false });
      }
    }
  }

  async #prepareIceConfig(rawIceServers) {
    const PeerConnection = getRTCPeerConnection();
    let iceServers = rawIceServers;
    let relayOnly = false;
    if (
      PeerConnection !== NativeRustPeerConnection &&
      typeof window !== 'undefined' &&
      (window.__TAURI_INTERNALS__ || window.__TAURI__) &&
      Array.isArray(iceServers) &&
      iceServers.length > 0
    ) {
      try {
        if (this.#turnRelayId != null) {
          const oldId = this.#turnRelayId;
          this.#turnRelayId = null;
          rawInvoke('turn_relay_stop', { id: oldId }).catch(() => {});
        }
        const normalized = iceServers.map((s) => ({
          urls: Array.isArray(s.urls) ? s.urls : (s.urls ? [String(s.urls)] : []),
          username: s.username ?? null,
          credential: s.credential ?? null,
        }));
        const res = await rawInvoke('turn_relay_start', { iceServers: normalized });
        if (this.#destroyed) {
          if (res?.id != null) {
            rawInvoke('turn_relay_stop', { id: res.id }).catch(() => {});
          }
          return { iceServers: rawIceServers, relayOnly: false };
        }
        if (res?.relayOnly) {
          iceServers = res.iceServers || [];
          relayOnly = true;
          this.#turnRelayId = res.id ?? null;
          log('[call:pc:turn-relay] started local TURN relay id=', this.#turnRelayId, 'servers=', iceServers);
        }
      } catch (e) {
        log('[call:pc:turn-relay] failed to start:', e);
      }
    }
    return { iceServers, relayOnly };
  }

  async #buildPeerConnection() {
    if (this.#pc) return this.#pc;
    if (this.#pcBuildPromise) return this.#pcBuildPromise;
    const PeerConnection = getRTCPeerConnection();
    if (!PeerConnection) {
      const err = new Error('WebRTC (RTCPeerConnection) не поддерживается в данном окружении');
      log(err.message);
      patchCallState({ errorText: err.message, connectionStatus: 'failed' });
      showAlert(err.message);
      throw err;
    }

    this.#pcBuildPromise = (async () => {
      try {
        const { iceServers, relayOnly } = await this.#prepareIceConfig(this.#iceServers);
        if (this.#destroyed) {
          throw new Error('Call session destroyed');
        }

    log(`[call:pc:create] instantiating RTCPeerConnection (${PeerConnection.name || 'Anonymous'}), iceServers:`, iceServers);
    const isVideo = get(activeCall).callType === 'video' || Boolean(this.#cameraStream);
    const useStubs = Boolean(get(activeCall).useStubs);
    const pcConfig = {
      iceServers,
      ...(relayOnly ? { iceTransportPolicy: 'relay' } : {}),
      sdpSemantics: 'unified-plan',
      bundlePolicy: 'balanced',
      rtcpMuxPolicy: 'require',
      encodedInsertableStreams: true,
      isAudio: true,
      isVideo,
      useStubs,
    };
    let pc;
    try {
      pc = new PeerConnection(pcConfig);
    } catch {
      delete pcConfig.encodedInsertableStreams;
      pc = new PeerConnection(pcConfig);
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        log('[call:ice:local-candidate]', e.candidate.candidate);
        this.#allLocalCandidates.push(e.candidate);
        const targetPeerId = this.#ws2PeerId || this.#contactPeerId;
        if (this.#topology !== 'SERVER' && targetPeerId && !this.#pendingOffer) {
          this.#voiceChannel?.send('transmit-data', {
            participantId: Number(targetPeerId),
            participantType: this.#peerType || 'USER',
            deviceIdx: this.#peerDeviceIdx ?? 0,
            data: {
              candidate: {
                candidate: e.candidate.candidate,
                sdpMid: e.candidate.sdpMid,
                sdpMLineIndex: e.candidate.sdpMLineIndex ?? 0,
              },
            },
            capabilities: WS2_CAPABILITIES,
          }).catch((err) => {
            log('[call:ice:transmit-error]', err?.message || err);
          });
        } else if (this.#topology !== 'SERVER') {
          this.#pendingLocalCandidates.push(e.candidate);
        }
      } else {
        log('[call:ice:gathering-complete]');
      }
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      log('[call:ice:state]', state);
      patchCallState({ connectionStatus: state });
      this.#checkActive(pc);
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      log('[call:pc:state]', state);
      patchCallState({ connectionStatus: state });
      this.#checkActive(pc);
    };

    if (typeof pc.addEventListener === 'function') {
      pc.addEventListener('firstvideoframe', () => {
        patchCallState({ peerVideoOn: true });
      });
    }

    pc.ontrack = (e) => {
      const track = e.track;
      log(`[call:media:track-recv] kind=${track.kind} id=${track.id} readyState=${track.readyState} enabled=${track.enabled} muted=${track.muted}`);
      track.onmute = () => {
        log(`[call:media:track-muted] ${track.kind} ${track.id}`);
      };
      track.onunmute = () => {
        log(`[call:media:track-unmuted] ${track.kind} ${track.id}`);
      };
      if (!this.#remoteStream) {
        this.#remoteStream = new MediaStream();
      }
      const existing = this.#remoteStream.getTracks().find(t => t.id === track.id || t.kind === track.kind);
      if (existing) {
        this.#remoteStream.removeTrack(existing);
      }
      this.#remoteStream.addTrack(track);

      track.onended = () => {
        log(`[call:media:track-ended] ${track.kind} ${track.id}`);
        if (this.#remoteStream) {
          this.#remoteStream.removeTrack(track);
          patchCallState({ remoteStream: new MediaStream(this.#remoteStream.getTracks()) });
        }
      };

      const unified = new MediaStream(this.#remoteStream.getTracks());
      patchCallState({ remoteStream: unified });

      const targetId = this.#resolveParticipantIdFromTrack(track.id) || this.#ws2PeerId || this.#contactPeerId;
      if (targetId) {
        let pStream = this.#participantStreams.get(String(targetId));
        if (!pStream) {
          pStream = new MediaStream();
          this.#participantStreams.set(String(targetId), pStream);
        }
        const ex = pStream.getTracks().find(t => t.id === track.id || t.kind === track.kind);
        if (ex) pStream.removeTrack(ex);
        pStream.addTrack(track);
        const streams = {
          ...get(activeCall).participantStreams,
          [String(targetId)]: new MediaStream(pStream.getTracks()),
        };
        patchCallState({ participantStreams: streams });
      }

      this.#encryption.applyToReceiver(e.receiver, track.kind || 'audio');
    };

    const processedAudio = mediaPipeline.getProcessedAudioTrack();
    const audioTracks = processedAudio ? [processedAudio] : (this.#localStream?.getAudioTracks() || []);
    if (audioTracks.length > 0) {
      for (const track of audioTracks) {
        const sender = pc.addTrack(track, this.#localStream);
        if (sender) this.#encryption.applyToSender(sender, 'audio');
      }
    } else {
      try {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
      } catch {}
    }

    const processedVideo = mediaPipeline.getProcessedVideoTrack();
    const camTracks = processedVideo ? [processedVideo] : (this.#cameraStream?.getVideoTracks() || []);
    const scrTracks = this.#screenStream?.getVideoTracks() || [];
    if (camTracks.length > 0 || scrTracks.length > 0) {
      for (const track of camTracks) {
        const sender = pc.addTrack(track, this.#cameraStream || this.#screenStream);
        if (sender) this.#encryption.applyToSender(sender, 'video');
      }
      for (const track of scrTracks) {
        const sender = pc.addTrack(track, this.#screenStream);
        if (sender) {
          this.#screenSender = sender;
          this.#encryption.applyToSender(sender, 'video');
        }
      }
    } else {
      try {
        pc.addTransceiver('video', { direction: 'recvonly' });
      } catch {}
    }

    const rtpSenderCls = (typeof window !== 'undefined' ? window.RTCRtpSender : null) || (typeof globalThis !== 'undefined' ? globalThis.RTCRtpSender : null);
    if (typeof rtpSenderCls?.getCapabilities === 'function') {
      try {
        const caps = rtpSenderCls.getCapabilities('video');
        if (caps?.codecs) {
          const vp8 = caps.codecs.filter(c => c.mimeType.toLowerCase() === 'video/vp8');
          const others = caps.codecs.filter(c => c.mimeType.toLowerCase() !== 'video/vp8');
          const preferred = [...vp8, ...others];
          const transceivers = typeof pc.getTransceivers === 'function' ? pc.getTransceivers() : [];
          for (const tc of transceivers) {
            if (tc.sender?.track?.kind === 'video' || tc.receiver?.track?.kind === 'video') {
              if (typeof tc.setCodecPreferences === 'function') {
                tc.setCodecPreferences(preferred);
              }
            }
          }
        }
      } catch {}
    }

    pc.ondatachannel = (e) => {
      if (e.channel) this.#setupDataChannel(e.channel);
    };

    if (this.#topology === 'SERVER') {
      try {
        const cmdDc = pc.createDataChannel('producerCommand', { ordered: true });
        this.#setupDataChannel(cmdDc);
      } catch {}
      try {
        const notifDc = pc.createDataChannel('producerNotification', { ordered: true });
        this.#setupDataChannel(notifDc);
      } catch {}
    } else if (this.#role === 'originator') {
      try {
        const ctrlDc = pc.createDataChannel('callControl', { ordered: true });
        this.#setupDataChannel(ctrlDc);
      } catch {}
    }

    if (this.#encryption.mode === CALL_MODE.SECURE && !(isLinuxClient && (this.#encryption.bypassEncrypt || this.#encryption.bypassDecrypt)) && typeof pc.setEncryptionKeys === 'function') {
      pc.setEncryptionKeys(this.#encryption.getExportedKeys()).catch(() => {});
    }

    if (typeof pc.attachVideoCanvas === 'function') {
      for (const canvas of this.#attachedCanvases) {
        pc.attachVideoCanvas(canvas);
      }
    }

    if (isLinuxClient) {
      const st = get(activeCall);
      if (st.videoOn && typeof pc.setCameraEnabled === 'function') {
        pc.setCameraEnabled(true).catch(() => {});
      }
    }

        this.#pc = pc;
        return pc;
      } finally {
        this.#pcBuildPromise = null;
      }
    })();
    return this.#pcBuildPromise;
  }

  #resolveParticipantIdFromTrack(trackId) {
    if (!trackId) return null;
    const patMatch = trackId.match(/^video-pat-(\d+)$/);
    if (patMatch) {
      const slot = parseInt(patMatch[1], 10);
      const mapped = this.#slotParticipants.get(slot);
      if (mapped && mapped !== String(this.#myCallUserId)) {
        return mapped;
      }
    }
    const match = trackId.match(/^(?:video-|audio-)?u?(\d+)/);
    if (match && match[1] !== String(this.#myCallUserId)) {
      return match[1];
    }
    return null;
  }

  #checkActive(pc) {
    const ice = pc.iceConnectionState;
    const conn = pc.connectionState;
    if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
      const cur = get(activeCall);
      // Do not mark an outgoing ringing call as ACTIVE on p2pRelay ICE connect;
      // wait for accepted-call (#onAcceptedCall) from the remote peer.
      if (cur.phase === CALL_PHASE.CONNECTING) {
        log('Call marked ACTIVE through transport connection state');
        this.#onCallActivated();
      }
    } else if (conn === 'failed' || ice === 'failed') {
      log('Transport connection failed, triggering ice restart');
      this.#attemptIceRestart();
    }
  }

  async #onConnection(msg) {
    if (this.#destroyed || _activeSession !== this) return;
    try {
      log('Processing ws2 connection message');
      const conversation = msg.conversation || {};
      this.#topology = conversation.topology || (get(activeCall).isGroup ? 'SERVER' : null);
      const convParams = msg.conversationParams || msg.params || msg.conversation?.conversationParams || msg.conversation?.params || {};
      const ice = this.#parseIceServers(convParams);
      if (ice.length) {
        this.#iceServers = ice;
        if (this.#pc && typeof this.#pc.setConfiguration === 'function') {
          try {
            const { iceServers, relayOnly } = await this.#prepareIceConfig(this.#iceServers);
            this.#pc.setConfiguration({
              iceServers,
              ...(relayOnly ? { iceTransportPolicy: 'relay' } : {}),
              sdpSemantics: 'unified-plan',
              bundlePolicy: 'balanced',
              rtcpMuxPolicy: 'require',
            });
          } catch (e) {
            log('setConfiguration error:', e);
          }
        }
      }

      const isGroup = get(activeCall).isGroup || this.#topology === 'SERVER';
      if (!this.#myCallUserId) {
        const msgPeerId = msg.peerId?.id ?? msg.peerId?.userId ?? (typeof msg.peerId === 'number' || typeof msg.peerId === 'string' ? msg.peerId : null);
        if (msgPeerId) {
          this.#myCallUserId = String(msgPeerId);
          patchCallState({ myCallUserId: this.#myCallUserId });
        }
      }
      const myId = String(this.#myCallUserId || '');

      if (Array.isArray(conversation.participants)) {
        const roster = conversation.participants
          .filter(p => {
            const pid = String(p.userId || p.id || '');
            return pid && pid !== myId;
          })
          .map(parseParticipant);
        patchCallState({ participants: roster, roomName: conversation.name || conversation.title || null });
        const remoteP = conversation.participants.find(p => {
          const pid = String(p.userId || p.id || '');
          return pid && pid !== myId;
        });
        if (remoteP) {
          this.#ws2PeerId = String(remoteP.userId || remoteP.id);
          if (Array.isArray(remoteP.responderTypes) && remoteP.responderTypes.length > 0) {
            this.#peerType = String(remoteP.responderTypes[0]);
          }
          if (Array.isArray(remoteP.responderDeviceIdxs) && remoteP.responderDeviceIdxs.length > 0) {
            this.#peerDeviceIdx = Number(remoteP.responderDeviceIdxs[0]);
          }
          patchCallState({
            peerVideoOn: Boolean(remoteP.mediaSettings?.isVideoEnabled),
            peerScreenOn: Boolean(remoteP.mediaSettings?.isScreenSharingEnabled),
          });
        }
      }

      if (!this.#ws2PeerId && this.#contactPeerId && String(this.#contactPeerId) !== myId) {
        this.#ws2PeerId = String(this.#contactPeerId);
      }

      patchCallState({ serverTopology: this.#topology });

      await this.#ensureMediaCaptured();
      if (this.#destroyed || _activeSession !== this) return;

      const pc = await this.#buildPeerConnection();
      if (this.#destroyed || _activeSession !== this) return;

      await this.#voiceChannel.send('accept-call', {
        mediaSettings: {
          isVideoEnabled: get(activeCall).videoOn,
          isAudioEnabled: !get(activeCall).muted,
          isScreenSharingEnabled: false,
          isAnimojiEnabled: false,
        },
      }).catch(() => {});

      if (this.#topology === 'SERVER' || isGroup) {
        patchCallState({ phase: CALL_PHASE.ACTIVE, startedAt: get(activeCall).startedAt || Date.now() });
        CallService._showOngoingNotification();

        await this.#voiceChannel.send('allocate-consumer', {
          capabilities: {
            maxH264Decoders: 10,
            producerNotificationDataChannelVersion: 7,
            producerCommandDataChannelVersion: 2,
            audioMix: true,
            consumerUpdate: true,
            onDemandTracks: true,
            singleSession: true,
            unifiedPlan: true,
            fastScreenShare: true,
            consumerFastScreenShareQualityOnDemand: true,
            red: true,
            videoTracksCount: 10,
            csrcAccessible: true,
          },
        });
        return;
      }

      const targetPeerId = this.#ws2PeerId || this.#contactPeerId;

      if (this.#role === 'originator' || this.#role === 'joiner') {
        if (this.#destroyed || _activeSession !== this) return;
        patchCallState({ phase: this.#role === 'originator' ? CALL_PHASE.OUTGOING : CALL_PHASE.ACTIVE });
        const offer = await pc.createOffer(OFFER_CONSTRAINTS);
        if (this.#destroyed || _activeSession !== this) return;
        await pc.setLocalDescription(offer);
        const localSdp = this.#applyTrackLabels(pc.localDescription?.sdp || offer.sdp);
        log(`[call:sdp:local-offer] role=${this.#role}`, localSdp);
        this.#extractAndApplyFingerprint(localSdp, true);
        if (targetPeerId && localSdp && localSdp.trim().startsWith('v=')) {
          this.#pendingOffer = false;
          await this.#voiceChannel.send('transmit-data', {
            participantId: Number(targetPeerId),
            participantType: this.#peerType || 'USER',
            deviceIdx: this.#peerDeviceIdx ?? 0,
            data: {
              sdp: { type: offer.type || 'offer', sdp: localSdp },
            },
            capabilities: WS2_CAPABILITIES,
          });
          await this.#flushPendingLocalCandidates();
        } else {
          this.#pendingOffer = true;
        }
      }
    } catch (err) {
      log('onConnection error:', err);
      patchCallState({ errorText: err?.message || String(err) });
    }
  }

  #extractSsrcs(sdp) {
    if (!sdp) return [];
    const set = new Set();
    const regex = /^a=ssrc:(\d+)/gm;
    let m;
    while ((m = regex.exec(sdp)) !== null) {
      if (m[1]) set.add(m[1]);
    }
    return Array.from(set);
  }

  async #onProducerUpdated(msg) {
    try {
      log('Processing producer-updated notification from SFU');
      if (msg.sessionId) {
        const prevSession = this.#sfuSessionId;
        this.#sfuSessionId = msg.sessionId;
        if (prevSession && prevSession !== msg.sessionId) {
          await this.#rebuildSfuPc();
        }
      }

      if (this.#topology === 'SERVER' && this.#pc && !this.#isSfuPc) {
        await this.#rebuildSfuPc();
      }

      const description = msg.description;
      let sdp = null;
      let type = 'offer';

      if (description && typeof description === 'object') {
        sdp = description.sdp || description.description;
        type = description.type || 'offer';
      } else if (typeof description === 'string') {
        sdp = description;
      } else if (msg.sdp) {
        sdp = msg.sdp;
      }

      if (!sdp || typeof sdp !== 'string' || !sdp.trim().startsWith('v=')) {
        log('producer-updated payload had no valid SDP description', msg);
        return;
      }

      const ssrcs = this.#extractSsrcs(sdp);
      this.#extractAndApplyFingerprint(sdp, false);

      let pc = await this.#buildPeerConnection();
      const cleanSdp = sanitizeSdpBundle(sdp);
      const SessionDesc = getRTCSessionDescription();
      const descObj = SessionDesc ? new SessionDesc({ type, sdp: cleanSdp }) : { type, sdp: cleanSdp };
      try {
        await pc.setRemoteDescription(descObj);
      } catch (descErr) {
        if (String(descErr).includes('order of m-lines') || String(descErr).includes('m-line') || String(descErr).includes('InvalidAccessError')) {
          log('Subsequent offer m-line order mismatch, rebuilding SFU peer connection');
          pc = await this.#rebuildSfuPc();
          await pc.setRemoteDescription(descObj);
        } else {
          throw descErr;
        }
      }
      await this.#prepareVideoSlot(pc, sdp);
      this.#remoteDescSet = true;
      await this.#flushCandidates();

      const candLines = sdp.split(/\r?\n/);
      let rMid = null;
      let rMLine = -1;
      const IceCand = getRTCIceCandidate();
      for (const line of candLines) {
        if (line.startsWith('m=')) {
          rMLine++;
          rMid = null;
        } else if (line.startsWith('a=mid:')) {
          rMid = line.substring(6).trim();
        } else if (line.startsWith('a=candidate:') && IceCand) {
          try {
            await pc.addIceCandidate(new IceCand({
              candidate: line.substring(2).trim(),
              sdpMid: rMid,
              sdpMLineIndex: rMLine >= 0 ? rMLine : 0,
            }));
          } catch {}
        }
      }

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await this.#gatherDone();

      const rawAnswerSdp = pc.localDescription?.sdp || answer.sdp || '';
      const embeddedSdp = this.#embedLocalCandidates(rawAnswerSdp);
      const answerSdp = this.#applyTrackLabels(embeddedSdp);
      this.#extractAndApplyFingerprint(answerSdp, true);
      if (get(activeCall).mode === CALL_MODE.SECURE && get(activeCall).secureStatus !== 'active') {
        this.enableSecureMode().catch(() => {});
      }
      log('Sending accept-producer response with answer SDP');

      await this.#voiceChannel.send('accept-producer', {
        description: answerSdp,
        ...(ssrcs.length > 0 ? { ssrcs } : {}),
        ...(this.#sfuSessionId ? { sessionId: this.#sfuSessionId } : {}),
      });
      this.#sendSfuDisplayLayout();
    } catch (err) {
      log('onProducerUpdated error:', err);
      patchCallState({ errorText: err?.message || String(err) });
    }
  }

  #onRemoteSignal(msg) {
    this.#signalQueue = this.#signalQueue.then(async () => {
      await this.#processRemoteSignal(msg);
    }).catch(err => {
      log('Signal queue error:', err);
    });
  }

  async #processRemoteSignal(msg) {
    if (this.#destroyed) return;
    try {
      const raw = msg.data;
      if (!raw) return;
      let signal;
      try {
        signal = typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch {
        return;
      }

      const rawPeerId = msg.participantId ?? msg.peerId?.id ?? msg.peerId?.userId ?? (typeof msg.peerId === 'number' || typeof msg.peerId === 'string' ? msg.peerId : null) ?? msg.userId;
      if (rawPeerId) {
        if (!this.#ws2PeerId) {
          this.#ws2PeerId = String(rawPeerId);
          this.#transmitPendingOffer();
        } else {
          this.#ws2PeerId = String(rawPeerId);
        }
      }
      if (msg.participantType) this.#peerType = String(msg.participantType);
      if (msg.deviceIdx != null) this.#peerDeviceIdx = Number(msg.deviceIdx);

      const sdpData = signal.sdp || (signal.type ? signal : null);

      await this.#ensureMediaCaptured();
      if (this.#destroyed) return;

      const pc = await this.#buildPeerConnection();
      if (!pc || this.#destroyed) return;

      if (sdpData && sdpData.type) {
        const type = sdpData.type;
        const sdp = sdpData.sdp || sdpData.description || '';
        if (!sdp || typeof sdp !== 'string' || !sdp.trim().startsWith('v=')) {
          log(`[call:sdp:invalid] remote type=${type}`);
          return;
        }
        log(`[call:sdp:remote-${type}]`, sdp);
        this.#extractAndApplyFingerprint(sdp, false);

        if (type === 'answer') {
          if (pc.signalingState !== 'have-local-offer') {
            log(`[call:sdp] Ignoring remote answer in signaling state: ${pc.signalingState}`);
            return;
          }
        }

        if (type === 'offer' && pc.signalingState === 'have-local-offer') {
          try {
            await pc.setLocalDescription({ type: 'rollback' });
          } catch {}
        }

        const SessionDesc = getRTCSessionDescription();
        const descObj = SessionDesc ? new SessionDesc({ type, sdp }) : { type, sdp };
        try {
          await pc.setRemoteDescription(descObj);
        } catch (err) {
          if (type === 'answer' && pc.signalingState === 'stable') {
            log('[call:sdp] Answer already applied, ignoring duplicate error');
            return;
          }
          throw err;
        }
        this.#remoteDescSet = true;
        await this.#flushCandidates();
        if (get(activeCall).mode === CALL_MODE.SECURE && get(activeCall).secureStatus !== 'active') {
          this.enableSecureMode().catch(() => {});
        }

        if (type === 'offer') {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          const localSdp = this.#applyTrackLabels(pc.localDescription?.sdp || answer.sdp);
          this.#extractAndApplyFingerprint(localSdp, true);
          const targetPeerId = this.#ws2PeerId || this.#contactPeerId;
          log('[call:sdp:local-answer]', localSdp);
          if (targetPeerId && localSdp && localSdp.trim().startsWith('v=')) {
            await this.#voiceChannel.send('transmit-data', {
              participantId: Number(targetPeerId),
              participantType: this.#peerType || 'USER',
              deviceIdx: this.#peerDeviceIdx ?? 0,
              data: {
                sdp: { type: 'answer', sdp: localSdp },
              },
              capabilities: WS2_CAPABILITIES,
            });
            await this.#flushPendingLocalCandidates();
          }
          stopCallAudio();
          this.#onCallActivated();
        } else if (type === 'answer') {
          const isRelayPreAnswer = Boolean(signal.sdp?.p2pRelay) || msg.peerId?.type === 'WEB_TRANSPORT';
          if (!isRelayPreAnswer && get(activeCall).phase !== CALL_PHASE.OUTGOING) {
            stopCallAudio();
            this.#onCallActivated();
          }
        }
      }

      const rawCandidates = Array.isArray(signal.candidates)
        ? signal.candidates
        : (signal.candidate ? [signal.candidate] : (signal.ice ? [signal.ice] : []));
      for (const item of rawCandidates) {
        if (!item) continue;
        const candidateStr = typeof item === 'string' ? item : (item.candidate || '');
        if (!candidateStr || typeof candidateStr !== 'string' || !candidateStr.trim()) continue;
        if (candidateStr.includes('e2ereq') || candidateStr.includes('e2erep')) continue;
        const sdpMid = item.sdpMid != null ? String(item.sdpMid) : undefined;
        const sdpMLineIndex = item.sdpMLineIndex != null ? Number(item.sdpMLineIndex) : undefined;
        log(`[call:ice:remote] ${candidateStr} (mid=${sdpMid}, mline=${sdpMLineIndex})`);
        const IceCand = getRTCIceCandidate();
        const candidateObj = IceCand
          ? new IceCand({ candidate: candidateStr, ...(sdpMid != null ? { sdpMid } : {}), ...(sdpMLineIndex != null ? { sdpMLineIndex } : {}) })
          : { candidate: candidateStr, sdpMid, sdpMLineIndex };
        if (this.#remoteDescSet) {
          try {
            await pc.addIceCandidate(candidateObj);
          } catch (candErr) {
            log('[call:ice:remote-error]', candErr?.message || candErr);
          }
        } else {
          this.#pendingCandidates.push(candidateObj);
        }
      }
    } catch (err) {
      log('onRemoteSignal error:', err);
    }
  }

  async #flushCandidates() {
    const pc = this.#pc;
    if (!pc || this.#pendingCandidates.length === 0) return;
    const list = [...this.#pendingCandidates];
    this.#pendingCandidates = [];
    log(`Flushing ${list.length} pending remote ICE candidates`);
    for (const c of list) {
      try {
        await pc.addIceCandidate(c);
        log('Flushed remote ICE candidate added successfully');
      } catch (candErr) {
        log('Failed to add flushed remote ICE candidate:', candErr?.message || candErr, c.candidate);
      }
    }
  }

  #gatherDone() {
    const pc = this.#pc;
    if (!pc) return Promise.resolve();
    if (pc.iceGatheringState === 'complete' || pc.connectionState === 'connected' || pc.iceConnectionState === 'connected') return Promise.resolve();
    return new Promise(resolve => {
      let done = false;
      let relayDebounceTimer = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (relayDebounceTimer) clearTimeout(relayDebounceTimer);
        pc.removeEventListener('icegatheringstatechange', checkGathering);
        pc.removeEventListener('icecandidate', checkCandidate);
        clearTimeout(timer);
        resolve();
      };
      const checkGathering = () => {
        if (pc.iceGatheringState === 'complete') finish();
      };
      const checkCandidate = (e) => {
        if (!e?.candidate) {
          finish();
        } else if (e.candidate.candidate && e.candidate.candidate.includes('typ relay')) {
          if (!relayDebounceTimer) {
            relayDebounceTimer = setTimeout(finish, 150);
          }
        }
      };
      pc.addEventListener('icegatheringstatechange', checkGathering);
      pc.addEventListener('icecandidate', checkCandidate);
      const timer = setTimeout(finish, 1000);
    });
  }

  #onPeerMedia(msg) {
    const ms = msg.mediaSettings || {};
    const pid = String(msg.participantId || '');
    const myId = String(this.#myCallUserId || '');
    if (pid && pid !== myId) {
      const isVideo = Boolean(ms.isVideoEnabled);
      const isScreen = Boolean(ms.isScreenSharingEnabled);
      patchCallState({
        peerVideoOn: isVideo,
        peerScreenOn: isScreen,
      });
      if (!isVideo && !isScreen && this.#pc && typeof this.#pc.stopRemoteVideo === 'function') {
        this.#pc.stopRemoteVideo();
      }
    }
    patchCallState({
      participants: get(activeCall).participants.map(p =>
        p.id === pid
          ? { ...p, muted: !ms.isAudioEnabled, videoOn: Boolean(ms.isVideoEnabled), screenOn: Boolean(ms.isScreenSharingEnabled) }
          : p
      ),
    });
    this.#sendSfuDisplayLayout();
  }

  #onParticipantJoined(msg) {
    const raw = msg.participant || msg;
    if (!raw) return;
    const p = parseParticipant(raw);
    const myId = String(this.#myCallUserId || '');
    if (!p.id || p.id === myId) return;
    log('Participant joined room:', p.name, p.id);
    const cur = get(activeCall).participants;
    if (cur.some(x => x.id === p.id)) {
      patchCallState({ participants: cur.map(x => x.id === p.id ? { ...x, ...p } : x) });
    } else {
      patchCallState({ participants: [...cur, p] });
    }
    if (!this.#ws2PeerId) {
      this.#ws2PeerId = p.id;
    }
    this.#transmitPendingOffer();
    this.#sendSfuDisplayLayout();
  }

  #onParticipantLeft(msg) {
    const id = String(msg.participantId || msg.userId || msg.id || '');
    if (!id) return;
    log('Participant left room:', id);
    const cur = get(activeCall).participants.filter(p => p.id !== id);
    patchCallState({
      participants: cur,
    });
    if (!get(activeCall).isGroup && (id === String(this.#ws2PeerId) || cur.length === 0)) {
      this.destroy();
    }
  }

  #onSessionState(msg) {
    const list = msg.participants || msg.sessionParticipants || [];
    if (!list.length) return;
    const myId = String(this.#myCallUserId || '');
    const roster = list
      .filter(p => String(p.userId || p.id) !== myId)
      .map(parseParticipant);
    patchCallState({ participants: roster });
    const peer = roster.find(p => p.id && p.id !== myId);
    if (!this.#ws2PeerId && peer) {
      this.#ws2PeerId = peer.id;
      this.#transmitPendingOffer();
    }
    this.#sendSfuDisplayLayout();
  }

  async #attemptIceRestart() {
    if (this.#destroyed || this.#iceRestarting || this.#topology === 'SERVER') return;
    const pc = this.#pc;
    if (!pc || pc.signalingState !== 'stable') return;
    this.#iceRestarting = true;
    try {
      log('Attempting ICE restart');
      const offer = await pc.createOffer({ ...OFFER_CONSTRAINTS, iceRestart: true });
      if (pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(offer);
      if (this.#topology !== 'SERVER' && this.#ws2PeerId) {
        await this.#voiceChannel?.send('transmit-data', {
          participantId: Number(this.#ws2PeerId),
          participantType: this.#peerType || 'USER',
          deviceIdx: this.#peerDeviceIdx ?? 0,
          data: {
            sdp: { type: offer.type || 'offer', sdp: pc.localDescription.sdp },
          },
          capabilities: WS2_CAPABILITIES,
        });
      }
    } catch (e) {
      log('ICE restart error:', e?.message || e);
    } finally {
      setTimeout(() => {
        this.#iceRestarting = false;
      }, 3000);
    }
  }

  #onChannelLost() {
    log('Voice channel disconnected');
    if (!this.#destroyed) {
      patchCallState({ connectionStatus: 'disconnected' });
    }
  }

  #normalizeIceUrl(url, scheme) {
    if (!url || typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('stun:') || trimmed.startsWith('turn:') || trimmed.startsWith('turns:')) {
      return trimmed;
    }
    return `${scheme}:${trimmed}`;
  }

  #parseIceServers(convParams) {
    if (!convParams || typeof convParams !== 'object') {
      return [...ICE_DEFAULTS];
    }
    const servers = [];

    const rawList = convParams.iceServers || convParams.stunServers;
    if (Array.isArray(rawList)) {
      for (const s of rawList) {
        if (s && (s.url || s.urls)) {
          servers.push({
            urls: s.urls || s.url,
            ...(s.username ? { username: s.username } : {}),
            ...(s.credential ? { credential: s.credential } : {}),
          });
        }
      }
    }

    const stunRaw = convParams.stun || convParams.stn;
    if (stunRaw) {
      if (typeof stunRaw === 'string') {
        const url = this.#normalizeIceUrl(stunRaw, 'stun');
        if (url) servers.push({ urls: url });
      } else if (Array.isArray(stunRaw)) {
        const urls = stunRaw.map(u => this.#normalizeIceUrl(u, 'stun')).filter(Boolean);
        if (urls.length) servers.push({ urls });
      } else if (typeof stunRaw === 'object' && (stunRaw.urls || stunRaw.url)) {
        const u = stunRaw.urls || stunRaw.url;
        const urls = Array.isArray(u) ? u.map(x => this.#normalizeIceUrl(x, 'stun')).filter(Boolean) : this.#normalizeIceUrl(u, 'stun');
        if (urls) servers.push({ urls });
      }
    }

    const turnRaw = convParams.turn || convParams.trn;
    const turnUser = convParams.turnUser || convParams.trnu || convParams.username || '';
    const turnPassword = convParams.turnPassword || convParams.trnp || convParams.credential || convParams.password || '';

    if (turnRaw) {
      if (typeof turnRaw === 'string') {
        const url = this.#normalizeIceUrl(turnRaw, 'turn');
        if (url) {
          const entry = { urls: url };
          if (turnUser) entry.username = turnUser;
          if (turnPassword) entry.credential = turnPassword;
          servers.push(entry);
        }
      } else if (Array.isArray(turnRaw)) {
        const urls = turnRaw.map(u => this.#normalizeIceUrl(u, 'turn')).filter(Boolean);
        if (urls.length) {
          const entry = { urls };
          if (turnUser) entry.username = turnUser;
          if (turnPassword) entry.credential = turnPassword;
          servers.push(entry);
        }
      } else if (typeof turnRaw === 'object') {
        const u = turnRaw.urls || turnRaw.url;
        if (u) {
          const urls = Array.isArray(u) ? u.map(x => this.#normalizeIceUrl(x, 'turn')).filter(Boolean) : this.#normalizeIceUrl(u, 'turn');
          const entry = { urls };
          const uName = turnRaw.username || turnUser;
          const uCred = turnRaw.credential || turnPassword;
          if (uName) entry.username = uName;
          if (uCred) entry.credential = uCred;
          servers.push(entry);
        }
      }
    }

    for (const def of ICE_DEFAULTS) {
      if (!servers.some(s => s.urls === def.urls || (Array.isArray(s.urls) && s.urls.includes(def.urls)))) {
        servers.push(def);
      }
    }

    return servers;
  }

  async toggleMute(muted) {
    const tracks = this.#localStream?.getAudioTracks() || [];
    for (const t of tracks) t.enabled = !muted;
    if (this.#pc && typeof this.#pc.setMute === 'function') {
      await this.#pc.setMute(muted);
    }
    patchCallState({ muted });
    await this.#voiceChannel?.send('change-media-settings', {
      mediaSettings: {
        isVideoEnabled: get(activeCall).videoOn,
        isAudioEnabled: !muted,
        isScreenSharingEnabled: get(activeCall).screenOn,
        isAnimojiEnabled: false,
      },
    }).catch(() => {});
  }

  async enableCamera(on) {
    if (this.#cameraToggling) return;
    this.#cameraToggling = true;
    try {
      if (isLinuxClient) {
        const useStubs = Boolean(this.#useStubs || get(callUseStubs));
        if (useStubs) {
          if (on) {
            if (!this.#syntheticVideo) {
              this.#syntheticVideo = createSyntheticVideoStream(this.#cameraFacing);
            }
            patchCallState({ videoOn: true, localCameraStream: this.#syntheticVideo.stream, cameraFacing: this.#cameraFacing, hasMultipleCameras: true, cameraLoading: false });
          } else {
            if (this.#syntheticVideo) {
              this.#syntheticVideo.stop();
              this.#syntheticVideo = null;
            }
            patchCallState({ videoOn: false, localCameraStream: null, cameraFacing: 'user', hasMultipleCameras: false, cameraLoading: false });
          }
        } else {
          let hasMultiple = true;
          if (navigator.mediaDevices?.enumerateDevices) {
            const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
            const vInputs = devs.filter(d => d.kind === 'videoinput');
            if (vInputs.length > 0) hasMultiple = vInputs.length > 1;
          }
          patchCallState({ videoOn: on, localCameraStream: null, cameraFacing: this.#cameraFacing, hasMultipleCameras: hasMultiple, cameraLoading: false });
        }
        if (this.#pc && typeof this.#pc.setCameraEnabled === 'function') {
          await this.#pc.setCameraEnabled(on);
        }
        if (this.#pc && this.#topology !== 'SERVER') {
          await this.#renegotiate();
        }
      } else if (on && !this.#cameraStream) {
        patchCallState({ videoOn: true, cameraLoading: true });
        if (this.#useStubs || get(callUseStubs)) {
          this.#syntheticVideo = createSyntheticVideoStream(this.#cameraFacing);
          this.#cameraStream = this.#syntheticVideo.stream;
        } else {
          try {
            const facingConstraint = { ideal: this.#cameraFacing || 'user' };
            try {
              this.#cameraStream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: facingConstraint, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
                audio: false,
              });
            } catch {
              try {
                this.#cameraStream = await navigator.mediaDevices.getUserMedia({
                  video: { facingMode: facingConstraint },
                  audio: false,
                });
              } catch {
                this.#cameraStream = await navigator.mediaDevices.getUserMedia({
                  video: true,
                  audio: false,
                });
              }
            }
          } catch (e) {
            log('[call:media] getUserMedia video failed:', e?.name, e?.message);
            if (e?.name === 'NotAllowedError' || e?.name === 'PermissionDeniedError') {
              showAlert('Доступ к камере отклонен');
              patchCallState({ videoOn: false, localCameraStream: null, cameraLoading: false });
              return;
            }
            try {
              this.#syntheticVideo = createSyntheticVideoStream(this.#cameraFacing);
              this.#cameraStream = this.#syntheticVideo.stream;
            } catch (err) {
              showAlert('Не удалось получить доступ к камере');
              patchCallState({ videoOn: false, localCameraStream: null, cameraLoading: false });
              return;
            }
          }
        }

        const isMobile = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
        mediaPipeline.setOutputProfile?.(
          isMobile
            ? { maxLongEdge: 640, maxShortEdge: 480, fps: 24 }
            : { maxLongEdge: 1280, maxShortEdge: 720, fps: 30 }
        );
        const rawVideoTrack = this.#cameraStream.getVideoTracks()[0];
        mediaPipeline.setSourceTracks(rawVideoTrack, this.#localStream?.getAudioTracks()[0] || null);
        const track = mediaPipeline.getProcessedVideoTrack() || rawVideoTrack;
        if (track && this.#pc) {
          const transceivers = typeof this.#pc.getTransceivers === 'function' ? this.#pc.getTransceivers() : [];
          const transceiver = transceivers.find(t => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video');
          let sender = transceiver?.sender;
          if (transceiver) {
            transceiver.direction = 'sendrecv';
          }
          if (!sender) {
            const senders = typeof this.#pc.getSenders === 'function' ? this.#pc.getSenders() : [];
            sender = senders.find(s => s.track?.kind === 'video');
          }
          if (!get(activeCall).screenOn) {
            if (sender) {
              await sender.replaceTrack(track);
              this.#encryption.applyToSender(sender, 'video');
            } else {
              const newSender = this.#pc.addTrack(track, this.#cameraStream);
              if (newSender) this.#encryption.applyToSender(newSender, 'video');
            }
            if (this.#topology !== 'SERVER') {
              await this.#renegotiate();
            }
          }
        }
        let hasMultiple = Boolean(this.#useStubs || get(callUseStubs));
        if (!hasMultiple && navigator.mediaDevices?.enumerateDevices) {
          const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
          const vInputs = devs.filter(d => d.kind === 'videoinput');
          hasMultiple = vInputs.length > 1 || /android|iphone|ipad|mobile/i.test(navigator.userAgent || '');
        } else if (/android|iphone|ipad|mobile/i.test(navigator.userAgent || '')) {
          hasMultiple = true;
        }
        patchCallState({ videoOn: true, localCameraStream: this.#cameraStream, cameraFacing: this.#cameraFacing, hasMultipleCameras: hasMultiple, cameraLoading: false });
      } else if (!on && this.#cameraStream) {
        this.#cameraFacing = 'user';
        patchCallState({ videoOn: false, localCameraStream: null, cameraFacing: 'user', hasMultipleCameras: false, cameraLoading: false });
        for (const t of this.#cameraStream.getTracks()) t.stop();
        if (this.#syntheticVideo) {
          this.#syntheticVideo.stop();
          this.#syntheticVideo = null;
        }
        this.#cameraStream = null;
        if (!get(activeCall).screenOn) {
          const transceivers = typeof this.#pc?.getTransceivers === 'function' ? this.#pc.getTransceivers() : [];
          const transceiver = transceivers.find(t => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video');
          if (transceiver) {
            transceiver.direction = 'recvonly';
            await transceiver.sender?.replaceTrack(null);
          } else {
            const senders = typeof this.#pc?.getSenders === 'function' ? this.#pc.getSenders() : [];
            const sender = senders.find(s => s.track?.kind === 'video');
            await sender?.replaceTrack(null);
          }
        }
        if (this.#topology !== 'SERVER' && this.#pc) {
          await this.#renegotiate();
        }
      }
      await this.#voiceChannel?.send('change-media-settings', {
        mediaSettings: {
          isVideoEnabled: on,
          isAudioEnabled: !get(activeCall).muted,
          isScreenSharingEnabled: get(activeCall).screenOn,
          isAnimojiEnabled: false,
        },
      }).catch(() => {});
      this.#sendSfuDisplayLayout();
    } finally {
      this.#cameraToggling = false;
    }
  }

  async switchCamera() {
    if (this.#cameraToggling) return;
    const isVideo = get(activeCall).videoOn;
    if (!isVideo && !this.#cameraStream) return;
    this.#cameraToggling = true;
    try {
      const useStubs = Boolean(this.#useStubs || get(callUseStubs));
      let newStream = null;
      let effectiveFacing = this.#cameraFacing === 'user' ? 'environment' : 'user';

      if (isLinuxClient && !useStubs && !this.#cameraStream) {
        this.#cameraFacing = effectiveFacing;
        patchCallState({
          cameraFacing: this.#cameraFacing,
          hasMultipleCameras: true,
        });
        return;
      }

      if (useStubs) {
        if (this.#syntheticVideo) {
          this.#syntheticVideo.stop();
        }
        this.#syntheticVideo = createSyntheticVideoStream(effectiveFacing);
        newStream = this.#syntheticVideo.stream;
      } else {
        const devices = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) || [];
        const videoInputs = devices.filter(d => d.kind === 'videoinput');
        const currentTrack = this.#cameraStream?.getVideoTracks()?.[0];
        const currentDeviceId = currentTrack?.getSettings?.()?.deviceId;

        let videoConstraint = { facingMode: { ideal: effectiveFacing } };
        let nextDev = null;
        if (videoInputs.length > 1 && currentDeviceId) {
          const idx = videoInputs.findIndex(d => d.deviceId === currentDeviceId);
          if (idx !== -1) {
            nextDev = videoInputs[(idx + 1) % videoInputs.length];
            if (nextDev?.deviceId) {
              videoConstraint = { deviceId: { exact: nextDev.deviceId } };
            }
          }
        }

        try {
          newStream = await navigator.mediaDevices.getUserMedia({
            video: { ...videoConstraint, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
            audio: false,
          });
        } catch {
          try {
            newStream = await navigator.mediaDevices.getUserMedia({
              video: videoConstraint,
              audio: false,
            });
          } catch {
            const oldTracks = this.#cameraStream?.getTracks() || [];
            for (const t of oldTracks) {
              try { t.stop(); } catch {}
            }
            newStream = await navigator.mediaDevices.getUserMedia({
              video: { facingMode: { ideal: effectiveFacing } },
              audio: false,
            });
          }
        }

        if (newStream) {
          const trackSettings = newStream.getVideoTracks()[0]?.getSettings?.();
          if (trackSettings?.facingMode) {
            effectiveFacing = trackSettings.facingMode;
          } else if (nextDev?.label) {
            if (/back|rear|environment/i.test(nextDev.label)) {
              effectiveFacing = 'environment';
            } else if (/front|user/i.test(nextDev.label)) {
              effectiveFacing = 'user';
            }
          }
        }
      }

      if (!newStream) return;

      if (!useStubs) {
        await waitForFirstFrame(newStream);
      }

      const oldStream = this.#cameraStream;
      this.#cameraStream = newStream;
      this.#cameraFacing = effectiveFacing;

      const isMobile = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
      mediaPipeline.setOutputProfile?.(
        isMobile
          ? { maxLongEdge: 640, maxShortEdge: 480, fps: 24 }
          : { maxLongEdge: 1280, maxShortEdge: 720, fps: 30 }
      );
      const rawVideoTrack = newStream.getVideoTracks()[0];
      mediaPipeline.setSourceTracks(rawVideoTrack, this.#localStream?.getAudioTracks()[0] || null);
      const track = mediaPipeline.getProcessedVideoTrack() || rawVideoTrack;

      if (track && this.#pc && !get(activeCall).screenOn) {
        const transceivers = typeof this.#pc.getTransceivers === 'function' ? this.#pc.getTransceivers() : [];
        const transceiver = transceivers.find(t => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video');
        let sender = transceiver?.sender;
        if (!sender) {
          const senders = typeof this.#pc.getSenders === 'function' ? this.#pc.getSenders() : [];
          sender = senders.find(s => s.track?.kind === 'video');
        }
        if (sender) {
          await sender.replaceTrack(track);
          this.#encryption.applyToSender(sender, 'video');
        }
      }

      if (oldStream && oldStream !== newStream) {
        for (const t of oldStream.getTracks()) {
          try { t.stop(); } catch {}
        }
      }

      patchCallState({
        cameraFacing: effectiveFacing,
        hasMultipleCameras: true,
        localCameraStream: newStream,
      });
    } catch (e) {
      log('[call:media] switchCamera failed:', e?.name, e?.message);
    } finally {
      this.#cameraToggling = false;
    }
  }

  async #renegotiate() {
    const targetPeerId = this.#ws2PeerId || this.#contactPeerId;
    if (!this.#pc || this.#topology === 'SERVER' || !targetPeerId || this.#pc.signalingState !== 'stable') return;
    try {
      const offer = await this.#pc.createOffer(OFFER_CONSTRAINTS);
      await this.#pc.setLocalDescription(offer);
      const localSdp = sanitizeSdpBundle(this.#applyTrackLabels(this.#pc.localDescription?.sdp || offer.sdp));
      this.#extractAndApplyFingerprint(localSdp, true);
      if (localSdp && localSdp.trim().startsWith('v=')) {
        log('[call:sdp:renegotiate-offer]', localSdp);
        await this.#voiceChannel?.send('transmit-data', {
          participantId: Number(targetPeerId),
          participantType: this.#peerType || 'USER',
          deviceIdx: this.#peerDeviceIdx ?? 0,
          data: {
            sdp: { type: offer.type || 'offer', sdp: localSdp },
          },
          capabilities: WS2_CAPABILITIES,
        });
        await this.#flushPendingLocalCandidates();
      }
    } catch (e) {
      log('[call:sdp:renegotiate-error]', e);
    }
  }

  async enableScreen(on) {
    if (this.#destroyed || isLinuxClient) return;
    if (on && !this.#screenStream) {
      try {
        let stream = null;
        const isAndroid = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
        if (!isAndroid) {
          if (!navigator.mediaDevices?.getDisplayMedia) {
            throw new Error('getDisplayMedia is not supported on this platform');
          }
          try {
            stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
          } catch (err) {
            if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') throw err;
            stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
          }
        } else {
          const captureInfo = await invoke('start_android_screen_capture');
          const port = captureInfo?.port;
          const width = captureInfo?.width || 720;
          const height = captureInfo?.height || 1280;
          if (!port) throw new Error('Не удалось запустить захват экрана');
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          let streaming = true;
          let decoding = false;
          let ws = null;
          stream = canvas.captureStream(15);
          const trk = stream.getVideoTracks()[0];
          if (typeof WebSocket !== 'undefined' && typeof createImageBitmap === 'function') {
            ws = new WebSocket(`ws://127.0.0.1:${port}/screen.ws`);
            ws.binaryType = 'blob';
            ws.onopen = () => log('[call:screen:ws] connected to local capture server on port', port);
            ws.onerror = (err) => log('[call:screen:ws] error:', err);
            ws.onclose = (ev) => log('[call:screen:ws] closed:', ev.code, ev.reason);
            ws.onmessage = async (event) => {
              if (!streaming || decoding || !(event.data instanceof Blob)) return;
              decoding = true;
              try {
                const bmp = await createImageBitmap(event.data);
                if (streaming) {
                  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
                  if (typeof trk?.requestFrame === 'function') trk.requestFrame();
                }
                bmp.close();
              } catch {} finally {
                decoding = false;
              }
            };
          }
          const origStop = trk.stop.bind(trk);
          const cleanupCapture = () => {
            streaming = false;
            if (ws) {
              try { ws.close(); } catch {}
              ws = null;
            }
            invoke('stop_android_screen_capture').catch(() => {});
          };
          trk.stop = () => {
            cleanupCapture();
            origStop();
          };
          this.#androidScreenCapture = {
            stream,
            cleanup: cleanupCapture,
          };
        }
        this.#screenStream = stream;
        this.#screenStream.getVideoTracks()[0].onended = () => this.enableScreen(false);
        const track = this.#screenStream.getVideoTracks()[0];
        if (this.#pc) {
          if (this.#screenSender) {
            await this.#screenSender.replaceTrack(track);
          } else {
            const camTrack = this.#cameraStream?.getVideoTracks()[0];
            const transceivers = typeof this.#pc.getTransceivers === 'function' ? this.#pc.getTransceivers() : [];
            const availableTc = transceivers.find(t =>
              (t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video') &&
              (!camTrack || t.sender?.track?.id !== camTrack.id) &&
              t.sender?.track == null
            );
            if (availableTc) {
              availableTc.direction = 'sendrecv';
              await availableTc.sender.replaceTrack(track);
              this.#screenSender = availableTc.sender;
            } else {
              const s = this.#pc.addTrack(track, this.#screenStream);
              this.#screenSender = s;
              if (this.#encryption.mode === CALL_MODE.SECURE) this.#encryption.applyToSender(s, 'video');
            }
          }
          if (this.#topology !== 'SERVER') {
            await this.#renegotiate();
          }
        }
        patchCallState({ screenOn: true, localScreenStream: this.#screenStream });
      } catch (e) {
        const errMsg = typeof e === 'string' ? e : (e?.message || e?.name || 'unknown error');
        log('[call:screen:error]', errMsg, e);
        if (e?.name !== 'NotAllowedError' && e?.name !== 'AbortError') {
          showAlert(`Демонстрация экрана недоступна: ${errMsg}`);
        }
        return;
      }
    } else if (!on && this.#screenStream) {
      if (this.#androidScreenCapture) {
        this.#androidScreenCapture.cleanup();
        this.#androidScreenCapture = null;
      }
      for (const t of this.#screenStream.getTracks()) t.stop();
      this.#screenStream = null;
      if (this.#screenSender) {
        const transceivers = typeof this.#pc?.getTransceivers === 'function' ? this.#pc.getTransceivers() : [];
        const tc = transceivers.find(t => t.sender === this.#screenSender);
        if (tc) {
          tc.direction = 'recvonly';
        }
        await this.#screenSender.replaceTrack(null).catch(() => {});
      }
      patchCallState({ screenOn: false, localScreenStream: null });
      if (this.#topology !== 'SERVER' && this.#pc) {
        await this.#renegotiate();
      }
    }
    await this.#voiceChannel?.send('change-media-settings', {
      mediaSettings: {
        isVideoEnabled: get(activeCall).videoOn,
        isAudioEnabled: !get(activeCall).muted,
        isScreenSharingEnabled: on,
        isAnimojiEnabled: false,
      },
    }).catch(() => {});
    this.#sendSfuDisplayLayout();
  }

  async hangup() {
    let reason = 'HUNGUP';
    if (this.#role === 'originator' && !this.#isActive) {
      reason = 'CANCELED';
    } else if (this.#role === 'responder' && !this.#isActive) {
      reason = 'REJECTED';
    }
    try {
      if (this.#voiceChannel && this.#voiceChannel.isOpen) {
        await Promise.race([
          this.#voiceChannel.send('hangup', { reason }),
          new Promise(r => setTimeout(r, 600)),
        ]);
      }
    } catch {
      try {
        this.#voiceChannel?.sendQuiet('hangup', { reason });
        await new Promise(r => setTimeout(r, 100));
      } catch {}
    }
    this.destroy();
  }

  async destroy(shouldResetUi = true) {
    if (this.#destroyed) return;
    this.#destroyed = true;
    log('MaxCallSession destroyed');
    if (shouldResetUi) {
      patchCallState({ phase: CALL_PHASE.ENDING });
    }
    stopCallAudio();
    CallService._cancelOngoingNotification();
    if (this.#unlistenScreenCaptureStopped) {
      try { this.#unlistenScreenCaptureStopped(); } catch {}
      this.#unlistenScreenCaptureStopped = null;
    }
    if (this.#androidScreenCapture) {
      try { this.#androidScreenCapture.cleanup(); } catch {}
      this.#androidScreenCapture = null;
    }
    invoke('stop_android_screen_capture').catch(() => {});
    if (this.#syntheticAudio) {
      try { this.#syntheticAudio.stop(); } catch {}
      this.#syntheticAudio = null;
    }
    if (this.#syntheticVideo) {
      try { this.#syntheticVideo.stop(); } catch {}
      this.#syntheticVideo = null;
    }
    for (const t of (this.#localStream?.getTracks() || [])) {
      try { t.stop(); } catch {}
    }
    for (const t of (this.#cameraStream?.getTracks() || [])) {
      try { t.stop(); } catch {}
    }
    this.#cameraStream = null;
    this.#cameraFacing = 'user';
    for (const t of (this.#screenStream?.getTracks() || [])) {
      try { t.stop(); } catch {}
    }
    this.#screenStream = null;
    this.#screenSender = null;
    if (this.#remoteStream) {
      for (const t of this.#remoteStream.getTracks()) {
        try { t.stop(); } catch {}
      }
      this.#remoteStream = null;
    }
    this.#participantStreams.clear();
    this.#attachedCanvases.clear();
    this.#signalQueue = Promise.resolve();
    try { mediaPipeline.clearOutputProfile?.(); } catch {}
    try { mediaPipeline.clearSourceTracks(); } catch {}
    try { this.#voiceChannel?.close(); } catch {}
    try { this.#sfuCommandChannel?.close(); } catch {}
    try { this.#sfuNotificationChannel?.close(); } catch {}
    if (this.#pc) {
      try { await this.#pc.close(); } catch {}
      this.#pc = null;
    }
    if (this.#turnRelayId != null) {
      const relayId = this.#turnRelayId;
      this.#turnRelayId = null;
      rawInvoke('turn_relay_stop', { id: relayId }).catch(() => {});
    }
    this.#isSfuPc = false;
    this.#voiceChannel = null;
    this.#sfuCommandChannel = null;
    this.#sfuNotificationChannel = null;
    invoke('cancel_call_notification').catch(() => {});
    if (shouldResetUi) {
      setTimeout(() => {
        if (_activeSession === this || !_activeSession) {
          resetCallState();
        }
      }, 320);
    }
  }

  attachVideoCanvas(canvas) {
    if (!canvas) return;
    this.#attachedCanvases.add(canvas);
    if (this.#pc && typeof this.#pc.attachVideoCanvas === 'function') {
      this.#pc.attachVideoCanvas(canvas);
    }
  }

  detachVideoCanvas(canvas) {
    if (!canvas) return;
    this.#attachedCanvases.delete(canvas);
    if (this.#pc && typeof this.#pc.detachVideoCanvas === 'function') {
      this.#pc.detachVideoCanvas(canvas);
    }
  }

  async setCallUseStubs(enabled) {
    this.#useStubs = enabled;
    if (!this.#pc) return;
    try {
      if (typeof this.#pc.setUseStubs === 'function') {
        await this.#pc.setUseStubs(enabled);
      }
      const senders = typeof this.#pc.getSenders === 'function' ? this.#pc.getSenders() : [];
      const audioSender = senders.find(s => s.track?.kind === 'audio');
      const videoSender = senders.find(s => s.track?.kind === 'video');

      if (enabled) {
        if (!this.#syntheticAudio) {
          this.#syntheticAudio = createSyntheticAudioStream();
        }
        const stubAudioTrack = this.#syntheticAudio.stream.getAudioTracks()[0];
        if (audioSender && stubAudioTrack) {
          await audioSender.replaceTrack(stubAudioTrack);
        }

        if (get(activeCall).videoOn) {
          if (!this.#syntheticVideo) {
            this.#syntheticVideo = createSyntheticVideoStream();
          }
          const stubVideoTrack = this.#syntheticVideo.stream.getVideoTracks()[0];
          if (videoSender && stubVideoTrack) {
            await videoSender.replaceTrack(stubVideoTrack);
          }
          patchCallState({ localCameraStream: this.#syntheticVideo.stream });
        }
      } else {
        if (this.#syntheticAudio) {
          this.#syntheticAudio.stop();
          this.#syntheticAudio = null;
        }
        if (this.#syntheticVideo) {
          this.#syntheticVideo.stop();
          this.#syntheticVideo = null;
        }
        const realAudioTrack = this.#localStream?.getAudioTracks()[0];
        if (audioSender && realAudioTrack) {
          await audioSender.replaceTrack(realAudioTrack);
        }
        if (get(activeCall).videoOn && this.#cameraStream) {
          const realVideoTrack = this.#cameraStream.getVideoTracks()[0];
          if (videoSender && realVideoTrack) {
            await videoSender.replaceTrack(realVideoTrack);
          }
          patchCallState({ localCameraStream: this.#cameraStream });
        } else if (isLinuxClient) {
          patchCallState({ localCameraStream: null });
        }
      }
    } catch (err) {
      log('setCallUseStubs error:', err);
    }
  }
}

let _activeSession = null;

function _closeMatchingChat(targetPeerId) {
  if (!targetPeerId) return;
  try {
    const curSession = get(Session);
    const opened = curSession?.openedChats || [];
    if (!opened.length) return;
    const account = get(currentUser);
    const myId = Number(account?.id || account || 0);
    const peerIdNum = Number(targetPeerId || 0);
    let xorChatId = null;
    if (myId && peerIdNum) {
      xorChatId = Number(BigInt(myId) ^ BigInt(peerIdNum));
    }
    for (const cid of opened) {
      const numCid = Number(cid);
      if (numCid === peerIdNum || (xorChatId && numCid === xorChatId)) {
        closeChat(cid);
      }
    }
  } catch {}
}

async function _buildInternalParams(deviceId = '') {
  let resolvedDeviceId = deviceId;
  if (!resolvedDeviceId) {
    try {
      const dev = await getDevice();
      resolvedDeviceId = dev?.deviceId || '';
    } catch {}
  }
  return JSON.stringify({
    platform: INTERNAL_PARAMS_PLATFORM,
    sdkVersion: INTERNAL_PARAMS_SDK,
    clientAppKey: CLIENT_APP_KEY,
    deviceId: resolvedDeviceId,
    protocolVersion: 5,
    onlyAdminCanRecord: false,
    waitForAdmin: false,
    capabilities: WS2_CAPABILITIES,
  });
}

function _genConversationId() {
  return ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c =>
    (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
  );
}

let _isStartingCall = false;
let _callAttemptSeq = 0;
let _cancelledAttemptSeq = 0;

export const CallService = {
  async placeAudioCall(peerId, peerName, peerAvatar, mode = CALL_MODE.PLAIN) {
    if (_isStartingCall) return;
    if (!peerId || Number(peerId) === Number(get(currentUser))) {
      showAlert('Нельзя позвонить самому себе');
      return;
    }
    const calleeU64 = Number(peerId);
    if (!calleeU64 || isNaN(calleeU64) || calleeU64 <= 0) {
      showAlert('Групповые звонки временно недоступны');
      return;
    }
    const attemptSeq = ++_callAttemptSeq;
    _isStartingCall = true;
    _closeMatchingChat(peerId);
    try {
      await this._endActive();
      if (_cancelledAttemptSeq >= attemptSeq) return;
      patchCallState({
        phase: CALL_PHASE.CONNECTING,
        callType: 'audio',
        mode,
        peerId,
        peerName,
        peerAvatar,
        errorText: null,
      });
      const convId = _genConversationId();
      const internalParams = await _buildInternalParams();
      if (_cancelledAttemptSeq >= attemptSeq) return;
      const resp = await invoke('begin_call', {
        calleeId: Number(peerId),
        isVideo: false,
        conversationId: convId,
        internalParams,
      });
      if (_cancelledAttemptSeq >= attemptSeq) return;
      log('begin_call response:', resp);
      const endpoint = this._extractEndpoint(resp);
      if (!endpoint) throw new Error('No ws2 endpoint in response');
      pauseCurrentMedia();
      startOutgoingRingback();
      const convParams = this._extractConvParams(resp);
      const session = new MaxCallSession();
      _activeSession = session;
      await session.begin({ endpoint, conversationId: convId, role: 'originator', isVideo: false, mode, peerId, convParams });
    } catch (e) {
      stopCallAudio();
      try { if (_activeSession) await _activeSession.hangup(); } catch {}
      _activeSession = null;
      if (_cancelledAttemptSeq < attemptSeq) {
        showAlert('Не удалось начать звонок: ' + (e?.message || e));
      }
      resetCallState();
    } finally {
      _isStartingCall = false;
    }
  },

  async placeVideoCall(peerId, peerName, peerAvatar, mode = CALL_MODE.PLAIN) {
    if (_isStartingCall) return;
    if (!peerId || Number(peerId) === Number(get(currentUser))) {
      showAlert('Нельзя позвонить самому себе');
      return;
    }
    const calleeU64 = Number(peerId);
    if (!calleeU64 || isNaN(calleeU64) || calleeU64 <= 0) {
      showAlert('Групповые видеозвонки временно недоступны');
      return;
    }
    const attemptSeq = ++_callAttemptSeq;
    _isStartingCall = true;
    _closeMatchingChat(peerId);
    try {
      await this._endActive();
      if (_cancelledAttemptSeq >= attemptSeq) return;
      patchCallState({
        phase: CALL_PHASE.CONNECTING,
        callType: 'video',
        mode,
        peerId,
        peerName,
        peerAvatar,
        errorText: null,
      });
      const convId = _genConversationId();
      const internalParams = await _buildInternalParams();
      if (_cancelledAttemptSeq >= attemptSeq) return;
      const resp = await invoke('begin_call', {
        calleeId: Number(peerId),
        isVideo: true,
        conversationId: convId,
        internalParams,
      });
      if (_cancelledAttemptSeq >= attemptSeq) return;
      log('begin_call response:', resp);
      const endpoint = this._extractEndpoint(resp);
      if (!endpoint) throw new Error('No ws2 endpoint in response');
      pauseCurrentMedia();
      startOutgoingRingback();
      const convParams = this._extractConvParams(resp);
      const session = new MaxCallSession();
      _activeSession = session;
      await session.begin({ endpoint, conversationId: convId, role: 'originator', isVideo: true, mode, peerId, convParams });
    } catch (e) {
      stopCallAudio();
      try { if (_activeSession) await _activeSession.hangup(); } catch {}
      _activeSession = null;
      if (_cancelledAttemptSeq < attemptSeq) {
        showAlert('Не удалось начать видеозвонок: ' + (e?.message || e));
      }
      resetCallState();
    } finally {
      _isStartingCall = false;
    }
  },

  async handleIncomingPush(pushData) {
    try {
      if (pushData?.type === 'CallFinished') {
        this.dismissIncomingCall();
        return;
      }
      const vcp = pushData.vcp || pushData.conversationParams;
      let convParams = {};
      if (vcp) {
        if (typeof vcp === 'object' && vcp !== null) {
          convParams = vcp;
        } else if (typeof vcp === 'string') {
          try {
            convParams = await invoke('decode_call_push', { blob: vcp });
          } catch (e) {
            log('vcp decode error:', e);
          }
        }
      }
      const conversationId = pushData.conversationId || pushData.vcId || pushData.conference_id || (convParams?.cid ? String(convParams.cid) : '');
      const callerId = pushData.callerId || pushData.suid || pushData.caller_id || (convParams?.from ? String(convParams.from) : '');
      let endpoint = convParams.endpoint || convParams.ws2url || pushData.endpoint;
      const wse = convParams.wse || convParams.wsEndpoint;
      if (!endpoint && wse) {
        try {
          const wseFull = (!wse.startsWith('ws://') && !wse.startsWith('wss://'))
            ? `wss://${wse}`
            : wse;
          const u = new URL(wseFull);
          const trnu = convParams.trnu || convParams.turnUser || '';
          const myCallId = trnu ? trnu.split(':').pop() : '';
          if (myCallId) u.searchParams.set('userId', myCallId);
          u.searchParams.set('conversationId', conversationId);
          const tkn = convParams.tkn || convParams.token;
          if (tkn) u.searchParams.set('token', tkn);
          u.searchParams.set('version', WS2_VERSION);
          u.searchParams.set('capabilities', WS2_CAPABILITIES);
          u.searchParams.set('platform', INTERNAL_PARAMS_PLATFORM);
          u.searchParams.set('clientType', 'ONE_ME');
          u.searchParams.set('appVersion', `sdk-${INTERNAL_PARAMS_SDK}`);
          u.searchParams.set('osVersion', DEFAULT_OS_VERSION);
          u.searchParams.set('device', DEFAULT_DEVICE);
          endpoint = u.toString();
        } catch (err) {
          log('failed to construct incoming endpoint:', err);
        }
      }
      if (!endpoint) { log('incoming call without endpoint'); return; }
      const contact = callerId ? await getContactDirect(callerId) : null;
      const peerName = contact?.displayName || contact?.name || pushData.userName || pushData.title || pushData.name || (callerId ? `User ${callerId}` : 'Входящий звонок');
      const peerAvatar = contact?.baseRawUrl || contact?.baseUrl || contact?.photo || null;
      const isVideo = Boolean(
        pushData.isVideo ||
        pushData.type === 'VIDEO' ||
        pushData.callType === 'VIDEO' ||
        pushData.iv === true ||
        pushData.iv === 'true' ||
        convParams.iv ||
        convParams.isVideo
      );
      const callType = isVideo ? 'video' : 'audio';
      patchCallState({
        phase: CALL_PHASE.INCOMING,
        callType,
        conversationId,
        peerId: callerId,
        peerName,
        peerAvatar,
      });
      this._pendingIncoming = { endpoint, conversationId, callerId, isVideo, convParams };
      const isMuted = (callerId && isChatMuted(callerId)) || (conversationId && isChatMuted(conversationId));
      if (!isMuted) {
        pauseCurrentMedia();
        startIncomingRingtone();
        showDesktopCallNotification({
          callerName: peerName,
          isVideo,
          avatar: peerAvatar,
          chatId: callerId || conversationId,
        });
      }
    } catch (e) {
      log('handleIncomingPush failed:', e);
    }
  },

  async acceptIncoming(mode = null) {
    if (_isStartingCall) return;
    _isStartingCall = true;
    stopCallAudio();
    invoke('cancel_call_notification').catch(() => {});
    cancelDesktopCallNotification().catch(() => {});
    const pending = this._pendingIncoming;
    if (!pending) {
      _isStartingCall = false;
      return;
    }
    this._pendingIncoming = null;
    _closeMatchingChat(pending.callerId);
    let session = null;
    try {
      await this._endActive();
      patchCallState({ phase: CALL_PHASE.CONNECTING, connectionStatus: 'connecting' });
      session = new MaxCallSession();
      _activeSession = session;
      await session.begin({
        endpoint: pending.endpoint,
        conversationId: pending.conversationId,
        role: 'responder',
        isVideo: pending.isVideo,
        mode,
        peerId: pending.callerId,
        convParams: pending.convParams,
      });
    } catch (e) {
      log('acceptIncoming failed:', e);
      try { if (session) await session.hangup(); } catch {}
      resetCallState();
      _activeSession = null;
    } finally {
      _isStartingCall = false;
    }
  },

  async _placeGroupCall(chatId, chatTitle, chatAvatar, isVideo, mode = CALL_MODE.PLAIN) {
    if (_isStartingCall) return;
    if (!chatId) {
      showAlert('Не удалось определить чат для звонка');
      return;
    }
    const existingJoinLink = getChat(chatId)?.getInfo?.()?.videoConversation?.joinLink;
    if (existingJoinLink) {
      return this.joinConferenceByLink(existingJoinLink, isVideo, mode);
    }
    _isStartingCall = true;
    try {
      await this._endActive();
      patchCallState({
        phase: CALL_PHASE.CONNECTING,
        callType: isVideo ? 'video' : 'audio',
        mode,
        isGroup: true,
        peerId: chatId,
        peerName: chatTitle || 'Групповой звонок',
        roomName: chatTitle || 'Групповой звонок',
        peerAvatar: chatAvatar || null,
        errorText: null,
      });
      const convId = _genConversationId();
      const internalParams = await _buildInternalParams();
      const resp = await invoke('begin_group_call', {
        chatId: Number(chatId),
        isVideo: Boolean(isVideo),
        conversationId: convId,
        internalParams,
      });
      log('begin_group_call response:', resp);
      if (resp?.error === 'already.exists') {
        const refreshed = await get(API)?.getChat?.(chatId).catch(() => null);
        const freshLink =
          refreshed?.chats?.[0]?.videoConversation?.joinLink ||
          refreshed?.videoConversation?.joinLink ||
          getChat(chatId)?.getInfo?.()?.videoConversation?.joinLink;
        if (freshLink) {
          _isStartingCall = false;
          return this.joinConferenceByLink(freshLink, isVideo, mode);
        }
      }
      const endpoint = this._extractEndpoint(resp);
      if (!endpoint) throw new Error('No ws2 endpoint in response');
      pauseCurrentMedia();
      startOutgoingRingback();
      const convParams = this._extractConvParams(resp);
      const session = new MaxCallSession();
      _activeSession = session;
      await session.begin({
        endpoint,
        conversationId: resp?.conversationId || convId,
        role: 'originator',
        isVideo: Boolean(isVideo),
        mode,
        peerId: null,
        convParams,
      });
    } catch (e) {
      stopCallAudio();
      try { if (_activeSession) await _activeSession.hangup(); } catch {}
      _activeSession = null;
      showAlert('Не удалось начать групповой звонок: ' + (e?.message || e));
      resetCallState();
    } finally {
      _isStartingCall = false;
    }
  },

  async placeGroupAudioCall(chatId, chatTitle, chatAvatar, mode = CALL_MODE.PLAIN) {
    return this._placeGroupCall(chatId, chatTitle, chatAvatar, false, mode);
  },

  async placeGroupVideoCall(chatId, chatTitle, chatAvatar, mode = CALL_MODE.PLAIN) {
    return this._placeGroupCall(chatId, chatTitle, chatAvatar, true, mode);
  },

  declineIncoming(extraData = null) {
    stopCallAudio();
    playRejectionTone();
    invoke('cancel_call_notification').catch(() => {});
    cancelDesktopCallNotification().catch(() => {});
    this._cancelOngoingNotification();
    const pending = this._pendingIncoming;
    const vcp = extraData?.vcp || (typeof pending?.convParams === 'string' ? pending.convParams : null) || pending?.convParams?.vcp;
    const endpoint = pending?.endpoint || extraData?.endpoint;
    const conversationId = extraData?.conversationId || pending?.conversationId || get(activeCall).conversationId || null;

    if (vcp || endpoint || conversationId) {
      invoke('reject_call', {
        vcp: vcp ? String(vcp) : null,
        endpoint: endpoint ? String(endpoint) : null,
        conversationId: conversationId ? String(conversationId) : null,
      }).catch(() => {});
    }

    if (endpoint) {
      try {
        const ch = new VoiceChannel();
        ch.connect(endpoint).then(async () => {
          try {
            await Promise.race([
              ch.send('hangup', { reason: 'REJECTED' }),
              new Promise(r => setTimeout(r, 600)),
            ]);
          } catch {
            ch.sendQuiet('hangup', { reason: 'REJECTED' });
          }
          ch.close();
        }).catch(() => {});
      } catch {}
    }
    if (_activeSession) {
      _activeSession.hangup().catch(() => {});
    }
    this._pendingIncoming = null;
    this._endActive();
    patchCallState({ phase: CALL_PHASE.ENDING });
    setTimeout(() => {
      resetCallState();
    }, 320);
  },

  dismissIncomingCall() {
    stopCallAudio();
    invoke('cancel_call_notification').catch(() => {});
    cancelDesktopCallNotification().catch(() => {});
    this._cancelOngoingNotification();
    this._pendingIncoming = null;
    this._endActive();
    resetCallState();
  },

  async hangup() {
    _cancelledAttemptSeq = _callAttemptSeq;
    const seqSnapshot = _callAttemptSeq;
    stopCallAudio();
    invoke('cancel_call_notification').catch(() => {});
    cancelDesktopCallNotification().catch(() => {});
    this._cancelOngoingNotification();
    this._pendingIncoming = null;
    const session = _activeSession;
    _activeSession = null;
    patchCallState({ phase: CALL_PHASE.ENDING });
    if (session) {
      try {
        await session.hangup();
      } catch {
        session.destroy();
      }
    } else {
      setTimeout(() => {
        if (_callAttemptSeq === seqSnapshot && !_activeSession) {
          resetCallState();
        }
      }, 320);
    }
  },

  async toggleMute() {
    const state = get(activeCall);
    await _activeSession?.toggleMute(!state.muted);
  },

  async toggleVideo() {
    const state = get(activeCall);
    await _activeSession?.enableCamera(!state.videoOn);
  },

  async switchCamera() {
    await _activeSession?.switchCamera();
  },

  async flipCamera() {
    await _activeSession?.switchCamera();
  },

  async createConferenceRoom() {
    const convId = _genConversationId();
    await invoke('open_conference', { conversationId: convId });
    let link = `https://max.ru/joincall/${convId}`;
    try {
      const resp = await invoke('make_call_invite_link', { conversationId: convId });
      log('invite link response:', resp);
      if (resp?.link || resp?.joinLink) {
        link = resp.link || resp.joinLink;
      }
    } catch {}
    return { conversationId: convId, link };
  },

  async joinConferenceByLink(joinLink, isVideo = false, mode = CALL_MODE.PLAIN) {
    if (_isStartingCall) return;
    _isStartingCall = true;
    try {
      await this._endActive();
      patchCallState({
        phase: CALL_PHASE.ACTIVE,
        callType: isVideo ? 'video' : 'audio',
        mode,
        peerName: 'Групповой звонок',
        isGroup: true,
        startedAt: Date.now(),
        errorText: null,
        connectionStatus: 'connecting',
      });
      this._showOngoingNotification();
      let token = joinLink.trim();
      if (token.includes('/')) {
        token = token.split('/').pop();
      }
      const internalParams = await _buildInternalParams();
      const resp = await invoke('enter_call_by_link', {
        joinLink: token,
        isVideo: Boolean(isVideo),
        internalParams,
      });
      log('enter_call_by_link response:', resp);
      const endpoint = this._extractEndpoint(resp);
      if (!endpoint) throw new Error('No ws2 endpoint in response');
      const convId = resp?.conversationId || token;
      const convParams = this._extractConvParams(resp);
      const session = new MaxCallSession();
      _activeSession = session;
      await session.begin({ endpoint, conversationId: convId, role: 'joiner', isVideo, mode, peerId: null, convParams });
    } catch (e) {
      showAlert('Не удалось присоединиться: ' + (e?.message || e));
      patchCallState({ errorText: String(e?.message || e) });
      try { if (_activeSession) await _activeSession.hangup(); } catch {}
      _activeSession = null;
      resetCallState();
    } finally {
      _isStartingCall = false;
    }
  },

  async deleteCallHistory(historyIds) {
    try {
      await invoke('erase_call_records', { historyIds: historyIds.map(Number) });
    } catch (e) {
      showAlert('Ошибка при удалении: ' + (e?.message || e));
    }
  },

  async toggleScreen() {
    const state = get(activeCall);
    await _activeSession?.enableScreen(!state.screenOn);
  },

  async disableSecureMode() {
    if (_activeSession) {
      await _activeSession.disableSecureMode();
    } else {
      patchCallState({
        mode: CALL_MODE.PLAIN,
        secureStatus: 'plain',
        secureKeyFingerprint: null,
        incomingSecureRequest: null,
      });
    }
  },

  async toggleSecure() {
    const cur = get(activeCall);
    if (cur.mode === CALL_MODE.SECURE && (cur.secureStatus === 'active' || cur.secureStatus === 'pending')) {
      await this.disableSecureMode();
      return;
    }
    if (_activeSession) {
      await _activeSession.enableSecureMode();
    }
  },

  async acceptSecureRequest() {
    const req = get(activeCall).incomingSecureRequest;
    if (_activeSession) {
      await _activeSession.acceptSecureRequest(req);
    }
  },

  denySecureRequest() {
    const targetReq = get(activeCall).incomingSecureRequest;
    if (targetReq?.chatId) {
      dismissRequest(targetReq.chatId, targetReq.messageId, targetReq.handshakeData);
    }
    if (_activeSession) {
      _activeSession.denySecureRequest();
    } else {
      patchCallState({ incomingSecureRequest: null });
    }
  },

  handleIncomingChatHandshake(req) {
    if (!_activeSession) return;
    const cur = get(activeCall);
    if (cur.phase !== CALL_PHASE.ACTIVE && cur.phase !== CALL_PHASE.CONNECTING) return;
    patchCallState({ incomingSecureRequest: req });
  },

  async handleIncomingChatAccept(fingerprint, handshakeData = null, chatId = null) {
    if (!_activeSession) return;
    const cur = get(activeCall);
    if (cur.phase !== CALL_PHASE.ACTIVE && cur.phase !== CALL_PHASE.CONNECTING) return;
    await _activeSession.handleAcceptFromPeer({ fingerprint, handshakeData, chatId });
  },

  async syncChatSessionToActiveCall(chatId) {
    if (!_activeSession) return;
    const cur = get(activeCall);
    if (cur.phase !== CALL_PHASE.ACTIVE && cur.phase !== CALL_PHASE.CONNECTING) return;
    await _activeSession.syncFromChat(chatId);
  },

  setBypassDecrypt(bypass) {
    if (_activeSession) {
      _activeSession.setBypassDecrypt(bypass);
    }
  },

  _showOngoingNotification() {
    const cur = get(activeCall);
    const peerId = Number(cur.peerId || 0);
    const peerName = cur.peerName || 'Собеседник';
    const startTime = Number(cur.startedAt || Date.now());
    getCurrentAccount().then(acc => {
      const accountId = Number(acc?.id || 0);
      invoke('show_ongoing_call_notification', {
        peerId,
        peerName,
        startTime,
        startTimeMs: startTime,
        start_time: startTime,
        account: accountId,
      }).catch((e) => {
        log('show_ongoing_call_notification error:', e);
      });
    }).catch(() => {});
  },

  _cancelOngoingNotification() {
    invoke('cancel_ongoing_call_notification').catch(() => {});
  },

  async _endActive() {
    this._cancelOngoingNotification();
    if (_activeSession) {
      const s = _activeSession;
      _activeSession = null;
      await s.destroy(false);
    }
  },

  _extractEndpoint(resp) {
    if (!resp) return null;
    let endpoint = resp.endpoint || null;
    const raw = resp.internalCallerParams || resp.internalParams || resp.callerParams;
    if (raw) {
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed.endpoint) endpoint = parsed.endpoint;
        const uid = parsed.id?.internal != null ? parsed.id.internal : parsed.id;
        if (endpoint && uid != null) {
          const u = new URL(endpoint);
          if (!u.searchParams.has('userId')) {
            u.searchParams.set('userId', String(uid));
            endpoint = u.toString();
          }
        }
      } catch {}
    }
    return endpoint;
  },

  _extractConvParams(resp) {
    if (!resp) return null;
    if (resp.conversationParams && typeof resp.conversationParams === 'object') return resp.conversationParams;
    const raw = resp.internalCallerParams || resp.internalParams || resp.callerParams || resp.conversationParams;
    if (raw) {
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed?.conversationParams) return parsed.conversationParams;
        return parsed;
      } catch {}
    }
    return null;
  },

  getActiveSession() { return _activeSession; },
  async sendE2eHandshakePacket(packetBase64, chatId) {
    return _activeSession ? _activeSession.sendE2eHandshakePacket(packetBase64, chatId) : false;
  },
  attachVideoCanvas(canvas) {
    _activeSession?.attachVideoCanvas(canvas);
  },
  detachVideoCanvas(canvas) {
    _activeSession?.detachVideoCanvas(canvas);
  },
  setCallUseStubs(enabled) {
    _activeSession?.setCallUseStubs(enabled);
  },
  setBypassEncrypt(bypass) {
    _activeSession?.setBypassEncrypt(bypass);
  },
  setBypassDecrypt(bypass) {
    _activeSession?.setBypassDecrypt(bypass);
  },
  markCallE2eDisabled,
  clearCallE2eDisabled,
  isCallE2eDisabled,
};
