import { SR } from '../src/synth.js';

let sharedCtx = null;

function getContext() {
  if (!sharedCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error('Web Audio is not supported in this browser.');
    sharedCtx = new AudioCtx();
  }
  return sharedCtx;
}

export async function ensureAudioContext() {
  const ctx = getContext();
  if (ctx.state !== 'running') {
    // Call resume synchronously within the caller's gesture turn for Safari.
    const resuming = ctx.resume().catch(() => {});
    await Promise.race([
      resuming,
      new Promise((resolve) => setTimeout(resolve, 500)),
    ]);
  }
  return ctx;
}

let activeToken = 0;
let activeSource = null;
let activeRaf = 0;
let activeTimer = 0;
let activeOnEnd = null;

export function stopPlayback() {
  activeToken++;
  if (activeRaf) {
    cancelAnimationFrame(activeRaf);
    activeRaf = 0;
  }
  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = 0;
  }
  if (activeSource) {
    const src = activeSource;
    activeSource = null;
    src.onended = null;
    try {
      src.stop();
    } catch {
      // Ignore if already stopped.
    }
    try {
      src.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
  }
  if (activeOnEnd) {
    const cb = activeOnEnd;
    activeOnEnd = null;
    cb(false);
  }
}

function playBufferInternal(ctx, samples, sampleRate, token, { onProgress, onComplete }) {
  const len = Math.max(1, samples.length);
  const safeRate = Math.max(3000, Math.min(384000, Math.round(sampleRate || SR)));
  const buf = ctx.createBuffer(1, len, safeRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    const v = samples[i];
    ch[i] = v > 1 ? 1 : v < -1 ? -1 : v;
  }

  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  activeSource = src;

  const duration = len / safeRate;
  const startTime = ctx.currentTime;

  const tick = () => {
    if (token !== activeToken) return;
    const elapsed = Math.max(0, Math.min(duration, ctx.currentTime - startTime));
    if (onProgress) onProgress(elapsed);
    if (elapsed < duration) {
      activeRaf = requestAnimationFrame(tick);
    }
  };

  src.onended = () => {
    if (token !== activeToken) return;
    if (activeRaf) {
      cancelAnimationFrame(activeRaf);
      activeRaf = 0;
    }
    activeSource = null;
    if (onComplete) onComplete();
  };

  try {
    src.start();
    activeRaf = requestAnimationFrame(tick);
  } catch {
    activeSource = null;
    if (onComplete) onComplete();
  }
}

export async function playSamples(samples, { sampleRate = SR, onProgress, onEnd } = {}) {
  stopPlayback();
  if (!samples || !samples.length) {
    if (onEnd) onEnd(false);
    return;
  }
  const token = ++activeToken;
  activeOnEnd = onEnd || null;

  let ctx;
  try {
    ctx = await ensureAudioContext();
  } catch {
    if (token === activeToken) {
      activeOnEnd = null;
      if (onEnd) onEnd(false);
    }
    return;
  }
  if (token !== activeToken) return;
  if (ctx.state !== 'running') {
    activeOnEnd = null;
    if (onEnd) onEnd(false);
    return;
  }

  playBufferInternal(ctx, samples, sampleRate, token, {
    onProgress,
    onComplete() {
      if (token !== activeToken) return;
      const cb = activeOnEnd;
      activeOnEnd = null;
      if (cb) cb(true);
    },
  });
}

export async function playAB(targetSamples, recSamples, { onPhase, onProgress, onEnd } = {}) {
  stopPlayback();
  if (!targetSamples || !targetSamples.length || !recSamples || !recSamples.length) {
    if (onEnd) onEnd(false);
    return;
  }
  const token = ++activeToken;
  activeOnEnd = onEnd || null;

  let ctx;
  try {
    ctx = await ensureAudioContext();
  } catch {
    if (token === activeToken) {
      activeOnEnd = null;
      if (onEnd) onEnd(false);
    }
    return;
  }
  if (token !== activeToken) return;
  if (ctx.state !== 'running') {
    activeOnEnd = null;
    if (onEnd) onEnd(false);
    return;
  }

  if (onPhase) onPhase('target');
  playBufferInternal(ctx, targetSamples, SR, token, {
    onProgress: (t) => {
      if (onProgress) onProgress('target', t);
    },
    onComplete() {
      if (token !== activeToken) return;
      if (onProgress) onProgress(null, null);
      activeTimer = setTimeout(() => {
        activeTimer = 0;
        if (token !== activeToken) return;
        if (onPhase) onPhase('recreation');
        playBufferInternal(ctx, recSamples, SR, token, {
          onProgress: (t) => {
            if (onProgress) onProgress('recreation', t);
          },
          onComplete() {
            if (token !== activeToken) return;
            const cb = activeOnEnd;
            activeOnEnd = null;
            if (cb) cb(true);
          },
        });
      }, 180);
    },
  });
}

