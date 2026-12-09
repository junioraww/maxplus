import { renderStoryLayersToCanvas } from '$lib/utils/storyCompositor';

function sanitizeMp4EditList(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  for (let i = 0; i <= bytes.length - 4; i++) {
    if (bytes[i] === 0x65 && bytes[i + 1] === 0x64 && bytes[i + 2] === 0x74 && bytes[i + 3] === 0x73) {
      bytes[i] = 0x66;
      bytes[i + 1] = 0x72;
      bytes[i + 2] = 0x65;
      bytes[i + 3] = 0x65;
    }
  }
}

export async function cropVideoToMp4(videoEl, options = {}) {
  const {
    cropX = 0,
    cropY = 0,
    cropSize = Math.min(videoEl.videoWidth || 480, videoEl.videoHeight || 480),
    cropWidth = null,
    cropHeight = null,
    targetWidth = null,
    targetHeight = null,
    startSec = 0,
    endSec = videoEl.duration || 1,
    targetFps = 24,
    onProgress = null,
  } = options;

  const actualCropW = cropWidth ?? cropSize;
  const actualCropH = cropHeight ?? cropSize;
  const width = targetWidth ?? (cropWidth ? cropWidth : 480);
  const height = targetHeight ?? (cropHeight ? cropHeight : 480);
  const duration = Math.max(0.1, endSec - startSec);
  const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
  const targetSampleRate = 48000;

  let audioPcm = null;
  if ((options.audioFile instanceof Blob || (videoEl && videoEl.src)) && !options.muted) {
    try {
      const targetLength = Math.max(1, Math.round(duration * targetSampleRate));
      const offlineCtx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(
        1,
        targetLength,
        targetSampleRate
      );
      const decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
      let connectedAny = false;

      if (videoEl && videoEl.src) {
        try {
          const res = await fetch(videoEl.src);
          const raw = await res.arrayBuffer();
          const decoded = await decodeCtx.decodeAudioData(raw.slice(0));
          const srcNode = offlineCtx.createBufferSource();
          srcNode.buffer = decoded;
          srcNode.connect(offlineCtx.destination);
          srcNode.start(0, startSec, duration);
          connectedAny = true;
        } catch {}
      }

      if (options.audioFile instanceof Blob) {
        try {
          const audioRaw = await options.audioFile.arrayBuffer();
          const audioDecoded = await decodeCtx.decodeAudioData(audioRaw.slice(0));
          const musicNode = offlineCtx.createBufferSource();
          musicNode.buffer = audioDecoded;
          musicNode.loop = true;
          musicNode.connect(offlineCtx.destination);
          musicNode.start(0, 0, duration);
          connectedAny = true;
        } catch {}
      }

      decodeCtx.close().catch(() => {});
      if (connectedAny) {
        const rendered = await offlineCtx.startRendering();
        audioPcm = rendered.getChannelData(0);
      }
    } catch {}
  } else if (options.audioFile instanceof Blob && options.muted) {
    try {
      const targetLength = Math.max(1, Math.round(duration * targetSampleRate));
      const offlineCtx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(
        1,
        targetLength,
        targetSampleRate
      );
      const decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
      const audioRaw = await options.audioFile.arrayBuffer();
      const audioDecoded = await decodeCtx.decodeAudioData(audioRaw.slice(0));
      decodeCtx.close().catch(() => {});
      const musicNode = offlineCtx.createBufferSource();
      musicNode.buffer = audioDecoded;
      musicNode.loop = true;
      musicNode.connect(offlineCtx.destination);
      musicNode.start(0, 0, duration);
      const rendered = await offlineCtx.startRendering();
      audioPcm = rendered.getChannelData(0);
    } catch {}
  }

  const encodedAudioChunks = [];
  if (typeof AudioEncoder !== 'undefined' && audioPcm && audioPcm.length > 0) {
    try {
      const audioConfig = {
        codec: 'mp4a.40.2',
        numberOfChannels: 1,
        sampleRate: targetSampleRate,
        bitrate: 96000,
      };
      const isSupported = await AudioEncoder.isConfigSupported(audioConfig);
      if (isSupported && isSupported.supported) {
        const audioEncoder = new AudioEncoder({
          output: (chunk, meta) => encodedAudioChunks.push({ chunk, meta }),
          error: (e) => console.error('[videoEncoder] AudioEncoder error:', e),
        });
        await audioEncoder.configure(audioConfig);

        const frameSize = 1024;
        const totalAudioSamples = audioPcm.length;

        for (let offset = 0; offset < totalAudioSamples; offset += frameSize) {
          const count = Math.min(frameSize, totalAudioSamples - offset);
          const chunk = new Float32Array(frameSize);
          chunk.set(audioPcm.subarray(offset, offset + count));

          const audioData = new AudioData({
            format: 'f32-planar',
            sampleRate: targetSampleRate,
            numberOfFrames: frameSize,
            numberOfChannels: 1,
            timestamp: Math.round((offset / targetSampleRate) * 1_000_000),
            data: chunk,
          });
          audioEncoder.encode(audioData);
          audioData.close();
        }

        await audioEncoder.flush();
        audioEncoder.close();
      }
    } catch {
      encodedAudioChunks.length = 0;
    }
  }

  const hasValidAudio = encodedAudioChunks.length > 0;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
      frameRate: targetFps,
    },
    ...(hasValidAudio
      ? {
          audio: {
            codec: 'aac',
            numberOfChannels: 1,
            sampleRate: targetSampleRate,
          },
        }
      : {}),
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  if (!canvas) {
    return await createMinimalMp4(width, height, Math.round(duration * 1000));
  }
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });

  let overlayCanvas = null;
  if (
    (options.layers && options.layers.length > 0) ||
    (Array.isArray(options.doodleStrokes) && options.doodleStrokes.length > 0) ||
    (options.doodleCanvas && typeof options.doodleCanvas.hasContent === 'function' && options.doodleCanvas.hasContent()) ||
    options.doodleImage
  ) {
    try {
      overlayCanvas = document.createElement('canvas');
      overlayCanvas.width = width;
      overlayCanvas.height = height;
      const overlayCtx = overlayCanvas.getContext('2d');
      await renderStoryLayersToCanvas(
        overlayCtx,
        options.layers || [],
        width,
        height,
        options.previewWidth || 360,
        options.doodleCanvas || null,
        options.cropRect || null,
        options.doodleImage || null,
        options.doodleStrokes || null,
      );
    } catch {}
  }

  let webCodecsSupported = false;
  let videoEncoderConfig = {
    codec: 'avc1.42001f',
    width,
    height,
    bitrate: 1_200_000,
    framerate: targetFps,
  };
  if (typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined') {
    const candidateCodecs =
      width * height > 921600
        ? ['avc1.420028', 'avc1.4d0028', 'avc1.42001f']
        : ['avc1.42001f', 'avc1.420028', 'avc1.4d0028'];
    for (const codec of candidateCodecs) {
      const cfg = {
        codec,
        width,
        height,
        bitrate: 1_200_000,
        framerate: targetFps,
      };
      try {
        const support = await VideoEncoder.isConfigSupported(cfg);
        if (support?.supported) {
          videoEncoderConfig = cfg;
          webCodecsSupported = true;
          break;
        }
      } catch {}
    }
  }

  if (webCodecsSupported) {
    let encoderError = null;
    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (e) => {
        encoderError = e || new Error('VideoEncoder error');
        console.error('[videoEncoder] VideoEncoder error:', e);
      },
    });

    await videoEncoder.configure(videoEncoderConfig);

    const offscreenVideo = document.createElement('video');
    offscreenVideo.poster = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>";
    offscreenVideo.crossOrigin = 'anonymous';
    offscreenVideo.muted = true;
    offscreenVideo.playsInline = true;
    offscreenVideo.preload = 'auto';
    offscreenVideo.style.cssText =
      'position:fixed;left:0;top:0;width:32px;height:32px;opacity:0.005;pointer-events:none;z-index:-1;';
    if (typeof document !== 'undefined' && document.body) {
      document.body.appendChild(offscreenVideo);
    }

    const seekVideoTo = (vid, timeSec) =>
      new Promise((resolve) => {
        if (Math.abs((vid.currentTime || 0) - timeSec) < 0.01 && !vid.seeking && vid.readyState >= 2) {
          requestAnimationFrame(() => resolve());
          return;
        }
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          vid.removeEventListener('seeked', onSeeked);
          requestAnimationFrame(() => resolve());
        };
        const onSeeked = () => done();
        const timer = setTimeout(done, 350);
        vid.addEventListener('seeked', onSeeked, { once: true });
        try {
          vid.currentTime = timeSec;
        } catch {
          done();
        }
      });

    try {
      offscreenVideo.src = videoEl.src;

      await new Promise((resolve) => {
        if (offscreenVideo.readyState >= 2) {
          resolve();
          return;
        }
        offscreenVideo.onloadeddata = () => resolve();
        offscreenVideo.oncanplay = () => resolve();
        offscreenVideo.onerror = () => resolve();
        setTimeout(resolve, 4000);
      });

      const keyInterval = targetFps * 2;
      let frameIdx = 0;
      const totalFrames = Math.max(1, Math.round(duration * targetFps));

      const isNon916Story = width === 720 && height === 1280 && Math.abs(actualCropW / actualCropH - 9 / 16) > 0.02;
      const cropAspect = actualCropW / actualCropH;
      let fitW = width;
      let fitH = width / cropAspect;
      if (fitH > height) {
        fitH = height;
        fitW = height * cropAspect;
      }
      const posX = (width - fitW) / 2;
      const posY = (height - fitH) / 2;

      while (frameIdx < totalFrames && !encoderError) {
        const t = Math.min(endSec, startSec + frameIdx / targetFps);
        await seekVideoTo(offscreenVideo, t);

        const srcVideo =
          offscreenVideo.videoWidth > 0 && offscreenVideo.videoHeight > 0 && offscreenVideo.readyState >= 2
            ? offscreenVideo
            : videoEl;

        ctx.clearRect(0, 0, width, height);

        if (isNon916Story) {
          ctx.save();
          ctx.filter = 'blur(20px)';
          ctx.drawImage(srcVideo, cropX, cropY, actualCropW, actualCropH, -20, -20, width + 40, height + 40);
          ctx.filter = 'none';
          ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
          ctx.fillRect(0, 0, width, height);
          ctx.restore();
        }

        if (options.filterCss && options.filterCss !== 'none') {
          ctx.filter = options.filterCss;
        }

        if (isNon916Story) {
          ctx.drawImage(srcVideo, cropX, cropY, actualCropW, actualCropH, posX, posY, fitW, fitH);
        } else {
          ctx.drawImage(srcVideo, cropX, cropY, actualCropW, actualCropH, 0, 0, width, height);
        }
        ctx.filter = 'none';

        if (overlayCanvas) {
          ctx.drawImage(overlayCanvas, 0, 0, width, height);
        }

        const frame = new VideoFrame(canvas, {
          timestamp: Math.round(frameIdx * (1_000_000 / targetFps)),
          duration: Math.round(1_000_000 / targetFps),
        });

        videoEncoder.encode(frame, { keyFrame: frameIdx % keyInterval === 0 });
        frame.close();
        frameIdx++;
        if (typeof onProgress === 'function') {
          onProgress(Math.min(1, frameIdx / totalFrames));
        }
        if (frameIdx % 4 === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      if (!encoderError) {
        await Promise.race([
          videoEncoder.flush(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('VideoEncoder flush timeout')), 10000)),
        ]);
      }
      try {
        if (videoEncoder.state !== 'closed') videoEncoder.close();
      } catch {}
      if (encoderError) throw encoderError;
    } finally {
      try {
        offscreenVideo.pause();
        offscreenVideo.srcObject = null;
        offscreenVideo.removeAttribute('src');
        offscreenVideo.load();
        offscreenVideo.remove();
      } catch {}
    }
  } else if (typeof MediaRecorder !== 'undefined' && typeof canvas.captureStream === 'function') {
    const recVideo = document.createElement('video');
    recVideo.crossOrigin = 'anonymous';
    recVideo.muted = Boolean(options.muted);
    recVideo.playsInline = true;
    recVideo.preload = 'auto';
    recVideo.style.cssText =
      'position:fixed;left:0;top:0;width:32px;height:32px;opacity:0.005;pointer-events:none;z-index:-1;';
    document.body.appendChild(recVideo);

    try {
      recVideo.src = videoEl.src;
      await new Promise((resolve) => {
        if (recVideo.readyState >= 2) {
          resolve();
          return;
        }
        recVideo.onloadeddata = () => resolve();
        recVideo.oncanplay = () => resolve();
        recVideo.onerror = () => resolve();
        setTimeout(resolve, 4000);
      });
      recVideo.currentTime = startSec;
      await new Promise((resolve) => {
        recVideo.addEventListener('seeked', resolve, { once: true });
        setTimeout(resolve, 350);
      });

      const canvasStream = canvas.captureStream(targetFps);
      const streamTracks = [...canvasStream.getVideoTracks()];
      if (!options.muted && typeof recVideo.captureStream === 'function') {
        try {
          const mediaStream = recVideo.captureStream();
          mediaStream.getAudioTracks().forEach((t) => streamTracks.push(t));
        } catch {}
      }
      const stream = new MediaStream(streamTracks);
      const mimeTypes = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp8', 'video/webm'];
      const chosenMime = mimeTypes.find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const chunks = [];
      const recorder = new MediaRecorder(stream, chosenMime ? { mimeType: chosenMime } : {});
      recorder.ondataavailable = (e) => {
        if (e.data?.size > 0) chunks.push(e.data);
      };

      const stopped = new Promise((resolve) => {
        recorder.onstop = resolve;
        setTimeout(resolve, 2500);
      });
      recorder.start(200);
      await recVideo.play().catch(() => {});

      await new Promise((resolve) => {
        let rafId = 0;
        const step = () => {
          const cur = recVideo.currentTime;
          if (typeof onProgress === 'function') {
            onProgress(Math.min(1, Math.max(0, (cur - startSec) / duration)));
          }
          ctx.clearRect(0, 0, width, height);
          if (options.filterCss && options.filterCss !== 'none') {
            ctx.filter = options.filterCss;
          }
          ctx.drawImage(recVideo, cropX, cropY, actualCropW, actualCropH, 0, 0, width, height);
          ctx.filter = 'none';
          if (overlayCanvas) {
            ctx.drawImage(overlayCanvas, 0, 0, width, height);
          }
          if (recVideo.ended || cur >= endSec) {
            resolve();
            return;
          }
          rafId = requestAnimationFrame(step);
        };
        rafId = requestAnimationFrame(step);
        setTimeout(() => {
          cancelAnimationFrame(rafId);
          resolve();
        }, Math.round((duration + 1.5) * 1000));
      });

      recVideo.pause();
      if (recorder.state !== 'inactive') recorder.stop();
      await stopped;
      const outMime = chosenMime ? chosenMime.split(';')[0] : 'video/mp4';
      const blob = new Blob(chunks, { type: outMime });
      const recBytes = new Uint8Array(await blob.arrayBuffer());
      recBytes.outputMime = outMime;
      recBytes.outputExt = outMime.includes('webm') ? 'webm' : 'mp4';
      return recBytes;
    } finally {
      try {
        recVideo.pause();
        recVideo.removeAttribute('src');
        recVideo.load();
        recVideo.remove();
      } catch {}
    }
  }

  for (const item of encodedAudioChunks) {
    muxer.addAudioChunk(item.chunk, item.meta);
  }

  muxer.finalize();
  const outBytes = new Uint8Array(target.buffer);
  sanitizeMp4EditList(outBytes);
  return outBytes;
}

