<script>
  import { activeCall } from '$lib/stores/calls';
  import { currentUserDetails } from '$lib/stores/api';
  import { CallService } from '$lib/services/CallService';
  import { platform } from '@tauri-apps/plugin-os';
  import Avatar from '$components/main/Avatar.svelte';

  let isLinux = false;
  try {
    isLinux = platform() === 'linux';
  } catch {
    isLinux = typeof navigator !== 'undefined' && /linux/i.test(navigator.userAgent || navigator.platform || '') && !/android/i.test(navigator.userAgent || '');
  }

  function canvasVideo(node) {
    CallService.attachVideoCanvas(node);
    return {
      destroy() {
        CallService.detachVideoCanvas(node);
      },
    };
  }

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

  $: remoteList = $activeCall.participants || [];
  $: streams = $activeCall.participantStreams || {};
  $: localVideo = Boolean($activeCall.videoOn || $activeCall.screenOn);
  $: localStream = $activeCall.screenOn ? $activeCall.localScreenStream : $activeCall.localCameraStream;

  $: selfName = $currentUserDetails?.names?.[0]?.firstName
    ? `${$currentUserDetails.names[0].firstName} ${$currentUserDetails.names[0].lastName || ''}`.trim()
    : ($currentUserDetails?.name || 'Вы');

  $: selfParticipant = {
    id: $activeCall.myCallUserId || 'local_self',
    name: `${selfName} (Вы)`,
    avatar: $currentUserDetails?.baseRawUrl || $currentUserDetails?.baseUrl || $currentUserDetails?.photo || null,
    muted: $activeCall.muted,
    video: localVideo,
    screenOn: Boolean($activeCall.screenOn),
    stream: localStream,
    isSelf: true,
  };

  $: remoteParticipants = remoteList.map(p => ({
    ...p,
    video: Boolean(p.videoOn || p.screenOn || p.video),
    stream: streams[p.id] || (remoteList.length === 1 ? $activeCall.remoteStream : null),
    isSelf: false,
  }));

  $: allParticipants = [selfParticipant, ...remoteParticipants];

  $: gridClass = (() => {
    const totalTiles = remoteList.length === 0 ? 2 : allParticipants.length;
    if (totalTiles <= 1) return 'grid--1';
    if (totalTiles === 2) return 'grid--2';
    if (totalTiles <= 4) return 'grid--4';
    if (totalTiles <= 6) return 'grid--6';
    return 'grid--many';
  })();

  function initials(name) {
    if (!name) return '?';
    return name.trim().split(/\s+/).slice(0, 2).map(w => w[0].toUpperCase()).join('');
  }

  function avatarColor(id) {
    const str = String(id || '');
    const palette = ['#3b82f6','#8b5cf6','#ec4899','#f59e0b','#10b981','#06b6d4','#ef4444','#6366f1'];
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return palette[h % palette.length];
  }
</script>

