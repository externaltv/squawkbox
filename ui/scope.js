import { SR } from '../src/synth.js';

// Perceptual warm-phosphor / thermal-amber colormap on obsidian ground.
const COLOR_STOPS = [
  [0.0, 11, 12, 10],
  [0.16, 19, 43, 47],
  [0.36, 86, 66, 26],
  [0.62, 212, 92, 32],
  [0.84, 248, 184, 82],
  [1.0, 255, 247, 224],
];

const LUT = new Uint8ClampedArray(256 * 3);
for (let i = 0; i < 256; i++) {
  const t = i / 255;
  let seg = 0;
  while (seg < COLOR_STOPS.length - 2 && t > COLOR_STOPS[seg + 1][0]) seg++;
  const a = COLOR_STOPS[seg];
  const b = COLOR_STOPS[seg + 1];
  const u = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
  LUT[i * 3] = Math.round(a[1] + (b[1] - a[1]) * u);
  LUT[i * 3 + 1] = Math.round(a[2] + (b[2] - a[2]) * u);
  LUT[i * 3 + 2] = Math.round(a[3] + (b[3] - a[3]) * u);
}

/**
 * Convert melSpectrogram output ({ bands, frames, data }) into a reusable offscreen canvas.
 * Row = frame, low frequencies at bottom (y = bands - 1).
 */