export async function decodeAudioArrayBuffer(arrayBuffer) {
  const ctx = getContext();
  // Copy buffer because decodeAudioData detaches its input in some engines.
  const copy = arrayBuffer.slice(0);
  const audioBuffer = await new Promise((resolve, reject) => {
    let settled = false;
    const ok = (buf) => {
      if (!settled) {
        settled = true;
        resolve(buf);
      }
    };
    const bad = (err) => {
      if (!settled) {
        settled = true;
        reject(err || new Error('Failed to decode audio.'));
      }
    };
    try {
      const maybePromise = ctx.decodeAudioData(copy, ok, bad);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(ok, bad);
      }
    } catch (err) {
      bad(err);
    }
  });

  const len = audioBuffer.length;
  const chCount = audioBuffer.numberOfChannels;
  const mono = new Float32Array(len);
  if (chCount === 1) {
    mono.set(audioBuffer.getChannelData(0));
  } else {
    const scale = 1 / chCount;
    for (let c = 0; c < chCount; c++) {
      const data = audioBuffer.getChannelData(c);
      for (let i = 0; i < len; i++) {
        mono[i] += data[i] * scale;
      }
    }
  }
  return {
    samples: mono,
    sampleRate: audioBuffer.sampleRate,
    duration: audioBuffer.duration,
  };
}

const WORKLET_CODE = `
class CaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) {
      this.port.postMessage(new Float32Array(ch));
    }
    return true;
  }
}
registerProcessor('squawkbox-capture', CaptureProcessor);
`;

const workletReady = new WeakSet();

function pickRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const type of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {
      // Continue trying.
    }
  }
  return '';
}

export async function startMicRecording({ maxSeconds = 3, isCancelled = () => false, onLevel, onTime, onComplete, onError }) {
  stopPlayback();

  if (!window.isSecureContext) {
    onError('Microphone recording requires HTTPS or localhost.');
    return null;
  }

  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    onError('Microphone recording is not available in this browser.');
    return null;
  }

  // Wake audio context synchronously inside the click gesture (required by Safari).
  try {
    const ctx = getContext();
    if (ctx.state !== 'running') {
      ctx.resume().catch(() => {});
    }
  } catch {
    onError('Web Audio is not supported in this browser.');
    return null;
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
  } catch (err) {
    const name = err && err.name ? err.name : '';
    if (name === 'OverconstrainedError' || name === 'TypeError') {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (fallbackErr) {
        err = fallbackErr;
      }
    }
    if (!stream) {
      const errName = err && err.name ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || errName === 'SecurityError') {
        onError('Microphone access was denied.');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        onError('No microphone was found.');
      } else if (errName === 'NotReadableError' || errName === 'AbortError') {
        onError('Your microphone is busy or unavailable.');
      } else {
        onError('Could not access the microphone.');
      }
      return null;
    }
  }

  // From here on the microphone is live, so every way out has to switch it off.
  const release = () => stream.getTracks().forEach((t) => t.stop());
  try {
    const recorder = isCancelled() ? null : await capture(stream, release, { maxSeconds, onLevel, onTime, onComplete, onError });
    if (recorder && isCancelled()) {
      recorder.cancel();
      return null;
    }
    if (!recorder) release();
    return recorder;
  } catch {
    release();
    onError('Could not start audio input.');
    return null;
  }
}