<div class="participant-grid {gridClass}">
  {#each allParticipants as p (p.id)}
    {#if !p.isSelf && p.stream}
      <audio autoplay playsinline use:srcObject={p.stream}></audio>
    {/if}

    <div class="participant-tile" class:participant-tile--self={p.isSelf} class:speaking={p.speaking || p.isSpeaking}>
      {#if p.video && (p.stream || (!p.isSelf && isLinux))}
        {#if !p.isSelf && isLinux}
          <canvas
            class="tile-video"
            class:tile-video--screen={Boolean(p.screenOn)}
            use:canvasVideo
          ></canvas>
        {:else}
          <video
            class="tile-video"
            class:tile-video--screen={Boolean(p.screenOn)}
            class:mirror={p.isSelf && !$activeCall.screenOn && $activeCall.cameraFacing !== 'environment'}
            autoplay
            playsinline
            webkit-playsinline
            muted={p.isSelf}
            poster="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>"
            use:srcObject={p.stream}
          ></video>
        {/if}
      {:else}
        <div class="tile-fallback">
          <div class="participant-avatar">
            <Avatar
              isSelf={p.isSelf}
              contactId={p.isSelf ? undefined : (p.externalId || p.id)}
              src={p.avatar}
              title={p.name}
              size={72}
              showOnline={false}
              style="width: 100%; height: 100%;"
            />
          </div>
        </div>
      {/if}

      {#if p.isSelf && p.video && !$activeCall.screenOn && $activeCall.hasMultipleCameras}
        <button
          class="tile-flip-btn"
          on:click|stopPropagation={() => CallService.switchCamera()}
          aria-label="Сменить камеру"
          title="Сменить камеру"
        >
          <img src="/icons/reload.svg" alt="" width="13" height="13" />
        </button>
      {/if}

      <div class="tile-overlay">
        <span class="participant-name">{p.name || 'Участник'}</span>
        {#if p.muted}
          <div class="mute-badge" title="Микрофон выключен">
            <img src="/icons/mic-off.svg" alt="" width="12" height="12" />
          </div>
        {/if}
      </div>
    </div>
  {/each}

  {#if remoteList.length === 0}
    <div class="participant-tile waiting-tile">
      <div class="waiting-state">
        <div class="waiting-icon">
          <img src="/icons/users.svg" alt="" width="32" height="32" />
        </div>
        <p class="waiting-label">Ожидание участников...</p>
      </div>
    </div>
  {/if}
</div>

<style>
  .participant-grid {
    width: 100%;
    height: 100%;
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: grid;
    gap: 6px;
    padding: 6px 8px;
    box-sizing: border-box;
    align-content: center;
    justify-content: center;
    overflow: hidden;
  }

  .grid--1 {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
  }

  .grid--2 {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: repeat(2, minmax(0, 1fr));
  }

  @media (min-width: 600px) {
    .grid--2 {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-template-rows: minmax(0, 1fr);
    }
  }

  .grid--4 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-rows: repeat(2, minmax(0, 1fr));
  }

  .grid--6 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-rows: repeat(3, minmax(0, 1fr));
  }

  @media (min-width: 600px) {
    .grid--6 {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      grid-template-rows: repeat(2, minmax(0, 1fr));
    }
  }

  .grid--many {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-auto-rows: minmax(150px, 1fr);
    align-content: start;
    overflow-y: auto;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
  }

  @media (min-width: 600px) {
    .grid--many {
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      grid-auto-rows: minmax(170px, 1fr);
    }
  }

  .participant-tile {
    position: relative;
    border-radius: 20px;
    background: var(--call-tile-bg, #25262d);
    border: 1px solid var(--border-card, rgba(255, 255, 255, 0.08));
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    max-width: 100%;
    max-height: 100%;
    box-sizing: border-box;
    transition: box-shadow 0.18s ease, border-color 0.18s ease;
  }

  .participant-tile--self {
    border-color: var(--border-subtle, rgba(255, 255, 255, 0.09));
  }

  .participant-tile.speaking {
    border-color: var(--call-speaking-border, #2bc644);
    box-shadow: inset 0 0 0 3px var(--call-speaking-border, #2bc644);
  }

  .waiting-tile {
    background: var(--bg-hover, rgba(255, 255, 255, 0.05));
    border: 1px dashed var(--border-subtle, rgba(255, 255, 255, 0.09));
  }

  .tile-video {
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    max-width: 100%;
    max-height: 100%;
    object-fit: cover;
    background-color: var(--call-bg-deep, #121314);
    display: block;
    box-sizing: border-box;
  }

  .tile-video--screen {
    object-fit: contain;
  }

  .tile-video.mirror {
    transform: scaleX(-1);
  }

  .tile-fallback {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: radial-gradient(circle at center, var(--call-tile-bg, #25262d) 0%, var(--call-bg, #17181c) 100%);
  }

  .participant-avatar {
    width: clamp(60px, 16vw, 88px);
    height: clamp(60px, 16vw, 88px);
    border-radius: 50%;
    background-size: cover;
    background-position: center;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .grid--1 .participant-avatar,
  .grid--2 .participant-avatar {
    width: clamp(88px, 22vw, 132px);
    height: clamp(88px, 22vw, 132px);
  }

  .tile-overlay {
    position: absolute;
    bottom: 8px;
    left: 8px;
    right: 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    pointer-events: none;
    z-index: var(--z-base, 1);
  }

  .participant-name {
    margin: 0;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: var(--font-weight-medium, 500);
    color: var(--call-text-primary, #ffffff);
    background: var(--bg-overlay, rgba(13, 13, 13, 0.64));
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    padding: 4px 10px;
    border-radius: 10px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: calc(100% - 34px);
  }

  .mute-badge {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--call-btn-negative, #ce4257);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .mute-badge img {
    filter: brightness(0) invert(1);
  }

  .waiting-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    color: var(--call-text-secondary, rgba(255, 255, 255, 0.52));
    padding: 16px;
  }

  .waiting-icon {
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: var(--bg-hover, rgba(255, 255, 255, 0.05));
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .waiting-icon img {
    filter: brightness(0) invert(1);
    opacity: 0.55;
  }

  .waiting-label {
    margin: 0;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: var(--font-weight-medium, 500);
    color: var(--call-text-secondary, rgba(255, 255, 255, 0.52));
    text-align: center;
  }

  .tile-flip-btn {
    position: absolute;
    top: 8px;
    right: 8px;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: none;
    background: var(--bg-overlay, rgba(13, 13, 13, 0.64));
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    z-index: var(--z-floating, 5);
    padding: 0;
    transition: background 0.15s, transform 0.15s;
  }

  .tile-flip-btn img {
    filter: brightness(0) invert(1);
  }

  .tile-flip-btn:hover {
    background: var(--call-btn-neutral, #434455);
  }

  .tile-flip-btn:active {
    transform: scale(0.92);
  }
</style>
