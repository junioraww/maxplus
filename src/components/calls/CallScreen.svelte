<script>
  import { onDestroy, onMount, setContext, tick } from 'svelte';
  import { fly, fade, scale } from 'svelte/transition';
  import { cubicOut, cubicInOut } from 'svelte/easing';
  import { get } from 'svelte/store';

  import { activeCall, patchCallState, resetCallState, CALL_PHASE, CALL_MODE, callUseStubs, setCallUseStubs } from '$lib/stores/calls';
  import { currentUserDetails } from '$lib/stores/api';
  import { CallService } from '$lib/services/CallService';
  import { callRecorder, callRecordSettings } from '$lib/services/callRecorder';
  import ParticipantGrid from '$components/calls/ParticipantGrid.svelte';
  import Avatar from '$components/main/Avatar.svelte';
  import { getMountStore } from "$lib/plugins/mount-registry";
  import PluginMountSlot from "$components/plugins/PluginMountSlot.svelte";

  export let setBackHandler = null;
  export const close = null;

  setContext('mediaOverlayActive', true);

  const pluginCallActions = getMountStore('call:action');
  const pluginCallPanels = getMountStore('call:panel');
  const pluginCallVideoOverlays = getMountStore('call:video-overlay');

  function srcObject(node, stream) {
    node.srcObject = stream || null;
    if (stream) {
      node.play().catch(() => {});
    }
    return {
      update(newStream) {
        if (node.srcObject !== newStream) {
          node.srcObject = newStream || null;
          if (newStream) {
            node.play().catch(() => {});
          }
        }
      },
      destroy() {
        node.srcObject = null;
      }
    };
  }

  let phase, callType, mode, peerName, peerAvatar, muted, videoOn, screenOn, speakerOn, isGroup, roomName;
  let remoteStream, localCameraStream, localScreenStream;
  let startedAt, secureKeyFingerprint, secureStatus, incomingSecureRequest;
  let errorText, connectionStatus, serverTopology, conversationId, cameraLoading, peerVideoOn, peerScreenOn;
  let cameraFacing = 'user';
  let hasMultipleCameras = false;
  let showDebug = false;

  let lastCallInfo = {};
  $: if ($activeCall.phase !== CALL_PHASE.IDLE && ($activeCall.peerName || $activeCall.peerId || $activeCall.roomName)) {
    lastCallInfo = {
      callType: $activeCall.callType,
      peerId: $activeCall.peerId,
      peerName: $activeCall.peerName,
      peerAvatar: $activeCall.peerAvatar,
      isGroup: $activeCall.isGroup,
      roomName: $activeCall.roomName,
    };
  }
  $: effectiveCall = $activeCall.phase === CALL_PHASE.IDLE ? { ...$activeCall, ...lastCallInfo } : $activeCall;

  $: ({
    phase, mode,
    muted, videoOn, screenOn, speakerOn,
    remoteStream, localCameraStream, localScreenStream,
    startedAt, secureKeyFingerprint, secureStatus, incomingSecureRequest,
    errorText, connectionStatus, serverTopology, conversationId, cameraLoading,
    peerVideoOn, peerScreenOn, cameraFacing, hasMultipleCameras,
  } = $activeCall);
  $: ({ callType, peerName, peerAvatar, isGroup, roomName } = effectiveCall);

  let remoteAudioEl;
  let elapsed = 0;
  let elapsedTimer;
  let controlsVisible = true;
  let hideTimer;
  let pipX = null;
  let pipY = null;
  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let pipStartX = 0;
  let pipStartY = 0;
  let dragDistance = 0;
  let dragStartTime = 0;

  $: isRinging = phase === CALL_PHASE.INCOMING || phase === CALL_PHASE.OUTGOING;
  $: isActive = phase === CALL_PHASE.ACTIVE;
  $: isConnecting = phase === CALL_PHASE.CONNECTING;

  import { platform } from '@tauri-apps/plugin-os';
  import { mediaPipeline } from '$lib/services/MediaPipelineHost';

  let pipelineStream = mediaPipeline.getProcessedVideoStream();

  onMount(() => {
    const unsub = mediaPipeline.addTrackChangeListener?.(() => {
      pipelineStream = mediaPipeline.getProcessedVideoStream();
    });
    return () => {
      if (unsub) unsub();
    };
  });

  let isLinux = false;
  try {
    isLinux = platform() === 'linux';
  } catch {
    isLinux = typeof navigator !== 'undefined' && /linux/i.test(navigator.userAgent || navigator.platform || '') && !/android/i.test(navigator.userAgent || '');
  }

  $: isSwapped = Boolean($activeCall.swapped);
  $: hasRemoteVideo = Boolean(
    (peerVideoOn || peerScreenOn) &&
    ((remoteStream &&
      remoteStream.getVideoTracks &&
      remoteStream.getVideoTracks().some(t => t.readyState === 'live' && t.enabled)) || isLinux)
  );
  $: effectiveCameraStream = pipelineStream || localCameraStream;
  $: hasLocalVideo = Boolean((videoOn || screenOn || cameraLoading) && (effectiveCameraStream || localScreenStream || cameraLoading));
  $: localEffectiveStream = screenOn ? localScreenStream : effectiveCameraStream;
  $: isGroupCall = Boolean(isGroup || ($activeCall.participants && $activeCall.participants.length > 1));
  $: showVideo = (hasLocalVideo || hasRemoteVideo) && isActive;
  $: mainVideoActive = isActive && (!isSwapped ? (hasRemoteVideo || (screenOn && localScreenStream)) : hasLocalVideo);
  $: showPip = !isGroupCall && isActive && (hasRemoteVideo ? hasLocalVideo : (screenOn ? (videoOn && Boolean(effectiveCameraStream)) : hasLocalVideo));
  $: isSecure = mode === CALL_MODE.SECURE && secureStatus === 'active' && isActive;
  $: canEncrypt = !isGroupCall && isActive && elapsed > 0;

  $: if (remoteAudioEl && remoteStream) {
    if (remoteAudioEl.srcObject !== remoteStream) {
      remoteAudioEl.srcObject = remoteStream;
      remoteAudioEl.play().catch(() => {});
    }
  }

  $: if (isActive) {
    if (!startedAt) {
      patchCallState({ startedAt: Date.now() });
    }
    if (!elapsedTimer) {
      elapsedTimer = setInterval(() => {
        const start = get(activeCall).startedAt || Date.now();
        const diff = Math.floor((Date.now() - start) / 1000);
        elapsed = diff > 0 && diff < 86400 * 365 ? diff : 0;
      }, 1000);
    }
  }

  function formatDuration(s) {
    if (!s || s <= 0 || !Number.isFinite(s) || s > 86400 * 365) return '00:00';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h) return `${h}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
    return `${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
  }

  function touchControls() {
    controlsVisible = true;
    clearTimeout(hideTimer);
    if (showVideo) {
      hideTimer = setTimeout(() => { controlsVisible = false; }, 4000);
    }
  }

  async function onAccept() {
    await CallService.acceptIncoming();
  }

  async function onDecline(e) {
    if (e) {
      e.stopPropagation();
      e.preventDefault();
    }
    try {
      CallService.declineIncoming();
    } catch {}
  }

  async function onHangup(e) {
    if (e) {
      e.stopPropagation();
      e.preventDefault();
    }
    const currentPeer = peerName || roomName || 'call';
    const wasRecording = callRecorder.isRecording;
    try {
      await CallService.hangup();
    } catch {}
    if (wasRecording) {
      callRecorder.stop(currentPeer);
    }
  }

  let audioContext = null;
  let micAnalyser = null;
  let remoteAnalyser = null;
  let micLevelTimer = null;
  let isLocalSpeaking = false;
  let isRemoteSpeaking = false;

  function updateAudioAnalysers() {
    try {
      const AudioCtx = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
      if (!AudioCtx) return;
      if (!audioContext || audioContext.state === 'closed') {
        audioContext = new AudioCtx();
      }
      if (audioContext.state === 'suspended') {
        audioContext.resume().catch(() => {});
      }

      const localSourceStream = screenOn ? localScreenStream : localCameraStream;
      if (localSourceStream && localSourceStream.getAudioTracks && localSourceStream.getAudioTracks().length > 0 && !micAnalyser) {
        try {
          const micSource = audioContext.createMediaStreamSource(localSourceStream);
          micAnalyser = audioContext.createAnalyser();
          micAnalyser.fftSize = 256;
          micSource.connect(micAnalyser);
        } catch {}
      }

      if (remoteStream && remoteStream.getAudioTracks && remoteStream.getAudioTracks().length > 0 && !remoteAnalyser) {
        try {
          const remSource = audioContext.createMediaStreamSource(remoteStream);
          remoteAnalyser = audioContext.createAnalyser();
          remoteAnalyser.fftSize = 256;
          remSource.connect(remoteAnalyser);
        } catch {}
      }

      if (!micLevelTimer) {
        const pcmBuf = new Uint8Array(256);
        micLevelTimer = setInterval(() => {
          if (micAnalyser && !muted) {
            micAnalyser.getByteTimeDomainData(pcmBuf);
            let sum = 0;
            for (let i = 0; i < 256; i++) {
              const val = (pcmBuf[i] - 128) / 128;
              sum += val * val;
            }
            isLocalSpeaking = Math.sqrt(sum / 256) > 0.035;
          } else {
            isLocalSpeaking = false;
          }

          if (remoteAnalyser) {
            remoteAnalyser.getByteTimeDomainData(pcmBuf);
            let sum = 0;
            for (let i = 0; i < 256; i++) {
              const val = (pcmBuf[i] - 128) / 128;
              sum += val * val;
            }
            isRemoteSpeaking = Math.sqrt(sum / 256) > 0.035;
          } else {
            isRemoteSpeaking = false;
          }
        }, 60);
      }
    } catch {}
  }

  $: if (isActive) {
    updateAudioAnalysers();
  }

  $: selfAvatarUrl = $currentUserDetails?.baseRawUrl || $currentUserDetails?.baseUrl || $currentUserDetails?.photo || null;

  function buildCompositorParticipants() {
    const list = [];
    const selfName = $currentUserDetails?.names?.[0]?.firstName
      ? `${$currentUserDetails.names[0].firstName} ${$currentUserDetails.names[0].lastName || ''}`.trim()
      : ($currentUserDetails?.name || 'Вы');

    const selfStream = screenOn ? localScreenStream : localCameraStream;
    list.push({
      id: $activeCall.myCallUserId || 'self',
      name: `${selfName} (Вы)`,
      avatar: selfAvatarUrl,
      hasVideo: Boolean((videoOn || screenOn) && selfStream),
      stream: selfStream,
      canvasElement: null,
      isMuted: muted,
      isSpeaking: isLocalSpeaking,
    });

    if (!isGroupCall) {
      const remoteCanvas = isLinux && typeof document !== 'undefined'
        ? document.querySelector('canvas.remote-video')
        : null;

      list.push({
        id: conversationId || 'remote',
        name: peerName || 'Собеседник',
        avatar: peerAvatar || null,
        hasVideo: Boolean(hasRemoteVideo || peerVideoOn || peerScreenOn),
        stream: remoteStream,
        canvasElement: remoteCanvas,
        isMuted: false,
        isSpeaking: isRemoteSpeaking,
      });
    } else {
      const remotes = $activeCall.participants || [];
      const pStreams = $activeCall.participantStreams || {};
      for (const p of remotes) {
        const stream = pStreams[p.id] || null;
        list.push({
          id: p.id,
          name: p.name || peerName || 'Участник',
          avatar: p.avatar || (remotes.length === 1 ? peerAvatar : null),
          hasVideo: Boolean(p.videoOn || p.screenOn || p.video),
          stream,
          canvasElement: null,
          isMuted: Boolean(p.muted),
          isSpeaking: Boolean(p.speaking),
        });
      }
    }

    return list;
  }

  $: compositorParticipants = (
    selfAvatarUrl,
    videoOn,
    screenOn,
    localCameraStream,
    localScreenStream,
    muted,
    isLocalSpeaking,
    hasRemoteVideo,
    peerVideoOn,
    peerScreenOn,
    remoteStream,
    peerName,
    peerAvatar,
    isRemoteSpeaking,
    $activeCall,
    buildCompositorParticipants()
  );

  function startCallRecording() {
    const remoteList = Object.values($activeCall.participantStreams || {});
    if ($activeCall.remoteStream && !remoteList.includes($activeCall.remoteStream)) {
      remoteList.push($activeCall.remoteStream);
    }
    callRecorder.start({
      localStream: $activeCall.localStream,
      remoteStreams: remoteList,
      isVideo: Boolean(videoOn || screenOn || peerVideoOn || peerScreenOn || hasRemoteVideo),
      peerName: peerName || roomName || 'call',
      participants: compositorParticipants,
      screenStream: screenOn ? localScreenStream : null,
      isScreenSharing: Boolean(screenOn || peerScreenOn),
    });
  }

  $: if (callRecorder.isRecording) {
    callRecorder.updateParticipants({
      participants: compositorParticipants,
      screenStream: screenOn ? localScreenStream : null,
      isScreenSharing: Boolean(screenOn || peerScreenOn),
      remoteStream,
    });
  }

  async function onToggleRecord() {
    if (callRecorder.isRecording) {
      await callRecorder.stop(peerName || roomName || 'call');
    } else {
      startCallRecording();
    }
  }

  $: if (isActive && callRecordSettings.always && !callRecorder.isRecording) {
    startCallRecording();
  }

  async function onToggleMute() {
    await CallService.toggleMute();
  }

  async function onToggleVideo() {
    await CallService.toggleVideo();
  }

  async function onToggleScreen() {
    await CallService.toggleScreen();
  }

  async function onToggleSecure() {
    if (!canEncrypt) return;
    await CallService.toggleSecure();
  }

  async function handleAgreeSecureRequest() {
    await CallService.acceptSecureRequest();
  }

  function handleDenySecureRequest() {
    CallService.denySecureRequest();
  }

  let rawStreamBypass = false;

  function toggleRawEncryptedStream() {
    rawStreamBypass = !rawStreamBypass;
    CallService.setBypassDecrypt(rawStreamBypass);
  }

  function toggleSwap() {
    patchCallState({ swapped: !isSwapped });
  }

  function canvasVideo(node) {
    CallService.attachVideoCanvas(node);
    return {
      destroy() {
        CallService.detachVideoCanvas(node);
      },
    };
  }

  function onPipPointerDown(e) {
    if (e.target?.closest?.('.pip-swap-btn')) return;
    dragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragDistance = 0;
    dragStartTime = Date.now();
    const pipW = window.innerWidth >= 600 ? 132 : 118;
    const pipH = window.innerWidth >= 600 ? 200 : 178;
    const rect = e.currentTarget.getBoundingClientRect();
    pipStartX = pipX ?? rect.left;
    pipStartY = pipY ?? rect.top;
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPipPointerMove(e) {
    if (!dragging) return;
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;
    dragDistance = Math.hypot(dx, dy);
    const pipW = window.innerWidth >= 600 ? 132 : 118;
    const pipH = window.innerWidth >= 600 ? 200 : 178;
    pipX = Math.max(12, Math.min(window.innerWidth - pipW - 12, pipStartX + dx));
    pipY = Math.max(76, Math.min(window.innerHeight - pipH - 24, pipStartY + dy));
  }

  function onPipPointerUp(e) {
    if (!dragging) return;
    dragging = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    const duration = Date.now() - dragStartTime;
    if (dragDistance < 10 && duration < 400) {
      toggleSwap();
    }
  }

  onMount(() => {
    touchControls();
    if (typeof setBackHandler === 'function') {
      setBackHandler(() => {
        if (showDebug) {
          showDebug = false;
          return false;
        }
        return true;
      });
    }
  });

  onDestroy(() => {
    clearTimeout(hideTimer);
    clearInterval(elapsedTimer);
    if (micLevelTimer) {
      clearInterval(micLevelTimer);
      micLevelTimer = null;
    }
    if (audioContext) {
      audioContext.close().catch(() => {});
      audioContext = null;
    }
    if (callRecorder.isRecording) {
      callRecorder.stop(peerName || roomName || 'call');
    }
    if (remoteAudioEl) {
      remoteAudioEl.srcObject = null;
    }
  });
</script>

<div
  class="call-overlay"
  role="presentation"
  on:pointermove={touchControls}
  on:click={touchControls}
  in:fade={{ duration: 220, easing: cubicOut }}
  out:fade={{ duration: 180, easing: cubicInOut }}
>
  <audio bind:this={remoteAudioEl} autoplay playsinline></audio>
  <div class="halo-bg" class:halo-bg--active={isActive} class:hidden={mainVideoActive || isGroupCall} aria-hidden="true"></div>

  {#if !isGroupCall}
    {#if !isSwapped}
      {#if hasRemoteVideo && (remoteStream || isLinux)}
        {#if isLinux}
          <canvas
            class="remote-video"
            class:contain={Boolean(peerScreenOn)}
            class:speaking={isRemoteSpeaking}
            use:canvasVideo
          ></canvas>
        {:else}
          <video
            class="remote-video"
            class:contain={Boolean(peerScreenOn)}
            class:speaking={isRemoteSpeaking}
            autoplay
            playsinline
            webkit-playsinline
            muted
            poster="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>"
            use:srcObject={remoteStream}
          ></video>
        {/if}
      {:else if screenOn && localScreenStream}
        <video
          class="remote-video contain"
          class:speaking={isLocalSpeaking}
          autoplay
          playsinline
          webkit-playsinline
          muted
          poster="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>"
          use:srcObject={localScreenStream}
        ></video>
      {:else}
        <div class="avatar-backdrop" style={peerAvatar ? `background-image: url('${peerAvatar}')` : ''}>
          <div class="avatar-blur"></div>
        </div>
      {/if}
    {:else}
      {#if hasLocalVideo && localEffectiveStream}
        <video
          class="remote-video"
          class:contain={Boolean(screenOn)}
          class:mirror={!screenOn && cameraFacing !== 'environment'}
          autoplay
          playsinline
          webkit-playsinline
          muted
          poster="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>"
          use:srcObject={localEffectiveStream}
        ></video>
        {#if !screenOn && videoOn && hasMultipleCameras}
          <button
            class="swapped-flip-btn"
            class:visible={controlsVisible}
            on:click|stopPropagation={() => CallService.switchCamera()}
            aria-label="Сменить камеру"
            title="Сменить камеру"
          >
            <img src="/icons/reload.svg" alt="" width="20" height="20" />
          </button>
        {/if}
      {:else if cameraLoading}
        <div class="camera-loading-backdrop">
          <div class="spinner"></div>
        </div>
      {:else}
        <div
          class="avatar-backdrop"
          style={selfAvatarUrl ? `background-image: url('${selfAvatarUrl}')` : ''}
        >
          <div class="avatar-blur"></div>
        </div>
      {/if}
    {/if}

    {#if showPip}
      <div
        class="pip-container"
        class:speaking={isLocalSpeaking}
        class:controls-shifted={controlsVisible || !showVideo}
        style={pipX !== null && pipY !== null ? `left: ${pipX}px; top: ${pipY}px;` : ''}
        on:pointerdown={onPipPointerDown}
        on:pointermove={onPipPointerMove}
        on:pointerup={onPipPointerUp}
        role="presentation"
      >
        {#if !isSwapped}
          {#if !hasRemoteVideo && screenOn}
            {#if videoOn && effectiveCameraStream}
              <video
                class="pip-video"
                class:mirror={cameraFacing !== 'environment'}
                autoplay
                playsinline
                webkit-playsinline
                muted
                poster="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>"
                use:srcObject={effectiveCameraStream}
              ></video>
            {:else if videoOn && cameraLoading}
              <div class="pip-fallback">
                <div class="pip-loader">
                  <div class="spinner"></div>
                </div>
              </div>
            {/if}
          {:else if hasLocalVideo && localEffectiveStream}
            <video
              class="pip-video"
              class:mirror={!screenOn && cameraFacing !== 'environment'}
              autoplay
              playsinline
              webkit-playsinline
              muted
              poster="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>"
              use:srcObject={localEffectiveStream}
            ></video>
          {:else if cameraLoading}
            <div class="pip-fallback">
              <div class="pip-loader">
                <div class="spinner"></div>
              </div>
            </div>
          {:else}
            <div class="pip-fallback">
              <Avatar
                isSelf={true}
                size={64}
                showOnline={false}
              />
            </div>
          {/if}
        {:else}
          {#if hasRemoteVideo && (remoteStream || isLinux)}
            {#if isLinux}
              <canvas
                class="pip-video"
                use:canvasVideo
              ></canvas>
            {:else}
              <video
                class="pip-video"
                autoplay
                playsinline
                webkit-playsinline
                muted
                poster="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>"
                use:srcObject={remoteStream}
              ></video>
            {/if}
          {:else}
            <div class="pip-fallback">
              <Avatar
                contactId={$activeCall.peerId}
                src={peerAvatar}
                title={peerName}
                size={64}
                showOnline={false}
              />
            </div>
          {/if}
        {/if}

        <button
          class="pip-swap-btn"
          class:disabled={!isSwapped && !hasMultipleCameras}
          disabled={!isSwapped && !hasMultipleCameras}
          on:pointerdown|stopPropagation
          on:pointerup|stopPropagation
          on:click|stopPropagation={!isSwapped ? () => CallService.switchCamera() : toggleSwap}
          aria-label={!isSwapped ? "Сменить камеру" : "Поменять местами"}
          title={!isSwapped ? (hasMultipleCameras ? "Сменить камеру" : "Нет другой камеры") : "Поменять местами"}
        >
          <img src="/icons/reload.svg" alt="" width="14" height="14" />
        </button>
      </div>
    {/if}
  {/if}

  <div class="top-bar" class:visible={controlsVisible || !showVideo}>
    <button class="minimize-btn" on:click={() => patchCallState({ minimized: true })} aria-label="Свернуть">
      <img src="/icons/chevron-down.svg" alt="" width="22" height="22" />
    </button>

    <div class="top-bar-center">
      {#if isGroupCall}
        <span class="group-title-label">{roomName || peerName || 'Групповой звонок'}</span>
        {#if elapsed > 0}
          <span class="duration">{formatDuration(elapsed)}</span>
        {/if}
      {:else}
        <span class="caller-title-label">{peerName || 'Собеседник'}</span>
        {#if isActive}
          <span class="duration">{formatDuration(elapsed)}</span>
        {:else if isConnecting}
          <span class="status-label">Подключение...</span>
        {/if}
      {/if}
      {#if $activeCall.isRecording}
        <div class="rec-badge"><span class="rec-dot-mini"></span> REC</div>
      {/if}
    </div>

    <div class="top-bar-right">
      {#if !isGroupCall && (mode === CALL_MODE.SECURE || secureStatus === 'active' || secureStatus === 'pending')}
        <button type="button" class="secure-badge secure-badge--{secureStatus}" on:click={() => CallService.toggleSecure()} title={secureKeyFingerprint ? `Ключ: ${secureKeyFingerprint}` : 'E2E шифрование'}>
          {#if secureStatus === 'active'}
            {#if secureKeyFingerprint}
              <div class="call-fingerprint-grid">
                {#each String(secureKeyFingerprint).trim().split(/\s+/) as emoji}
                  <span>{emoji}</span>
                {/each}
              </div>
              {#if $activeCall.secureIncludesPassword}
                <span class="call-password-note">Учитывается пароль</span>
              {/if}
            {:else}
              <img src="/icons/lock-green.svg" alt="" width="13" height="13" class="lock-icon" />
              <span class="secure-text">Защищено</span>
              {#if $activeCall.secureIncludesPassword}
                <span class="call-password-note">Учитывается пароль</span>
              {/if}
            {/if}
          {:else if secureStatus === 'unsupported'}
            <img src="/icons/warning.svg" alt="" width="13" height="13" class="lock-icon" />
            <span class="secure-text">Без E2E</span>
          {:else}
            <img src="/icons/pending.svg" alt="" width="13" height="13" class="lock-icon" />
            <span class="secure-text">E2E...</span>
          {/if}
        </button>
      {/if}

      <button class="debug-btn" on:click={() => showDebug = !showDebug} aria-label="Отладка" title="Диагностика связи">
        <img src="/icons/debug.svg" alt="" width="16" height="16" />
      </button>
    </div>
  </div>

  {#if errorText}
    <div class="call-error-banner" in:fly={{ y: -20, duration: 200 }}>
      <img src="/icons/warning.svg" alt="" width="16" height="16" class="error-svg" />
      <span class="error-text">{errorText}</span>
    </div>
  {/if}

  {#if showDebug}
    <div class="debug-backdrop" on:click={() => showDebug = false} role="presentation" in:fade={{ duration: 150 }}>
      <div class="debug-modal" on:click|stopPropagation in:scale={{ start: 0.92, duration: 180, easing: cubicOut }}>
        <div class="debug-modal-header">
          <div class="debug-modal-title">
            <img src="/icons/debug.svg" alt="" width="18" height="18" />
            <span>Диагностика звонка</span>
          </div>
          <button class="debug-close-btn" on:click={() => showDebug = false} aria-label="Закрыть">
            <img src="/icons/close.svg" alt="" width="18" height="18" />
          </button>
        </div>
        <div class="debug-modal-body">
          <div class="debug-item"><span class="debug-label">Фаза:</span> <span class="debug-val">{phase}</span></div>
          <div class="debug-item"><span class="debug-label">Транспорт:</span> <span class="debug-val">{connectionStatus || 'idle'}</span></div>
          <div class="debug-item"><span class="debug-label">Топология:</span> <span class="debug-val">{serverTopology || 'unknown'}</span></div>
          <div class="debug-item"><span class="debug-label">E2E статус:</span> <span class="debug-val {secureStatus === 'active' ? 'text-green' : secureStatus === 'unsupported' ? 'text-red' : ''}">{mode === CALL_MODE.SECURE ? secureStatus : 'plain'}</span></div>
          {#if secureKeyFingerprint}
            <div class="debug-item"><span class="debug-label">Fingerprint:</span> <span class="debug-val debug-val--mono">{secureKeyFingerprint}</span></div>
          {/if}
          <div class="debug-item"><span class="debug-label">Участники:</span> <span class="debug-val">{$activeCall.participants?.length || 0}</span></div>
          <div class="debug-item"><span class="debug-label">Микрофон:</span> <span class="debug-val">{muted ? 'выкл' : 'вкл'}</span> | <span class="debug-label">Камера:</span> <span class="debug-val">{videoOn ? 'вкл' : 'выкл'}</span></div>
          {#if errorText}
            <div class="debug-item debug-item--error"><span class="debug-label">Ошибка:</span> <span class="debug-val">{errorText}</span></div>
          {/if}
          <div class="debug-item">
            <span class="debug-label">Тест. заглушки:</span>
            <button
              type="button"
              class="debug-val"
              style="cursor: pointer; background: rgba(255, 255, 255, 0.1); border: 1px solid rgba(255, 255, 255, 0.2); border-radius: 4px; padding: 2px 8px; color: inherit;"
              on:click={() => {
                const next = !$callUseStubs;
                setCallUseStubs(next);
                CallService.setCallUseStubs(next);
              }}
            >
              {$callUseStubs ? 'Вкл (шум/снег)' : 'Выкл'}
            </button>
          </div>
          <div class="debug-item">
            <span class="debug-label">Сырой поток:</span>
            <button
              type="button"
              class="debug-val"
              style="cursor: pointer; background: rgba(255, 255, 255, 0.1); border: 1px solid rgba(255, 255, 255, 0.2); border-radius: 4px; padding: 2px 8px; color: inherit;"
              on:click={toggleRawEncryptedStream}
            >
              {rawStreamBypass ? 'Вкл (сырой шум)' : 'Выкл (дешифровано)'}
            </button>
          </div>
          {#if conversationId}
            <div class="debug-item"><span class="debug-label">ID комнаты:</span> <span class="debug-val debug-val--mono">{conversationId}</span></div>
          {/if}
        </div>
      </div>
    </div>
  {/if}

  {#if isGroupCall}
    <div class="group-grid-area">
      <ParticipantGrid />
    </div>
  {:else}
    <div class="peer-info" class:hidden={mainVideoActive}>
      <div class="peer-avatar" class:ringing={isRinging} class:speaking={isRemoteSpeaking}>
        {#if !mainVideoActive}
          <Avatar
            contactId={effectiveCall.peerId}
            src={peerAvatar}
            title={peerName}
            size={200}
            showOnline={false}
            style="width: 100%; height: 100%;"
          />
        {/if}
        {#if isRinging}
          <div class="ring-pulse ring-1"></div>
          <div class="ring-pulse ring-2"></div>
        {/if}
      </div>
      <p class="peer-name">{isGroupCall ? (roomName || peerName || 'Групповой звонок') : (peerName || 'Собеседник')}</p>
      <p class="call-status">
        {#if phase === CALL_PHASE.OUTGOING}Вызов...
        {:else if phase === CALL_PHASE.INCOMING}{callType === 'video' ? 'Входящий видеозвонок' : 'Входящий звонок'}
        {:else if isConnecting}Подключение...
        {:else if isActive}{callType === 'video' ? 'Видеозвонок' : 'Звонок'}
        {:else}Завершение...{/if}
      </p>
    </div>
  {/if}


  {#if phase === CALL_PHASE.INCOMING}
    <div
      class="incoming-actions"
      in:fly={{ y: 30, duration: 280, easing: cubicOut }}
      out:fade={{ duration: 160 }}
    >
      <div class="action-col">
        <button class="action-btn action-btn--decline" on:click={onDecline} aria-label="Отклонить">
          <img src="/icons/call-end.svg" alt="" width="28" height="28" />
        </button>
        <span class="action-label">Отклонить</span>
      </div>
      <div class="action-col">
        <button class="action-btn action-btn--accept" on:click={onAccept} aria-label="Ответить">
          <img src="/icons/call-accept.svg" alt="" width="28" height="28" />
        </button>
        <span class="action-label">{callType === 'video' ? 'Ответить с видео' : 'Ответить с аудио'}</span>
      </div>
    </div>
  {:else}
    <div
      class="control-bar"
      class:visible={controlsVisible || !showVideo}
      in:fly={{ y: 30, duration: 280, easing: cubicOut }}
      out:fade={{ duration: 160 }}
    >
      <div class="controls-inner">
        <button
          class="ctrl-btn"
          class:ctrl-btn--selected={muted}
          on:click={onToggleMute}
          aria-label={muted ? 'Unmute' : 'Mute'}
        >
          {#if muted}
            <img src="/icons/mic-off.svg" alt="" width="26" height="26" />
          {:else}
            <img src="/icons/mic.svg" alt="" width="26" height="26" />
          {/if}
        </button>

        <button
          class="ctrl-btn"
          class:ctrl-btn--selected={videoOn}
          on:click={onToggleVideo}
          aria-label={videoOn ? 'Stop camera' : 'Start camera'}
        >
          {#if videoOn}
            <img src="/icons/video.svg" alt="" width="26" height="26" />
          {:else}
            <img src="/icons/video-off.svg" alt="" width="26" height="26" />
          {/if}
        </button>

        {#if !isLinux}
          <button
            class="ctrl-btn"
            class:ctrl-btn--selected={screenOn}
            on:click={onToggleScreen}
            aria-label={screenOn ? 'Stop sharing' : 'Share screen'}
          >
            <img src="/icons/screen-share.svg" alt="" width="26" height="26" />
          </button>
        {/if}

        {#if !isGroupCall}
          <button
            class="ctrl-btn ctrl-btn--secure-toggle"
            class:ctrl-btn--secure={isSecure}
            class:ctrl-btn--disabled={!canEncrypt}
            disabled={!canEncrypt}
            on:click={onToggleSecure}
            aria-label={isSecure ? 'E2E активно' : 'Включить E2E'}
            title={!canEncrypt ? 'Ожидание начала разговора' : (isSecure ? `E2E шифрование активно (код: ${secureKeyFingerprint || 'OK'})` : 'Включить E2E шифрование')}
          >
            {#if isSecure}
              <img src="/icons/shield-check.svg" alt="" width="22" height="22" />
            {:else}
              <img src="/icons/shield.svg" alt="" width="22" height="22" />
            {/if}
          </button>
        {/if}

        <button
          class="ctrl-btn"
          class:ctrl-btn--recording={$activeCall.isRecording}
          on:click={onToggleRecord}
          aria-label={$activeCall.isRecording ? 'Остановить запись' : 'Записать звонок'}
          title={$activeCall.isRecording ? 'Остановить запись' : 'Записать звонок'}
        >
          <div class="rec-icon" class:pulsing={$activeCall.isRecording}></div>
        </button>

        {#each $pluginCallActions as item (item.id)}
          <PluginMountSlot {item} context={{}} className="plugin-call-action-wrapper" />
        {/each}

        <button class="ctrl-btn ctrl-btn--hangup" on:click={onHangup} aria-label="Hang up">
          <img src="/icons/call-end.svg" alt="" width="28" height="28" />
        </button>
      </div>
    </div>
  {/if}

  {#each $pluginCallPanels as item (item.id)}
    <PluginMountSlot {item} context={{}} className="plugin-call-panel-wrapper" />
  {/each}

  {#each $pluginCallVideoOverlays as item (item.id)}
    <PluginMountSlot {item} context={{}} className="plugin-call-video-overlay" />
  {/each}

  {#if incomingSecureRequest}
    <div class="secure-req-backdrop" transition:fade={{ duration: 150 }} role="presentation">
      <div class="secure-req-card" transition:scale={{ start: 0.95, duration: 150 }} on:click|stopPropagation role="dialog">
        <div class="secure-req-icon">
          <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
            <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
          </svg>
        </div>
        <h3 class="secure-req-title">Сквозное шифрование</h3>
        <p class="secure-req-desc">{peerName || 'Собеседник'} предлагает включить сквозное шифрование (E2E) для этого звонка</p>
        <div class="secure-req-actions">
          <button type="button" class="btn-secure-agree" on:click={handleAgreeSecureRequest}>Принять</button>
          <button type="button" class="btn-secure-deny" on:click={handleDenySecureRequest}>Отклонить</button>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .call-overlay {
    position: relative;
    width: 100%;
    height: 100%;
    z-index: var(--z-call, 110);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    background: var(--call-bg, #17181c);
  }

  .halo-bg {
    position: absolute;
    inset: 0;
    z-index: var(--z-base, 1);
    background: var(--call-shine-dial);
    opacity: 0.72;
    pointer-events: none;
    transition: opacity 0.3s ease, background 0.4s ease;
  }

  .halo-bg--active {
    background: var(--call-shine-active);
    opacity: 0.65;
  }

  .halo-bg.hidden {
    opacity: 0;
  }

  .group-grid-area {
    position: absolute;
    top: calc(68px + var(--safe-top, 0px));
    bottom: calc(96px + var(--safe-bottom, 0px));
    left: 0;
    right: 0;
    z-index: var(--z-chat, 3);
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .group-title-label {
    font-size: var(--font-size-body, 16px);
    font-weight: var(--font-weight-title, 600);
    color: var(--call-text-primary, #ffffff);
    letter-spacing: 0.1px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .top-bar-center {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .caller-title-label {
    font-size: var(--font-size-body, 16px);
    font-weight: var(--font-weight-title, 600);
    color: var(--call-text-primary, #ffffff);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .top-bar-right {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .debug-btn {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: none;
    background: var(--call-btn-neutral, #434455);
    color: var(--call-text-primary, #ffffff);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 0.15s, transform 0.12s;
  }

  .debug-btn img {
    filter: brightness(0) invert(1);
  }

  .debug-btn:hover {
    background: var(--call-btn-neutral-hover, #525366);
  }

  .debug-btn:active {
    transform: scale(0.92);
  }

  .call-error-banner {
    position: absolute;
    top: calc(72px + var(--safe-top, 0px));
    left: 16px;
    right: 16px;
    padding: 10px 14px;
    border-radius: 14px;
    background: var(--call-btn-negative, #ce4257);
    color: var(--call-text-primary, #ffffff);
    display: flex;
    align-items: center;
    gap: 8px;
    z-index: var(--z-sheet, 7);
    box-shadow: var(--shadow-card, 0 8px 24px rgba(0, 0, 0, 0.35));
  }

  .error-svg {
    flex-shrink: 0;
    filter: brightness(0) invert(1);
  }

  .error-text {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: var(--font-weight-medium, 500);
    word-break: break-word;
  }

  .secure-badge--unsupported {
    background: var(--status-danger-subtle, rgba(206, 66, 87, 0.16)) !important;
    border-color: var(--call-btn-negative, #ce4257) !important;
    color: var(--call-btn-negative, #ce4257) !important;
  }

  .secure-badge--negotiating {
    background: var(--status-warning-subtle, rgba(255, 214, 10, 0.15)) !important;
    border-color: var(--call-warning, #ffd60a) !important;
    color: var(--call-warning, #ffd60a) !important;
  }

  .debug-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal, 9);
    background: var(--bg-overlay, rgba(13, 13, 13, 0.64));
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    box-sizing: border-box;
  }

  .debug-modal {
    width: 100%;
    max-width: 360px;
    background: var(--bg-sheet, #1e1f24);
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.09));
    border-radius: var(--sheet-border-radius, 20px);
    padding: 18px;
    box-sizing: border-box;
    box-shadow: var(--shadow-elevated, 0 12px 32px rgba(0, 0, 0, 0.45));
  }

  .debug-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.09));
  }

  .debug-modal-title {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: var(--font-weight-bold, 700);
    color: var(--accent-primary, #007aff);
  }

  .debug-close-btn {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: none;
    background: var(--call-btn-neutral, #434455);
    color: var(--call-text-primary, #ffffff);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 0.15s;
  }

  .debug-close-btn img {
    filter: brightness(0) invert(1);
  }

  .debug-close-btn:hover {
    background: var(--call-btn-neutral-hover, #525366);
  }

  .debug-modal-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-family: var(--font-family-mono, monospace);
    font-size: var(--font-size-caption-dynamic, 12px);
  }

  .debug-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 4px 0;
  }

  .debug-label {
    color: var(--text-muted, rgba(255, 255, 255, 0.64));
  }

  .debug-val {
    color: var(--call-text-primary, #ffffff);
    font-weight: var(--font-weight-title, 600);
  }

  .debug-val--mono {
    font-size: var(--font-size-caption-dynamic, 11px);
    word-break: break-all;
    text-align: right;
    max-width: 180px;
  }

  .text-green { color: var(--call-btn-positive, #2bc644) !important; }
  .text-red { color: var(--call-btn-negative, #ce4257) !important; }

  .avatar-backdrop {
    position: absolute;
    inset: 0;
    z-index: var(--z-base, 1);
    background-size: cover;
    background-position: center;
    background-color: var(--call-bg, #17181c);
    filter: blur(32px);
    transform: scale(1.15);
    opacity: 0.45;
  }

  .avatar-blur {
    position: absolute;
    inset: 0;
    background: var(--bg-overlay, rgba(13, 13, 13, 0.64));
  }

  .remote-video {
    position: absolute;
    inset: 0;
    z-index: var(--z-panel, 2);
    width: 100%;
    height: 100%;
    max-width: 100%;
    max-height: 100%;
    min-width: 0;
    min-height: 0;
    object-fit: cover;
    background-color: var(--call-bg-deep, #121314);
    box-sizing: border-box;
    display: block;
  }

  .remote-video.contain {
    object-fit: contain;
  }

  .remote-video.mirror, .pip-video.mirror {
    transform: scaleX(-1);
  }

  .pip-container {
    position: fixed;
    right: 16px;
    bottom: calc(24px + var(--safe-bottom, 0px));
    width: 118px;
    height: 178px;
    border-radius: 20px;
    overflow: hidden;
    cursor: grab;
    touch-action: none;
    z-index: var(--z-sheet-backdrop, 6);
    border: 2px solid var(--border-subtle, rgba(255, 255, 255, 0.09));
    background: var(--call-tile-bg, #25262d);
    box-shadow: var(--shadow-elevated, 0 12px 32px rgba(0, 0, 0, 0.45));
    user-select: none;
    -webkit-user-select: none;
    transition: bottom 0.22s var(--motion-curve, ease), border-color 0.18s ease;
  }

  .pip-container.controls-shifted {
    bottom: calc(104px + var(--safe-bottom, 0px));
  }

  @media (min-width: 600px) {
    .pip-container {
      width: 132px;
      height: 200px;
    }
  }

  .pip-container.speaking {
    border-color: var(--call-speaking-border, #2bc644);
  }

  .pip-container:active { cursor: grabbing; }

  .pip-video {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .pip-fallback {
    width: 100%;
    height: 100%;
    background: var(--call-tile-bg, #25262d);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .pip-swap-btn {
    position: absolute;
    top: 8px;
    right: 8px;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    border: none;
    background: var(--bg-overlay, rgba(13, 13, 13, 0.64));
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    z-index: var(--z-panel, 2);
    padding: 0;
    transition: background 0.15s, transform 0.15s;
  }

  .pip-swap-btn img {
    filter: brightness(0) invert(1);
  }

  .pip-swap-btn:disabled, .pip-swap-btn.disabled {
    opacity: 0.35;
    cursor: default;
    pointer-events: none;
  }

  .pip-swap-btn:hover:not(:disabled) {
    background: var(--call-btn-neutral, #434455);
  }

  .pip-swap-btn:active:not(:disabled) {
    transform: scale(0.9);
  }

  .swapped-flip-btn {
    position: absolute;
    top: calc(76px + var(--safe-top, 0px));
    right: 16px;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: none;
    background: var(--call-btn-neutral, #434455);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    z-index: var(--z-chat, 3);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s, background 0.15s;
  }

  .swapped-flip-btn img {
    filter: brightness(0) invert(1);
  }

  .swapped-flip-btn.visible {
    opacity: 1;
    pointer-events: auto;
  }

  .swapped-flip-btn:hover {
    background: var(--call-btn-neutral-hover, #525366);
  }

  .top-bar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    min-height: calc(68px + var(--safe-top, 0px));
    padding: calc(8px + var(--safe-top, 0px)) 12px 6px;
    display: flex;
    align-items: center;
    gap: 10px;
    opacity: 0;
    transform: translateY(-20px);
    pointer-events: none;
    transition: opacity 0.18s ease, transform 0.2s var(--motion-curve, ease);
    z-index: var(--z-floating, 5);
    box-sizing: border-box;
  }

  .top-bar.visible {
    opacity: 1;
    transform: translateY(0);
    pointer-events: auto;
  }

  .minimize-btn {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: none;
    background: var(--call-btn-neutral, #434455);
    color: var(--call-text-primary, #ffffff);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.15s, transform 0.12s;
  }

  .minimize-btn img {
    filter: brightness(0) invert(1);
  }

  .minimize-btn:hover {
    background: var(--call-btn-neutral-hover, #525366);
  }

  .minimize-btn:active {
    transform: scale(0.92);
  }

  .duration {
    font-family: inherit;
    font-feature-settings: "tnum";
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: var(--font-weight-medium, 500);
    color: var(--call-text-secondary, rgba(255, 255, 255, 0.52));
    letter-spacing: 0.2px;
  }

  .status-label {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    color: var(--call-text-secondary, rgba(255, 255, 255, 0.52));
  }

  .secure-badge {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 5px;
    background: var(--status-success-subtle, rgba(43, 198, 68, 0.14));
    border: 1px solid var(--call-btn-positive, #2bc644);
    border-radius: 20px;
    padding: 4px 10px;
    cursor: pointer;
    font: inherit;
  }

  .lock-icon { width: 13px; height: 13px; object-fit: contain; }

  .call-fingerprint-grid {
    display: grid;
    grid-template-columns: 10px 10px;
    grid-template-rows: 10px 10px;
    gap: 1.5px;
    width: 22px;
    height: 22px;
    box-sizing: border-box;
    align-items: center;
    justify-content: center;
  }

  .call-fingerprint-grid span {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 10px;
    height: 10px;
    font-size: 8.5px;
    line-height: 1;
    overflow: hidden;
  }

  .secure-text {
    font-size: var(--font-size-caption-dynamic, 11px);
    font-weight: var(--font-weight-title, 600);
    color: var(--call-btn-positive, #2bc644);
    letter-spacing: 0.4px;
  }

  .call-password-note {
    display: block;
    font-size: 8.5px;
    line-height: 1.1;
    opacity: 0.45;
    margin-top: 2px;
    text-align: center;
    white-space: nowrap;
    letter-spacing: 0.2px;
  }

  .peer-info {
    position: relative;
    z-index: var(--z-panel, 2);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 0 24px;
    margin-bottom: 48px;
    transition: opacity 0.25s ease;
  }

  .peer-info.hidden { opacity: 0; pointer-events: none; }

  .peer-avatar {
    width: clamp(140px, 40vw, 200px);
    height: clamp(140px, 40vw, 200px);
    border-radius: 50%;
    background-size: cover;
    background-position: center;
    background-color: var(--call-tile-bg, #25262d);
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: box-shadow 0.2s ease;
  }

  @media (max-height: 540px) {
    .peer-avatar {
      width: 100px;
      height: 100px;
    }
    .peer-info {
      gap: 8px;
      margin-bottom: 32px;
    }
  }

  .peer-avatar.speaking {
    box-shadow: 0 0 0 4px var(--call-speaking-border, #2bc644);
  }

  .ring-pulse {
    position: absolute;
    border-radius: 50%;
    background: var(--bg-active, rgba(255, 255, 255, 0.09));
    animation: ringExpand 2s ease-out infinite;
    pointer-events: none;
  }

  .ring-1 { inset: -16px; animation-delay: 0s; }
  .ring-2 { inset: -34px; animation-delay: 0.8s; }

  @keyframes ringExpand {
    0% { transform: scale(0.92); opacity: 0.65; }
    100% { transform: scale(1.28); opacity: 0; }
  }

  .peer-name {
    margin: 4px 0 0;
    font-size: clamp(22px, 6vw, 28px);
    line-height: 1.18;
    font-weight: var(--font-weight-title, 600);
    color: var(--call-text-primary, #ffffff);
    text-align: center;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .call-status {
    margin: 0;
    font-size: var(--font-size-body-compact, 15px);
    color: var(--call-text-secondary, rgba(255, 255, 255, 0.52));
  }

  .incoming-actions {
    position: absolute;
    bottom: calc(48px + var(--safe-bottom, 0px));
    left: 0;
    right: 0;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    gap: clamp(36px, 14vw, 72px);
    z-index: var(--z-floating, 5);
  }

  .action-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    width: 96px;
  }

  .action-label {
    font-size: var(--font-size-subtitle, 13px);
    line-height: var(--line-height-subtitle, 16px);
    color: var(--call-text-primary, #ffffff);
    text-align: center;
  }

  @media (max-height: 540px) {
    .incoming-actions {
      bottom: calc(32px + var(--safe-bottom, 0px));
    }
  }

  .action-btn {
    width: clamp(60px, 16vw, 68px);
    height: clamp(60px, 16vw, 68px);
    aspect-ratio: 1 / 1;
    flex-shrink: 0;
    border-radius: 50%;
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: transform 0.14s ease;
    user-select: none;
    -webkit-user-select: none;
    touch-action: manipulation;
    box-shadow: var(--shadow-card, 0 8px 24px rgba(0, 0, 0, 0.35));
  }

  .action-btn :is(svg, img) {
    width: clamp(28px, 7.2vw, 32px);
    height: clamp(28px, 7.2vw, 32px);
    filter: brightness(0) invert(1);
  }

  .action-btn:active { transform: scale(0.92); }

  .action-btn--decline {
    background: var(--call-btn-negative, #ce4257);
    color: var(--call-text-primary, #ffffff);
  }

  .action-btn--accept {
    background: var(--call-btn-positive, #2bc644);
    color: var(--call-text-primary, #ffffff);
  }

  .control-bar {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    padding-bottom: calc(20px + var(--safe-bottom, 0px));
    padding-left: 12px;
    padding-right: 12px;
    opacity: 0;
    transform: translateY(48px);
    pointer-events: none;
    transition: opacity 0.18s ease, transform 0.22s var(--motion-curve, ease);
    z-index: var(--z-floating, 5);
    box-sizing: border-box;
  }

  .control-bar.visible {
    opacity: 1;
    transform: translateY(0);
    pointer-events: auto;
  }

  .controls-inner {
    display: flex;
    justify-content: flex-start;
    align-items: center;
    width: fit-content;
    max-width: 100%;
    margin-inline: auto;
    gap: clamp(6px, 1.5vw, 10px);
    padding: 8px;
    margin: 0 auto;
    max-width: calc(100vw - 24px);
    width: fit-content;
    box-sizing: border-box;
    background: var(--call-pill-bg, rgba(45, 45, 49, 0.72));
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border-radius: 9999px;
    border: 1px solid var(--border-card, rgba(255, 255, 255, 0.08));
    overflow-x: auto;
    scrollbar-width: none;
  }

  .controls-inner::-webkit-scrollbar {
    display: none;
  }

  .ctrl-btn {
    width: clamp(46px, 12.2vw, 60px);
    height: clamp(46px, 12.2vw, 60px);
    aspect-ratio: 1 / 1;
    flex-shrink: 0;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--call-text-primary, #ffffff);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    transition: background 0.16s ease, transform 0.12s ease;
    user-select: none;
    -webkit-user-select: none;
    touch-action: manipulation;
  }

  .ctrl-btn :is(svg, img) {
    width: clamp(24px, 6vw, 28px);
    height: clamp(24px, 6vw, 28px);
    filter: brightness(0) invert(1);
    transition: filter 0.16s ease;
  }

  .ctrl-btn:hover {
    background: var(--bg-active, rgba(255, 255, 255, 0.09));
  }

  .ctrl-btn:active { transform: scale(0.90); }

  .ctrl-btn--selected {
    background: var(--call-btn-selected, #ffffff);
  }

  .ctrl-btn--selected:hover {
    background: var(--call-btn-selected, #ffffff);
  }

  .ctrl-btn--selected :is(svg, img) {
    filter: brightness(0);
  }

  .ctrl-btn--secure {
    background: var(--status-success-subtle, rgba(43, 198, 68, 0.18));
    border: 1px solid var(--call-btn-positive, #2bc644);
  }

  .ctrl-btn--secure-toggle {
    transition: opacity 0.4s ease, background 0.16s ease;
  }

  .ctrl-btn--secure-toggle:disabled,
  .ctrl-btn--secure-toggle.ctrl-btn--disabled {
    opacity: 0.36;
    cursor: not-allowed;
    pointer-events: none;
  }

  .ctrl-btn--recording {
    background: var(--status-danger-subtle, rgba(206, 66, 87, 0.22));
    border: 1px solid var(--call-btn-negative, #ce4257);
  }

  .rec-icon {
    width: clamp(14px, 3.6vw, 18px);
    height: clamp(14px, 3.6vw, 18px);
    border-radius: 50%;
    background: var(--call-btn-negative, #ce4257);
    transition: transform 0.2s, background 0.2s;
  }

  .rec-icon.pulsing {
    animation: recPulse 1.2s infinite;
  }

  .rec-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--font-size-caption-dynamic, 12px);
    font-weight: var(--font-weight-bold, 700);
    letter-spacing: 0.05em;
    color: var(--call-btn-negative, #ce4257);
    background: var(--status-danger-subtle, rgba(206, 66, 87, 0.16));
    border: 1px solid var(--call-btn-negative, #ce4257);
    padding: 2px 8px;
    border-radius: 12px;
    margin-top: 2px;
  }

  .rec-dot-mini {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--call-btn-negative, #ce4257);
    animation: recPulse 1.2s infinite;
  }

  @keyframes recPulse {
    0% { transform: scale(0.9); opacity: 0.8; }
    50% { transform: scale(1.15); opacity: 1; }
    100% { transform: scale(0.9); opacity: 0.8; }
  }

  .ctrl-btn--hangup {
    background: var(--call-btn-negative, #ce4257);
    width: clamp(48px, 12.8vw, 60px);
    height: clamp(48px, 12.8vw, 60px);
    aspect-ratio: 1 / 1;
    flex-shrink: 0;
  }

  .ctrl-btn--hangup:hover {
    background: var(--call-btn-negative, #ce4257);
    filter: brightness(1.08);
  }

  .pip-loader {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    background: var(--bg-overlay, rgba(13, 13, 13, 0.64));
  }

  .camera-loading-backdrop {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--call-bg-deep, #121314);
  }

  .spinner {
    width: 26px;
    height: 26px;
    border: 2.5px solid var(--border-subtle, rgba(255, 255, 255, 0.2));
    border-top-color: var(--call-text-primary, #ffffff);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  .secure-req-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal, 9);
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-overlay, rgba(13, 13, 13, 0.64));
    padding: 20px;
  }

  .secure-req-card {
    background: var(--bg-sheet, #1e1f24);
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.09));
    border-radius: var(--sheet-border-radius, 20px);
    padding: 24px 20px 20px;
    width: 100%;
    max-width: 320px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    box-shadow: var(--shadow-elevated, 0 12px 32px rgba(0, 0, 0, 0.45));
  }

  .secure-req-icon {
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: var(--status-success-subtle, rgba(43, 198, 68, 0.14));
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 16px;
  }

  .secure-req-title {
    font-size: var(--font-size-headline, 17px);
    font-weight: var(--font-weight-title, 600);
    color: var(--call-text-primary, #ffffff);
    margin: 0 0 8px;
  }

  .secure-req-desc {
    font-size: var(--font-size-subtitle-dynamic, 13px);
    line-height: 1.4;
    color: var(--text-muted, rgba(255, 255, 255, 0.64));
    margin: 0 0 20px;
  }

  .secure-req-actions {
    display: flex;
    gap: 10px;
    width: 100%;
  }

  .btn-secure-agree,
  .btn-secure-deny {
    flex: 1;
    height: 44px;
    border-radius: 14px;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: var(--font-weight-title, 600);
    cursor: pointer;
    border: none;
    transition: all 0.15s ease;
  }

  .btn-secure-agree {
    background: var(--call-btn-positive, #2bc644);
    color: var(--call-text-primary, #ffffff);
  }

  .btn-secure-deny {
    background: var(--call-btn-neutral, #434455);
    color: var(--call-text-primary, #ffffff);
  }
</style>
