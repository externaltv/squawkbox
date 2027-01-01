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
  if (ctx.state === 'suspended') {
    await Promise.race([
      ctx.resume().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 120)),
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

function playBufferInternal(ctx, samples, token, { onProgress, onComplete }) {
  const len = Math.max(1, samples.length);
  const buf = ctx.createBuffer(1, len, SR);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    const v = samples[i];
    ch[i] = v > 1 ? 1 : v < -1 ? -1 : v;
  }

  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  activeSource = src;

  const duration = len / SR;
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

  src.start();
  activeRaf = requestAnimationFrame(tick);
}

export async function playSamples(samples, { onProgress, onEnd } = {}) {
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

  playBufferInternal(ctx, samples, token, {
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
  playBufferInternal(ctx, targetSamples, token, {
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
        playBufferInternal(ctx, recSamples, token, {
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
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = OfflineCtx ? new OfflineCtx(1, 1, SR) : getContext();
  // Copy buffer because decodeAudioData detaches its input in some engines.
  const copy = arrayBuffer.slice(0);
  const audioBuffer = await ctx.decodeAudioData(copy);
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

export async function startMicRecording({ maxSeconds = 3, isCancelled = () => false, onLevel, onTime, onComplete, onError }) {
  stopPlayback();

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    onError('Microphone recording is not available in this browser or context.');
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
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      onError('Microphone access was denied.');
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      onError('No microphone was found.');
    } else {
      onError('Could not access the microphone.');
    }
    return null;
  }

  // From here on the microphone is live, so every way out has to switch it off.
  const release = () => stream.getTracks().forEach((t) => t.stop());
  try {
    const recorder = isCancelled() ? null : await capture(stream, release, { maxSeconds, onLevel, onTime, onComplete });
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

async function capture(stream, release, { maxSeconds, onLevel, onTime, onComplete }) {
  const ctx = await ensureAudioContext();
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
  let workletUrl = null;
  let stopped = false;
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
      try {
        captureNode.disconnect();
      } catch {
        // Ignore.
      }
      if ('onaudioprocess' in captureNode) {
        captureNode.onaudioprocess = null;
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

  const finish = () => {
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

  let usedWorklet = false;
  if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
    try {
      if (!workletReady.has(ctx)) { // a processor can only be registered once per context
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
        if (totalSamples >= maxSamples) finish();
      };
      source.connect(node);
      node.connect(silentGain);
      captureNode = node;
      usedWorklet = true;
    } catch {
      if (workletUrl) {
        URL.revokeObjectURL(workletUrl);
        workletUrl = null;
      }
    }
  }

  if (!usedWorklet) {
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    proc.onaudioprocess = (ev) => {
      if (stopped) return;
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      chunks.push(copy);
      totalSamples += copy.length;
      if (totalSamples >= maxSamples) finish();
    };
    source.connect(proc);
    proc.connect(silentGain);
    captureNode = proc;
  }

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
    // Boost gentle speech into readable meter range.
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
      stopped = true;
      cleanup();
    },
  };
}