export function buildSpecBitmap(spec) {
  if (!spec || !spec.frames || !spec.bands || !spec.data) return null;
  const { frames, bands, data } = spec;
  const off = document.createElement('canvas');
  off.width = frames;
  off.height = bands;
  const ctx = off.getContext('2d');
  const img = ctx.createImageData(frames, bands);
  const px = img.data;

  for (let f = 0; f < frames; f++) {
    const rowOffset = f * bands;
    for (let b = 0; b < bands; b++) {
      let v = data[rowOffset + b];
      if (!(v > 0)) v = 0;
      else if (v > 1) v = 1;
      // Gentle perceptual lift so quiet overtones stay legible.
      const idx = Math.min(255, Math.floor(Math.pow(v, 0.85) * 255)) * 3;
      const y = bands - 1 - b;
      const out = (y * frames + f) * 4;
      px[out] = LUT[idx];
      px[out + 1] = LUT[idx + 1];
      px[out + 2] = LUT[idx + 2];
      px[out + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return off;
}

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

export function drawScopeTrack(canvas, {
  specBitmap = null,
  samples = null,
  viewSeconds = 1,
  playheadSeconds = null,
  isPlayheadActive = false,
  placeholderText = '',
} = {}) {
  const { ctx, w, h } = sizeCanvas(canvas);

  // Obsidian ground.
  ctx.fillStyle = '#0b0c0a';
  ctx.fillRect(0, 0, w, h);

  const waveH = Math.max(24, Math.round(h * 0.23));
  const specH = h - waveH - 1;
  const safeView = Math.max(0.05, viewSeconds);
  const duration = samples && samples.length ? samples.length / SR : 0;
  const activeW = duration > 0 ? Math.max(2, Math.min(w, (duration / safeView) * w)) : 0;

  // Spectrogram bitmap aligned to time axis.
  if (specBitmap && activeW > 0) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(specBitmap, 0, 0, activeW, specH);
  }

  // Subtle horizontal calibration hairlines across spectrogram.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    const y = Math.round((specH * i) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Divider between spectrogram and waveform strip.
  ctx.fillStyle = '#242721';
  ctx.fillRect(0, specH, w, 1);

  // Waveform strip background & zero line.
  const waveTop = specH + 1;
  const waveMid = waveTop + waveH / 2;
  ctx.fillStyle = '#111310';
  ctx.fillRect(0, waveTop, w, waveH);

  ctx.strokeStyle = '#262923';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, Math.round(waveMid) + 0.5);
  ctx.lineTo(w, Math.round(waveMid) + 0.5);
  ctx.stroke();

  if (samples && samples.length && activeW > 0) {
    // Normalize waveform visually against its own peak (with floor so quiet signals stay tiny).
    let peak = 0;
    for (let i = 0; i < samples.length; i++) {
      const a = Math.abs(samples[i]);
      if (a > peak) peak = a;
    }
    const norm = peak > 0.02 ? 1 / Math.max(peak, 1) : 1;
    const cols = Math.max(1, Math.floor(activeW));
    const spp = samples.length / cols;
    const ampScale = (waveH * 0.44) * norm;

    ctx.fillStyle = '#ded6c5';
    for (let x = 0; x < cols; x++) {
      const s0 = Math.floor(x * spp);
      const s1 = Math.min(samples.length, Math.max(s0 + 1, Math.ceil((x + 1) * spp)));
      let lo = 0;
      let hi = 0;
      for (let i = s0; i < s1; i++) {
        const v = samples[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const yTop = waveMid - hi * ampScale;
      const yBot = waveMid - lo * ampScale;
      const barH = Math.max(1, yBot - yTop);
      ctx.fillRect(x, yTop, 1, barH);
    }

    // Mark end of sound when shorter than the shared time window.
    if (activeW < w - 3) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(activeW) + 0.5, 0);
      ctx.lineTo(Math.round(activeW) + 0.5, h);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  } else if (placeholderText) {
    ctx.fillStyle = '#757168';
    ctx.font = '12px ui-monospace, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(placeholderText, w / 2, specH / 2);
  }

  // Playhead overlay.
  if (playheadSeconds !== null && playheadSeconds >= 0 && safeView > 0) {
    const px = Math.max(1, Math.min(w - 1, (playheadSeconds / safeView) * w));
    if (isPlayheadActive) {
      ctx.strokeStyle = '#ff6b35';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();

      ctx.fillStyle = '#ff6b35';
      ctx.beginPath();
      ctx.moveTo(px - 4, 0);
      ctx.lineTo(px + 4, 0);
      ctx.lineTo(px, 6);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.strokeStyle = 'rgba(255, 107, 53, 0.32)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(px) + 0.5, 0);
      ctx.lineTo(Math.round(px) + 0.5, h);
      ctx.stroke();
    }
  }
}

export function drawTimeRuler(canvas, viewSeconds) {
  const { ctx, w, h } = sizeCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const safeView = Math.max(0.05, viewSeconds);
  const candidates = [0.05, 0.1, 0.2, 0.25, 0.5, 1.0];
  let step = 1.0;
  for (const c of candidates) {
    const spacing = (c / safeView) * w;
    if (spacing >= 52) {
      step = c;
      break;
    }
  }

  ctx.strokeStyle = '#3c4038';
  ctx.fillStyle = '#8b877c';
  ctx.lineWidth = 1;
  ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
  ctx.textBaseline = 'middle';

  const count = Math.floor(safeView / step + 1e-6);
  for (let i = 0; i <= count; i++) {
    const t = i * step;
    const x = Math.round((t / safeView) * w) + 0.5;
    if (x > w - 1) break;

    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 5);
    ctx.stroke();

    const label = step < 0.1 ? `${t.toFixed(2)}s` : `${t.toFixed(1)}s`;
    if (i === 0) {
      ctx.textAlign = 'left';
      ctx.fillText(label, 1, h * 0.68);
    } else if (x < w - 26) {
      ctx.textAlign = 'center';
      ctx.fillText(label, x, h * 0.68);
    }
  }
}

export function drawMiniPreview(canvas, samples) {
  const { ctx, w, h } = sizeCanvas(canvas);
  ctx.fillStyle = '#161815';
  ctx.fillRect(0, 0, w, h);

  const mid = h / 2;
  ctx.strokeStyle = '#272a24';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, Math.round(mid) + 0.5);
  ctx.lineTo(w, Math.round(mid) + 0.5);
  ctx.stroke();

  if (!samples || !samples.length) return;

  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const scale = peak > 1e-4 ? (h * 0.43) / peak : 0;
  const cols = Math.max(1, Math.floor(w));
  const spp = samples.length / cols;

  ctx.fillStyle = '#e58e49';
  for (let x = 0; x < cols; x++) {
    const s0 = Math.floor(x * spp);
    const s1 = Math.min(samples.length, Math.max(s0 + 1, Math.ceil((x + 1) * spp)));
    let lo = 0;
    let hi = 0;
    for (let i = s0; i < s1; i++) {
      const v = samples[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const y0 = mid - hi * scale;
    const y1 = mid - lo * scale;
    ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
  }
}
