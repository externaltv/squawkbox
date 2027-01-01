import { MAX_SECONDS } from '../src/synth.js';
import { formatSeconds, measureNonSilentSpan } from './format.js';

const MIN_SELECTION_SECONDS = 0.05;

function sizeCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const bw = Math.round(w * dpr);
  const bh = Math.round(h * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Find a smart initial [startSec, endSec] <= maxSeconds focused on the sound's active audio.
 */
function pickInitialRegion(samples, sampleRate, duration, maxSeconds) {
  const span = measureNonSilentSpan(samples, sampleRate);
  if (span.peak < 1e-4) {
    return { startSec: 0, endSec: Math.min(duration, maxSeconds) };
  }

  const firstSec = span.firstSample / sampleRate;
  const lastSec = (span.lastSample + 1) / sampleRate;
  const activeDur = lastSec - firstSec;

  if (activeDur <= maxSeconds) {
    const pad = Math.min(0.06, Math.max(0, (maxSeconds - activeDur) * 0.25));
    const startSec = clamp(firstSec - pad, 0, Math.max(0, duration - MIN_SELECTION_SECONDS));
    const endSec = clamp(lastSec + pad, startSec + MIN_SELECTION_SECONDS, Math.min(duration, startSec + maxSeconds));
    return { startSec, endSec };
  }

  // Active audio exceeds maxSeconds: find the loudest sliding window of length maxSeconds.
  const blockSec = 0.05;
  const blockSamples = Math.max(1, Math.round(blockSec * sampleRate));
  const blockCount = Math.ceil(samples.length / blockSamples);
  const energy = new Float64Array(blockCount);
  for (let b = 0; b < blockCount; b++) {
    const s0 = b * blockSamples;
    const s1 = Math.min(samples.length, s0 + blockSamples);
    let sum = 0;
    for (let i = s0; i < s1; i++) sum += samples[i] * samples[i];
    energy[b] = sum;
  }

  const winBlocks = Math.max(1, Math.min(blockCount, Math.floor(maxSeconds / blockSec)));
  let windowSum = 0;
  for (let i = 0; i < winBlocks; i++) windowSum += energy[i];
  let bestSum = windowSum;
  let bestStartBlock = 0;
  for (let i = winBlocks; i < blockCount; i++) {
    windowSum += energy[i] - energy[i - winBlocks];
    if (windowSum > bestSum) {
      bestSum = windowSum;
      bestStartBlock = i - winBlocks + 1;
    }
  }

  const startSec = clamp(bestStartBlock * blockSec, 0, Math.max(0, duration - maxSeconds));
  const endSec = Math.min(duration, startSec + maxSeconds);
  return { startSec, endSec };
}

export function createRegionPicker(els, { maxSeconds = MAX_SECONDS, onPreview, onStopPreview, onMatch, onCancel }) {
  let rawSamples = null;
  let wave = null; // { cols, peak, lows, highs }, measured once per file and width
  let sampleRate = 32000;
  let duration = 0;
  let sourceName = '';
  let startSec = 0;
  let endSec = 0;
  let isOpen = false;
  let isPreviewing = false;
  let playheadSec = null;

  // Pointer drag state: 'start' | 'end' | 'move' | null
  let dragMode = null;
  let dragAnchorSec = 0;
  let dragInitStart = 0;
  let dragInitEnd = 0;
  let activePointerId = null;

  function getSlice() {
    if (!rawSamples) return null;
    const s0 = clamp(Math.floor(startSec * sampleRate), 0, Math.max(0, rawSamples.length - 1));
    const s1 = clamp(Math.ceil(endSec * sampleRate), s0 + 1, rawSamples.length);
    return {
      samples: rawSamples.subarray(s0, s1),
      sampleRate,
      startSec,
      endSec,
      duration: (s1 - s0) / sampleRate,
      sourceName,
    };
  }

  function updateReadoutAndHandles() {
    if (!isOpen || duration <= 0) return;
    const len = endSec - startSec;
    els.readout.textContent = `${formatSeconds(startSec)} – ${formatSeconds(endSec)} (${formatSeconds(len)} / ${maxSeconds} s max)`;

    const leftPct = (startSec / duration) * 100;
    const rightPct = (endSec / duration) * 100;

    els.handleStart.style.left = `${leftPct}%`;
    els.handleEnd.style.left = `${rightPct}%`;
    els.selectionBand.style.left = `${leftPct}%`;
    els.selectionBand.style.width = `${Math.max(0.2, rightPct - leftPct)}%`;

    els.handleStart.setAttribute('aria-valuemin', '0');
    els.handleStart.setAttribute('aria-valuemax', Math.max(0, endSec - MIN_SELECTION_SECONDS).toFixed(2));
    els.handleStart.setAttribute('aria-valuenow', startSec.toFixed(2));
    els.handleStart.setAttribute('aria-valuetext', `${formatSeconds(startSec)} of ${formatSeconds(duration)}`);

    els.handleEnd.setAttribute('aria-valuemin', Math.min(duration, startSec + MIN_SELECTION_SECONDS).toFixed(2));
    els.handleEnd.setAttribute('aria-valuemax', duration.toFixed(2));
    els.handleEnd.setAttribute('aria-valuenow', endSec.toFixed(2));
    els.handleEnd.setAttribute('aria-valuetext', `${formatSeconds(endSec)} of ${formatSeconds(duration)}`);
  }

  function measureWave(cols) {
    if (wave?.cols === cols) return wave;
    const lows = new Float32Array(cols);
    const highs = new Float32Array(cols);
    const perCol = rawSamples.length / cols;
    let peak = 0;
    for (let x = 0; x < cols; x++) {
      const from = Math.floor(x * perCol);
      const to = Math.min(rawSamples.length, Math.max(from + 1, Math.ceil((x + 1) * perCol)));
      for (let i = from; i < to; i++) {
        const v = rawSamples[i];
        if (v < lows[x]) lows[x] = v;
        if (v > highs[x]) highs[x] = v;
      }
      peak = Math.max(peak, highs[x], -lows[x]);
    }
    wave = { cols, peak, lows, highs };
    return wave;
  }

  function draw() {
    if (!isOpen || !rawSamples || duration <= 0) return;
    const { ctx, w, h } = sizeCanvas(els.canvas);
    const rulerH = 18;
    const waveH = Math.max(24, h - rulerH);
    const waveMid = waveH / 2;

    // Background
    ctx.fillStyle = '#0e100d';
    ctx.fillRect(0, 0, w, h);

    // Zero line
    ctx.strokeStyle = '#252822';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(waveMid) + 0.5);
    ctx.lineTo(w, Math.round(waveMid) + 0.5);
    ctx.stroke();

    // Waveform peaks
    const cols = Math.max(1, Math.floor(w));
    const { peak, lows, highs } = measureWave(cols);
    const scale = peak > 1e-4 ? (waveH * 0.43) / peak : 0;
    const selX0 = (startSec / duration) * w;
    const selX1 = (endSec / duration) * w;

    for (let x = 0; x < cols; x++) {
      const inSel = x >= selX0 && x <= selX1;
      ctx.fillStyle = inSel ? '#f0a25a' : '#58554d';
      const y0 = waveMid - highs[x] * scale;
      const y1 = waveMid - lows[x] * scale;
      ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
    }

    // Dim outside regions
    ctx.fillStyle = 'rgba(8, 9, 8, 0.56)';
    if (selX0 > 0) ctx.fillRect(0, 0, selX0, waveH);
    if (selX1 < w) ctx.fillRect(selX1, 0, w - selX1, waveH);

    // Highlight selected region tint + border lines
    ctx.fillStyle = 'rgba(240, 106, 40, 0.14)';
    ctx.fillRect(selX0, 0, Math.max(1, selX1 - selX0), waveH);

    ctx.strokeStyle = '#f06a28';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(Math.round(selX0) + 0.5, 0);
    ctx.lineTo(Math.round(selX0) + 0.5, waveH);
    ctx.moveTo(Math.round(selX1) + 0.5, 0);
    ctx.lineTo(Math.round(selX1) + 0.5, waveH);
    ctx.stroke();

    // Playhead inside selected region
    if (isPreviewing && playheadSec !== null) {
      const px = clamp(((startSec + playheadSec) / duration) * w, 1, w - 1);
      ctx.strokeStyle = '#fff3e2';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, waveH);
      ctx.stroke();
    }

    // Ruler strip
    ctx.fillStyle = '#161814';
    ctx.fillRect(0, waveH, w, rulerH);
    ctx.fillStyle = '#2b2e28';
    ctx.fillRect(0, waveH, w, 1);

    const candidates = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
    let step = 60;
    for (const c of candidates) {
      if ((c / duration) * w >= 54) {
        step = c;
        break;
      }
    }

    ctx.strokeStyle = '#43473e';
    ctx.fillStyle = '#a4a096';
    ctx.lineWidth = 1;
    ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
    ctx.textBaseline = 'middle';

    const count = Math.floor(duration / step + 1e-6);
    for (let i = 0; i <= count; i++) {
      const t = i * step;
      const x = Math.round((t / duration) * w) + 0.5;
      if (x > w - 1) break;
      ctx.beginPath();
      ctx.moveTo(x, waveH + 1);
      ctx.lineTo(x, waveH + 5);
      ctx.stroke();
      const label = step < 1 ? `${t.toFixed(1)}s` : `${Math.round(t)}s`;
      if (i === 0) {
        ctx.textAlign = 'left';
        ctx.fillText(label, 3, waveH + rulerH * 0.62);
      } else if (x < w - 24) {
        ctx.textAlign = 'center';
        ctx.fillText(label, x, waveH + rulerH * 0.62);
      }
    }
  }

  function setStart(nextStart) {
    const s = clamp(nextStart, 0, Math.max(0, duration - MIN_SELECTION_SECONDS));
    let e = endSec;
    if (e - s < MIN_SELECTION_SECONDS) {
      e = clamp(s + MIN_SELECTION_SECONDS, MIN_SELECTION_SECONDS, duration);
    } else if (e - s > maxSeconds) {
      e = clamp(s + maxSeconds, MIN_SELECTION_SECONDS, duration);
    }
    startSec = Math.min(s, e - MIN_SELECTION_SECONDS);
    endSec = e;
    updateReadoutAndHandles();
    draw();
  }

  function setEnd(nextEnd) {
    const e = clamp(nextEnd, MIN_SELECTION_SECONDS, duration);
    let s = startSec;
    if (e - s < MIN_SELECTION_SECONDS) {
      s = clamp(e - MIN_SELECTION_SECONDS, 0, duration - MIN_SELECTION_SECONDS);
    } else if (e - s > maxSeconds) {
      s = clamp(e - maxSeconds, 0, duration - MIN_SELECTION_SECONDS);
    }
    startSec = s;
    endSec = Math.max(e, s + MIN_SELECTION_SECONDS);
    updateReadoutAndHandles();
    draw();
  }

  function shiftWindow(deltaSec) {
    const width = endSec - startSec;
    const nextStart = clamp(dragInitStart + deltaSec, 0, Math.max(0, duration - width));
    startSec = nextStart;
    endSec = Math.min(duration, nextStart + width);
    updateReadoutAndHandles();
    draw();
  }

  function clientXToSec(clientX) {
    const rect = els.stage.getBoundingClientRect();
    const frac = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    return frac * duration;
  }

  function beginDrag(mode, ev) {
    if (!isOpen || duration <= 0) return;
    ev.preventDefault();
    if (isPreviewing) onStopPreview();
    dragMode = mode;
    activePointerId = ev.pointerId;
    dragAnchorSec = clientXToSec(ev.clientX);
    dragInitStart = startSec;
    dragInitEnd = endSec;
    try {
      els.stage.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore if synthetic event lacks pointer capture.
    }
  }

  els.handleStart.addEventListener('pointerdown', (ev) => {
    ev.stopPropagation();
    beginDrag('start', ev);
  });

  els.handleEnd.addEventListener('pointerdown', (ev) => {
    ev.stopPropagation();
    beginDrag('end', ev);
  });

  els.stage.addEventListener('pointerdown', (ev) => {
    if (!isOpen || duration <= 0) return;
    const sec = clientXToSec(ev.clientX);
    const pxTolerance = (18 / Math.max(1, els.stage.getBoundingClientRect().width)) * duration;
    if (Math.abs(sec - startSec) <= pxTolerance) {
      beginDrag('start', ev);
    } else if (Math.abs(sec - endSec) <= pxTolerance) {
      beginDrag('end', ev);
    } else if (sec >= startSec && sec <= endSec) {
      beginDrag('move', ev);
    } else {
      // Jump window to center around click and allow immediate sliding.
      const width = Math.min(maxSeconds, Math.max(MIN_SELECTION_SECONDS, endSec - startSec));
      startSec = clamp(sec - width / 2, 0, Math.max(0, duration - width));
      endSec = Math.min(duration, startSec + width);
      updateReadoutAndHandles();
      draw();
      beginDrag('move', ev);
    }
  });

  els.stage.addEventListener('pointermove', (ev) => {
    if (!dragMode || ev.pointerId !== activePointerId) return;
    const sec = clientXToSec(ev.clientX);
    if (dragMode === 'start') {
      setStart(sec);
    } else if (dragMode === 'end') {
      setEnd(sec);
    } else if (dragMode === 'move') {
      shiftWindow(sec - dragAnchorSec);
    }
  });

  function endDrag(ev) {
    if (!dragMode) return;
    if (activePointerId !== null && ev.pointerId === activePointerId) {
      try {
        els.stage.releasePointerCapture(activePointerId);
      } catch {
        // Ignore.
      }
    }
    dragMode = null;
    activePointerId = null;
  }

  els.stage.addEventListener('pointerup', endDrag);
  els.stage.addEventListener('pointercancel', endDrag);

  function handleSliderKey(which, ev) {
    if (!isOpen || duration <= 0) return;
    const step = ev.shiftKey ? 0.25 : ev.altKey ? 0.01 : 0.05;
    let handled = true;

    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') {
      if (which === 'start') setStart(startSec - step);
      else setEnd(endSec - step);
    } else if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') {
      if (which === 'start') setStart(startSec + step);
      else setEnd(endSec + step);
    } else if (ev.key === 'PageDown') {
      if (which === 'start') setStart(startSec - 0.5);
      else setEnd(endSec - 0.5);
    } else if (ev.key === 'PageUp') {
      if (which === 'start') setStart(startSec + 0.5);
      else setEnd(endSec + 0.5);
    } else if (ev.key === 'Home') {
      if (which === 'start') setStart(0);
      else setEnd(startSec + MIN_SELECTION_SECONDS);
    } else if (ev.key === 'End') {
      if (which === 'start') setStart(endSec - MIN_SELECTION_SECONDS);
      else setEnd(duration);
    } else if (ev.key === ' ') {
      if (isPreviewing) onStopPreview();
      else {
        const slice = getSlice();
        if (slice) onPreview(slice);
      }
    } else if (ev.key === 'Enter') {
      const slice = getSlice();
      if (slice) onMatch(slice);
    } else {
      handled = false;
    }

    if (handled) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }

  els.handleStart.addEventListener('keydown', (ev) => handleSliderKey('start', ev));
  els.handleEnd.addEventListener('keydown', (ev) => handleSliderKey('end', ev));

  els.playBtn.addEventListener('click', () => {
    if (!isOpen) return;
    if (isPreviewing) {
      onStopPreview();
    } else {
      const slice = getSlice();
      if (slice) onPreview(slice);
    }
  });

  els.matchBtn.addEventListener('click', () => {
    if (!isOpen) return;
    const slice = getSlice();
    if (slice) onMatch(slice);
  });

  els.cancelBtn.addEventListener('click', () => {
    if (!isOpen) return;
    onCancel();
  });

  return {
    open(fileData, initialSelection = null) {
      rawSamples = fileData.samples;
      wave = null;
      sampleRate = fileData.sampleRate;
      duration = fileData.duration || rawSamples.length / sampleRate;
      sourceName = fileData.sourceName || 'Audio file';

      if (initialSelection && typeof initialSelection.startSec === 'number' && typeof initialSelection.endSec === 'number') {
        startSec = clamp(initialSelection.startSec, 0, Math.max(0, duration - MIN_SELECTION_SECONDS));
        endSec = clamp(initialSelection.endSec, startSec + MIN_SELECTION_SECONDS, Math.min(duration, startSec + maxSeconds));
      } else {
        const picked = pickInitialRegion(rawSamples, sampleRate, duration, maxSeconds);
        startSec = picked.startSec;
        endSec = picked.endSec;
      }

      isOpen = true;
      isPreviewing = false;
      playheadSec = null;
      els.title.textContent = `Choose up to ${maxSeconds} s from ${sourceName} (${duration.toFixed(1)} s)`;
      els.root.hidden = false;
      this.setPreviewState({ playing: false, playheadSec: null });
      updateReadoutAndHandles();
      requestAnimationFrame(() => draw());
    },

    close() {
      isOpen = false;
      dragMode = null;
      activePointerId = null;
      isPreviewing = false;
      playheadSec = null;
      els.root.hidden = true;
    },

    isOpen() {
      return isOpen;
    },

    setPreviewState({ playing, playheadSec: sec = null }) {
      isPreviewing = Boolean(playing);
      playheadSec = sec;
      els.playBtn.classList.toggle('is-playing', isPreviewing);
      els.playBtn.setAttribute('aria-pressed', String(isPreviewing));
      els.playLabel.textContent = isPreviewing ? 'Stop' : 'Hear selection';
      if (isOpen) draw();
    },

    redraw() {
      if (isOpen) {
        updateReadoutAndHandles();
        draw();
      }
    },

    getSelection() {
      return { startSec, endSec };
    },
  };
}