async function capture(stream, release, { maxSeconds, onLevel, onTime, onComplete, onError }) {
  const ctx = await ensureAudioContext();
  if (ctx.state !== 'running') {
    throw new Error('Audio context could not start.');
  }

  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  const meterBuf = new Float32Array(analyser.fftSize);
  source.connect(analyser);

  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;
  silentGain.connect(ctx.destination);

  const chunks = [];
  let totalSamples = 0;
  const maxSamples = Math.ceil(maxSeconds * ctx.sampleRate);
  let captureNode = null;
  let mediaRecorder = null;
  let mediaBlobs = [];
  let workletUrl = null;
  let stopped = false;
  let cancelled = false;
  let rafId = 0;

  const cleanup = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    try {
      source.disconnect();
    } catch {
      // Ignore.
    }
    try {
      analyser.disconnect();
    } catch {
      // Ignore.
    }
    if (captureNode) {
      if (captureNode.port) {
        captureNode.port.onmessage = null;
      }
      if ('onaudioprocess' in captureNode) {
        captureNode.onaudioprocess = null;
      }
      try {
        captureNode.disconnect();
      } catch {
        // Ignore.
      }
      captureNode = null;
    }
    try {
      silentGain.disconnect();
    } catch {
      // Ignore.
    }
    if (workletUrl) {
      URL.revokeObjectURL(workletUrl);
      workletUrl = null;
    }
    release();
  };

  const finishPcm = () => {
    if (stopped) return;
    stopped = true;
    cleanup();
    const outLen = Math.min(totalSamples, maxSamples);
    const merged = new Float32Array(outLen);
    let offset = 0;
    for (const chunk of chunks) {
      const take = Math.min(chunk.length, outLen - offset);
      if (take <= 0) break;
      merged.set(chunk.subarray(0, take), offset);
      offset += take;
    }
    onComplete({
      samples: merged,
      sampleRate: ctx.sampleRate,
      duration: outLen / ctx.sampleRate,
    });
  };

  const finishMediaRecorder = () => {
    if (stopped) return;
    stopped = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try {
        mediaRecorder.stop();
      } catch {
        cleanup();
        onError('Could not finish microphone recording.');
      }
    } else {
      cleanup();
    }
  };

  let mode = 'none'; // 'worklet' | 'script' | 'media'
  if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
    try {
      if (!workletReady.has(ctx)) {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        workletUrl = URL.createObjectURL(blob);
        await ctx.audioWorklet.addModule(workletUrl);
        workletReady.add(ctx);
      }
      const node = new AudioWorkletNode(ctx, 'squawkbox-capture');
      node.port.onmessage = (ev) => {
        if (stopped) return;
        const data = ev.data;
        chunks.push(data);
        totalSamples += data.length;
        if (totalSamples >= maxSamples) finishPcm();
      };
      source.connect(node);
      node.connect(silentGain);
      captureNode = node;
      mode = 'worklet';
    } catch {
      if (workletUrl) {
        URL.revokeObjectURL(workletUrl);
        workletUrl = null;
      }
    }
  }

  if (mode === 'none' && typeof ctx.createScriptProcessor === 'function') {
    try {
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (ev) => {
        if (stopped) return;
        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        chunks.push(copy);
        totalSamples += copy.length;
        if (totalSamples >= maxSamples) finishPcm();
      };
      source.connect(proc);
      proc.connect(silentGain);
      captureNode = proc;
      mode = 'script';
    } catch {
      // Try MediaRecorder fallback next.
    }
  }

  if (mode === 'none' && typeof MediaRecorder !== 'undefined') {
    const mimeType = pickRecorderMimeType();
    mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    mediaBlobs = [];
    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) mediaBlobs.push(ev.data);
    };
    mediaRecorder.onstop = async () => {
      cleanup();
      if (cancelled) return;
      try {
        const blob = new Blob(mediaBlobs, { type: mimeType || 'audio/webm' });
        const buf = await blob.arrayBuffer();
        const decoded = await decodeAudioArrayBuffer(buf);
        if (!cancelled) onComplete(decoded);
      } catch {
        if (!cancelled) onError('Could not decode microphone recording.');
      }
    };
    mediaRecorder.start();
    mode = 'media';
  }

  if (mode === 'none') {
    cleanup();
    throw new Error('Audio recording is not supported in this browser.');
  }

  const finish = mode === 'media' ? finishMediaRecorder : finishPcm;

  const startedAt = performance.now();
  const updateMeter = () => {
    if (stopped) return;
    const elapsed = (performance.now() - startedAt) / 1000;
    if (elapsed >= maxSeconds) {
      finish();
      return;
    }
    analyser.getFloatTimeDomainData(meterBuf);
    let sum = 0;
    for (let i = 0; i < meterBuf.length; i++) {
      sum += meterBuf[i] * meterBuf[i];
    }
    const rms = Math.sqrt(sum / meterBuf.length);
    const level = Math.min(1, Math.pow(rms * 4.5, 0.72));
    if (onLevel) onLevel(level);
    if (onTime) onTime(Math.min(maxSeconds, elapsed));
    rafId = requestAnimationFrame(updateMeter);
  };
  rafId = requestAnimationFrame(updateMeter);

  return {
    stop() {
      finish();
    },
    cancel() {
      if (stopped) return;
      cancelled = true;
      stopped = true;
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        try {
          mediaRecorder.stop();
        } catch {
          // Ignore.
        }
      }
      cleanup();
    },
  };
}