export async function createMinimalMp4(width = 480, height = 480, durationMs = 1000) {
  const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
      frameRate: 30,
    },
    audio: {
      codec: 'aac',
      numberOfChannels: 1,
      sampleRate: 48000,
    },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  const dummyAvcKeyframe = new Uint8Array([
    0x00, 0x00, 0x00, 0x18, 0x67, 0x42, 0x00, 0x1f,
    0x96, 0x54, 0x07, 0x80, 0x22, 0x5e, 0x58, 0x40,
    0x00, 0x00, 0x00, 0x04, 0x68, 0xce, 0x3c, 0x80,
    0x00, 0x00, 0x00, 0x05, 0x65, 0x88, 0x84, 0x00, 0x10,
  ]);

  const meta = {
    decoderConfig: {
      codec: 'avc1.42001f',
      codedWidth: width,
      codedHeight: height,
      colorSpace: {},
    },
  };

  const dummyAacFrame = new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]);
  const audioMeta = {
    decoderConfig: {
      codec: 'mp4a.40.2',
      numberOfChannels: 1,
      sampleRate: 48000,
      description: new Uint8Array([0x11, 0x88]),
    },
  };

  muxer.addVideoChunkRaw(dummyAvcKeyframe, 'key', 0, Math.round(durationMs * 1000), meta);
  muxer.addAudioChunkRaw(dummyAacFrame, 'key', 0, Math.round(durationMs * 1000), audioMeta);
  muxer.finalize();

  const bytes = new Uint8Array(target.buffer);
  sanitizeMp4EditList(bytes);
  return bytes;
}

export async function convertVideoBlobToMp4(blob, options = {}) {
  if (typeof document === 'undefined') {
    return await createMinimalMp4(480, 480, 1000);
  }
  const url = URL.createObjectURL(blob);
  const videoEl = document.createElement('video');
  videoEl.poster = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>";
  videoEl.crossOrigin = 'anonymous';
  videoEl.preload = 'auto';
  videoEl.src = url;
  videoEl.muted = true;
  videoEl.playsInline = true;

  try {
    await new Promise((resolve, reject) => {
      videoEl.onloadedmetadata = () => resolve();
      videoEl.onerror = (e) => reject(e);
      setTimeout(resolve, 3000);
    });

    const outBytes = await cropVideoToMp4(videoEl, {
      blob,
      startSec: options.startSec ?? 0,
      endSec: options.endSec ?? videoEl.duration,
      ...options,
    });
    return outBytes;
  } finally {
    URL.revokeObjectURL(url);
  }
}
