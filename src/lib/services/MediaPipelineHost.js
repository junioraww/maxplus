const MAX_PLUGINS = 8;

class MediaPipelineHost {
  #videoPlugins = [];
  #audioPlugins = [];
  #rawVideoTrack = null;
  #rawAudioTrack = null;
  #processedVideoStream = null;
  #processedAudioTrack = null;
  #animFrameId = null;
  #canvas = null;
  #ctx = null;
  #videoEl = null;
  #audioContext = null;
  #audioSource = null;
  #audioDestination = null;
  #customMasks = new Map();
  #customBackgrounds = new Map();
  #customVoiceFilters = new Map();
  #trackListeners = new Set();
  #effectsListeners = new Set();
  #activeVideoEffects = false;
  #activeAudioEffects = false;
  #activePreviewVideo = null;
  #outputCanvas = null;
  #needsOutputCopy = false;
  #outputProfile = null;
  #snapshotCanvas = null;
  #snapshotCtx = null;
  #rvfcId = null;
  #rvfcVideo = null;
  #audioRestartSeq = 0;

  onTrackChange = null;
  onRegistryChange = null;

  addTrackChangeListener(fn) {
    this.#trackListeners.add(fn);
    return () => this.#trackListeners.delete(fn);
  }

  addEffectsChangeListener(fn) {
    this.#effectsListeners.add(fn);
    return () => this.#effectsListeners.delete(fn);
  }

  _notifyTrackChange(data) {
    try { this.onTrackChange?.(data); } catch {}
    for (const fn of this.#trackListeners) {
      try { fn(data); } catch {}
    }
  }

  _notifyEffectsChange(isActive) {
    for (const fn of this.#effectsListeners) {
      try { fn(isActive); } catch {}
    }
  }

  setActiveVideoElement(el) {
    this.#activePreviewVideo = el;
  }

  setOutputCanvas(el) {
    this.#outputCanvas = el;
    if (el) {
      this.#needsOutputCopy = true;
    }
  }

  /**
   * Configure target output constraints for video processing (e.g., { maxWidth, maxHeight, square, fps }).
   */
  setOutputProfile(profile) {
    this.#outputProfile = profile ? { ...profile } : null;
  }

  clearOutputProfile() {
    this.#outputProfile = null;
  }

  hasActiveVideoEffects() {
    return this.#activeVideoEffects;
  }

  setActiveVideoEffects(active) {
    const val = Boolean(active);
    if (this.#activeVideoEffects === val) return;
    this.#activeVideoEffects = val;
    this._restartVideoPipeline();
    this._notifyEffectsChange(this.#activeVideoEffects);
  }

  hasActiveAudioEffects() {
    return this.#activeAudioEffects;
  }

  setActiveAudioEffects(active) {
    const val = Boolean(active);
    if (this.#activeAudioEffects === val) return;
    this.#activeAudioEffects = val;
    this._restartAudioPipeline();
  }

  getProcessedCanvas() {
    return this.#canvas;
  }

  async installVideoPlugin(plugin) {
    if (this.#videoPlugins.length >= MAX_PLUGINS) throw new Error('Too many video plugins');
    const existingIdx = this.#videoPlugins.findIndex(p => p.id === plugin.id);
    if (existingIdx !== -1) {
      await this.#videoPlugins[existingIdx].destroy?.();
      this.#videoPlugins.splice(existingIdx, 1);
    }
    await plugin.init?.();
    this.#videoPlugins.push(plugin);
    this._restartVideoPipeline();
  }

  async removeVideoPlugin(pluginId) {
    const idx = this.#videoPlugins.findIndex(p => p.id === pluginId);
    if (idx === -1) return;
    await this.#videoPlugins[idx].destroy?.();
    this.#videoPlugins.splice(idx, 1);
    this._restartVideoPipeline();
  }

  async installAudioPlugin(plugin) {
    if (this.#audioPlugins.length >= MAX_PLUGINS) throw new Error('Too many audio plugins');
    const existingIdx = this.#audioPlugins.findIndex(p => p.id === plugin.id);
    if (existingIdx !== -1) {
      await this.#audioPlugins[existingIdx].destroy?.();
      this.#audioPlugins.splice(existingIdx, 1);
    }
    await plugin.init?.();
    this.#audioPlugins.push(plugin);
    this._restartAudioPipeline();
  }

  async removeAudioPlugin(pluginId) {
    const idx = this.#audioPlugins.findIndex(p => p.id === pluginId);
    if (idx === -1) return;
    await this.#audioPlugins[idx].destroy?.();
    this.#audioPlugins.splice(idx, 1);
    this._restartAudioPipeline();
  }

  setSourceTracks(videoTrack, audioTrack) {
    this.#rawVideoTrack = videoTrack;
    this.#rawAudioTrack = audioTrack;
    this._restartVideoPipeline();
    return this._restartAudioPipeline();
  }

  _cancelFrameLoop() {
    if (this.#animFrameId) {
      cancelAnimationFrame(this.#animFrameId);
      this.#animFrameId = null;
    }
    if (this.#rvfcId && this.#rvfcVideo && typeof this.#rvfcVideo.cancelVideoFrameCallback === 'function') {
      try { this.#rvfcVideo.cancelVideoFrameCallback(this.#rvfcId); } catch {}
    }
    this.#rvfcId = null;
    this.#rvfcVideo = null;
  }

  _computeTargetDimensions(srcW, srcH) {
    const profile = this.#outputProfile;
    if (!profile) return { width: srcW, height: srcH, sx: 0, sy: 0, sw: srcW, sh: srcH };

    if (profile.square) {
      const cropSize = Math.min(srcW, srcH);
      const sx = Math.floor((srcW - cropSize) / 2);
      const sy = Math.floor((srcH - cropSize) / 2);
      const maxDim = Math.min(profile.maxWidth || cropSize, profile.maxHeight || cropSize, cropSize);
      return { width: maxDim, height: maxDim, sx, sy, sw: cropSize, sh: cropSize };
    }

    let w = srcW;
    let h = srcH;
    let maxW = profile.maxWidth || srcW;
    let maxH = profile.maxHeight || srcH;
    if (profile.maxLongEdge && profile.maxShortEdge) {
      if (srcW >= srcH) {
        maxW = Math.min(maxW, profile.maxLongEdge);
        maxH = Math.min(maxH, profile.maxShortEdge);
      } else {
        maxW = Math.min(maxW, profile.maxShortEdge);
        maxH = Math.min(maxH, profile.maxLongEdge);
      }
    }
    if (w > maxW || h > maxH) {
      const scale = Math.min(maxW / w, maxH / h);
      w = Math.max(2, Math.round((w * scale) / 2) * 2);
      h = Math.max(2, Math.round((h * scale) / 2) * 2);
    }
    return { width: w, height: h, sx: 0, sy: 0, sw: srcW, sh: srcH };
  }

  clearSourceTracks() {
    this._cancelFrameLoop();
    this.#audioRestartSeq++;
    if (this.#processedVideoStream) {
      this.#processedVideoStream.getTracks().forEach(t => {
        try { t.stop(); } catch {}
      });
      this.#processedVideoStream = null;
    }
    if (this.#videoEl) {
      if (this.#videoEl.parentNode) {
        try { this.#videoEl.parentNode.removeChild(this.#videoEl); } catch {}
      }
      if (this.#videoEl.srcObject) {
        try {
          this.#videoEl.srcObject.getTracks().forEach(t => t.stop());
        } catch {}
        this.#videoEl.srcObject = null;
      }
    }
    if (this.#activePreviewVideo) {
      this.#activePreviewVideo = null;
    }
    this.#outputCanvas = null;
    if (this.#audioSource) {
      try { this.#audioSource.disconnect(); } catch {}
      this.#audioSource = null;
    }
    if (this.#audioDestination) {
      try { this.#audioDestination.disconnect(); } catch {}
      this.#audioDestination = null;
    }
    if (this.#audioContext) {
      try { this.#audioContext.close(); } catch {}
      this.#audioContext = null;
    }
    if (this.#rawVideoTrack) {
      try { this.#rawVideoTrack.stop(); } catch {}
      this.#rawVideoTrack = null;
    }
    if (this.#rawAudioTrack) {
      try { this.#rawAudioTrack.stop(); } catch {}
      this.#rawAudioTrack = null;
    }
    this.#processedAudioTrack = null;
    this._notifyTrackChange({
      videoTrack: null,
      audioTrack: null
    });
  }

  _restartVideoPipeline() {
    this._cancelFrameLoop();
    if (this.#processedVideoStream) {
      this.#processedVideoStream.getTracks().forEach(t => {
        if (t !== this.#rawVideoTrack) {
          try { t.stop(); } catch {}
        }
      });
      this.#processedVideoStream = null;
    }
    if (!this.#rawVideoTrack || !this.#activeVideoEffects || this.#videoPlugins.length === 0) {
      this.#processedVideoStream = this.#rawVideoTrack
        ? new MediaStream([this.#rawVideoTrack])
        : null;
      this._notifyTrackChange({
        videoTrack: this.getProcessedVideoTrack(),
        audioTrack: this.getProcessedAudioTrack()
      });
      return;
    }
    if (!this.#canvas) {
      this.#canvas = document.createElement('canvas');
      this.#ctx = this.#canvas.getContext('2d', { willReadFrequently: false });
    }
    if (!this.#snapshotCanvas) {
      this.#snapshotCanvas = document.createElement('canvas');
      this.#snapshotCtx = this.#snapshotCanvas.getContext('2d', { alpha: false, willReadFrequently: false });
    }
    // Only create/attach fallback hidden #videoEl when no active preview <video> is provided;
    // attaching the same camera MediaStreamTrack to two <video> elements stalls GStreamer on WebKitGTK (Linux).
    if (!this.#activePreviewVideo) {
      if (!this.#videoEl) {
        this.#videoEl = document.createElement('video');
        this.#videoEl.poster = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>";
        this.#videoEl.muted = true;
        this.#videoEl.playsInline = true;
        this.#videoEl.autoplay = true;
      }
      if (typeof document !== 'undefined' && !this.#videoEl.isConnected) {
        this.#videoEl.style.position = 'fixed';
        this.#videoEl.style.top = '-9999px';
        this.#videoEl.style.left = '-9999px';
        this.#videoEl.style.width = '1px';
        this.#videoEl.style.height = '1px';
        this.#videoEl.style.opacity = '0.001';
        this.#videoEl.style.pointerEvents = 'none';
        try { document.body.appendChild(this.#videoEl); } catch {}
      }
      if (!this.#videoEl.srcObject || this.#videoEl.srcObject.getVideoTracks()?.[0] !== this.#rawVideoTrack) {
        this.#videoEl.srcObject = new MediaStream([this.#rawVideoTrack]);
        this.#videoEl.play().catch(() => {});
      }
    } else if (this.#videoEl?.srcObject) {
      this.#videoEl.srcObject = null;
    }
    const settings = this.#rawVideoTrack.getSettings?.() || {};
    const initDims = this._computeTargetDimensions(settings.width || 1280, settings.height || 720);
    this.#canvas.width = initDims.width;
    this.#canvas.height = initDims.height;
    const targetFps = this.#outputProfile?.fps || 30;
    // Defer canvas.captureStream() until a MediaStream consumer (e.g. WebRTC call) actually requests it;
    // eager captureStream() on WebKitGTK (Linux) can stall or trap WebKitWebProcess.
    this.#processedVideoStream = null;

    let isRendering = false;
    let lastFrameTime = 0;
    const minIntervalMs = 1000 / targetFps;

    const scheduleNext = () => {
      if (!this.#rawVideoTrack || this.#rawVideoTrack.readyState === 'ended' || !this.#activeVideoEffects) return;
      this.#animFrameId = requestAnimationFrame((ts) => render(ts));
    };

    const render = async (ts = performance.now()) => {
      if (!this.#rawVideoTrack || this.#rawVideoTrack.readyState === 'ended' || !this.#activeVideoEffects) return;
      const liveVideo = (this.#activePreviewVideo && this.#activePreviewVideo.videoWidth > 0 && !this.#activePreviewVideo.paused)
        ? this.#activePreviewVideo
        : this.#videoEl;
      if (!liveVideo || !liveVideo.videoWidth || !liveVideo.videoHeight) {
        scheduleNext();
        return;
      }
      if (isRendering || (lastFrameTime > 0 && (ts - lastFrameTime) < (minIntervalMs - 2))) {
        scheduleNext();
        return;
      }
      lastFrameTime = ts;
      isRendering = true;
      try {
        const dims = this._computeTargetDimensions(liveVideo.videoWidth, liveVideo.videoHeight);
        if (this.#canvas.width !== dims.width || this.#canvas.height !== dims.height) {
          this.#canvas.width = dims.width;
          this.#canvas.height = dims.height;
        }

        const directVideo = this.#videoPlugins.length === 1
          && this.#videoPlugins[0]?.supportsDirectVideoInput
          && dims.sx === 0
          && dims.sy === 0
          && dims.sw === liveVideo.videoWidth
          && dims.sh === liveVideo.videoHeight;

        let source;
        if (directVideo) {
          source = liveVideo;
        } else {
          if (this.#snapshotCanvas.width !== dims.width || this.#snapshotCanvas.height !== dims.height) {
            this.#snapshotCanvas.width = dims.width;
            this.#snapshotCanvas.height = dims.height;
          }
          // Freeze the exact video frame once before running synchronous ML/effects so face and mask stay 100% in sync
          this.#snapshotCtx.drawImage(
            liveVideo,
            dims.sx, dims.sy, dims.sw, dims.sh,
            0, 0, dims.width, dims.height
          );
          this.#snapshotCanvas.videoWidth = dims.width;
          this.#snapshotCanvas.videoHeight = dims.height;
          source = this.#snapshotCanvas;
        }
        let frameHandled = false;
        let anyHandlerChanged = false;
        for (const plugin of this.#videoPlugins) {
          if (plugin.processVideoFrame) {
            try {
              const res = await plugin.processVideoFrame(source, this.#canvas, this.#ctx);
              if (res === true || res?.handled) {
                frameHandled = true;
                if (!res?.unchanged) anyHandlerChanged = true;
              } else if (res && res !== source) {
                source = res;
                anyHandlerChanged = true;
              }
            } catch {}
          }
        }
        if (!frameHandled && source && source !== this.#canvas) {
          anyHandlerChanged = true;
          if (source instanceof HTMLVideoElement || source instanceof HTMLCanvasElement || source instanceof ImageBitmap) {
            try {
              this.#ctx.drawImage(source, 0, 0, this.#canvas.width, this.#canvas.height);
            } catch {}
          }
        }
        const frameUnchanged = frameHandled && !anyHandlerChanged;
        if (this.#outputCanvas && (!frameUnchanged || this.#needsOutputCopy)) {
          if (this.#outputCanvas.width !== this.#canvas.width || this.#outputCanvas.height !== this.#canvas.height) {
            this.#outputCanvas.width = this.#canvas.width;
            this.#outputCanvas.height = this.#canvas.height;
          }
          const outCtx = this.#outputCanvas.getContext('2d');
          if (outCtx) {
            outCtx.drawImage(this.#canvas, 0, 0);
            this.#needsOutputCopy = false;
          }
        }
      } finally {
        isRendering = false;
        scheduleNext();
      }
    };
    this.#animFrameId = requestAnimationFrame((ts) => render(ts));
    const self = this;
    this._notifyTrackChange({
      get videoTrack() { return self.getProcessedVideoTrack(); },
      get audioTrack() { return self.getProcessedAudioTrack(); }
    });
  }

  async _restartAudioPipeline() {
    const seq = ++this.#audioRestartSeq;
    if (this.#audioSource) {
      try { this.#audioSource.disconnect(); } catch {}
      this.#audioSource = null;
    }
    if (this.#audioDestination) {
      try { this.#audioDestination.disconnect(); } catch {}
      this.#audioDestination = null;
    }
    if (!this.#rawAudioTrack || !this.#activeAudioEffects || this.#audioPlugins.length === 0) {
      if (this.#audioContext) {
        try { this.#audioContext.close(); } catch {}
        this.#audioContext = null;
      }
      this.#processedAudioTrack = this.#rawAudioTrack;
      this._notifyTrackChange({
        videoTrack: this.getProcessedVideoTrack(),
        audioTrack: this.getProcessedAudioTrack()
      });
      return;
    }
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!this.#audioContext || this.#audioContext.state === 'closed') {
        this.#audioContext = new AudioCtx({ latencyHint: 'interactive' });
      }
      if (this.#audioContext.state === 'suspended') {
        await this.#audioContext.resume().catch(() => {});
      }
      for (const plugin of this.#audioPlugins) {
        if (plugin.prepareAudio) {
          try {
            await plugin.prepareAudio(this.#audioContext);
          } catch {}
        }
      }
      if (seq !== this.#audioRestartSeq || !this.#rawAudioTrack || !this.#activeAudioEffects) return;

      this.#audioSource = this.#audioContext.createMediaStreamSource(new MediaStream([this.#rawAudioTrack]));
      this.#audioDestination = this.#audioContext.createMediaStreamDestination();
      let currentNode = this.#audioSource;
      for (const plugin of this.#audioPlugins) {
        if (plugin.processAudio) {
          try {
            currentNode = plugin.processAudio(this.#audioContext, currentNode) || currentNode;
          } catch {}
        }
      }
      currentNode.connect(this.#audioDestination);
      this.#processedAudioTrack = this.#audioDestination.stream.getAudioTracks()[0] || null;
    } catch {
      this.#processedAudioTrack = this.#rawAudioTrack;
    }
    const self = this;
    this._notifyTrackChange({
      get videoTrack() { return self.getProcessedVideoTrack(); },
      get audioTrack() { return self.getProcessedAudioTrack(); }
    });
  }

  restartAudioPipeline() {
    this._restartAudioPipeline();
  }

  _ensureProcessedVideoStream() {
    if (this.#processedVideoStream) return this.#processedVideoStream;
    if (!this.#canvas || !this.#rawVideoTrack || !this.#activeVideoEffects || this.#videoPlugins.length === 0) {
      return this.#rawVideoTrack ? new MediaStream([this.#rawVideoTrack]) : null;
    }
    const targetFps = this.#outputProfile?.fps || 30;
    try {
      this.#processedVideoStream = this.#canvas.captureStream(targetFps);
    } catch {
      this.#processedVideoStream = new MediaStream([this.#rawVideoTrack]);
    }
    return this.#processedVideoStream;
  }

  getProcessedVideoStream() {
    if ((!this.#activeVideoEffects || this.#videoPlugins.length === 0) && this.#rawVideoTrack) {
      return new MediaStream([this.#rawVideoTrack]);
    }
    return this._ensureProcessedVideoStream();
  }

  getProcessedVideoTrack() {
    if (!this.#activeVideoEffects || this.#videoPlugins.length === 0) {
      return this.#rawVideoTrack;
    }
    return this._ensureProcessedVideoStream()?.getVideoTracks()[0] || this.#rawVideoTrack;
  }

  getProcessedAudioTrack() {
    if (!this.#activeAudioEffects || this.#audioPlugins.length === 0) {
      return this.#rawAudioTrack;
    }
    return this.#processedAudioTrack || this.#rawAudioTrack;
  }

  hasActiveProcessors() {
    return this.#videoPlugins.length > 0 || this.#audioPlugins.length > 0;
  }

  registerMask(mask) {
    if (!mask?.id) return;
    this.#customMasks.set(mask.id, mask);
    this.onRegistryChange?.();
  }

  unregisterMask(id) {
    this.#customMasks.delete(id);
    this.onRegistryChange?.();
  }

  registerBackground(bg) {
    if (!bg?.id) return;
    this.#customBackgrounds.set(bg.id, bg);
    this.onRegistryChange?.();
  }

  unregisterBackground(id) {
    this.#customBackgrounds.delete(id);
    this.onRegistryChange?.();
  }

  registerVoiceFilter(vf) {
    if (!vf?.id) return;
    this.#customVoiceFilters.set(vf.id, vf);
    this.onRegistryChange?.();
  }

  unregisterVoiceFilter(id) {
    this.#customVoiceFilters.delete(id);
    this.onRegistryChange?.();
  }

  getCustomEffects() {
    return {
      masks: Array.from(this.#customMasks.values()),
      backgrounds: Array.from(this.#customBackgrounds.values()),
      voiceFilters: Array.from(this.#customVoiceFilters.values()),
    };
  }

  async teardown() {
    this.clearSourceTracks();
    for (const p of [...this.#videoPlugins, ...this.#audioPlugins]) {
      try { await p.destroy?.(); } catch {}
    }
    this.#videoPlugins = [];
    this.#audioPlugins = [];
    this.#customMasks.clear();
    this.#customBackgrounds.clear();
    this.#customVoiceFilters.clear();
    if (this.#videoEl) {
      this.#videoEl = null;
    }
    this.#canvas = null;
    this.#ctx = null;
    this.#snapshotCanvas = null;
    this.#snapshotCtx = null;
    this.#outputProfile = null;
    this.onTrackChange = null;
    this.onRegistryChange = null;
  }

  listVideoPlugins() { return this.#videoPlugins.map(p => ({ id: p.id, name: p.name })); }
  listAudioPlugins() { return this.#audioPlugins.map(p => ({ id: p.id, name: p.name })); }
}

export const mediaPipeline = new MediaPipelineHost();
