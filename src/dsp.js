// Audio preparation, spectra, and the "how different do these sound" measure.
import { SR, MAX_SECONDS, patchSeconds } from './synth.js';

/** Power spectrum of a real signal. Reuses its buffers: read `power` before the next call. */
export class Spectrum {
  constructor(size) {
    const half = size / 2;
    this.size = size;
    this.power = new Float32Array(half + 1);
    this.window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
    this.re = new Float64Array(half);
    this.im = new Float64Array(half);
    this.cos = Float64Array.from({ length: half }, (_, i) => Math.cos(2 * Math.PI * i / size));
    this.sin = Float64Array.from({ length: half }, (_, i) => Math.sin(2 * Math.PI * i / size));
    // The same angles again, laid out in the order the butterflies read them.
    this.stageCos = new Float64Array(half);
    this.stageSin = new Float64Array(half);
    for (let len = 1; len < half; len <<= 1) for (let k = 0; k < len; k++) {
      this.stageCos[len + k] = Math.cos(Math.PI * k / len);
      this.stageSin[len + k] = Math.sin(Math.PI * k / len);
    }
    const bits = Math.log2(half);
    this.swap = Uint16Array.from({ length: half }, (_, i) => {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      return r;
    });
  }

  /** Transform `size` samples centred on `centre`; anything outside the signal is silence. */
  at(x, centre) {
    const { size, window: win, re, im, cos, sin, swap, power } = this;
    const half = size / 2, from = centre - half;
    // Pack even samples as real and odd as imaginary, so one half-size FFT is enough.
    if (from >= 0 && from + size <= x.length) {
      for (let i = 0; i < half; i++) {
        const j = swap[i], p = from + 2 * i;
        re[j] = x[p] * win[2 * i]; im[j] = x[p + 1] * win[2 * i + 1];
      }
    } else for (let i = 0; i < half; i++) {
      const j = swap[i], p = from + 2 * i;
      re[j] = p >= 0 && p < x.length ? x[p] * win[2 * i] : 0;
      im[j] = p + 1 >= 0 && p + 1 < x.length ? x[p + 1] * win[2 * i + 1] : 0;
    }
    for (let i = 0; i < half; i += 2) { // first stage: no rotation needed
      const r = re[i + 1], m = im[i + 1];
      re[i + 1] = re[i] - r; im[i + 1] = im[i] - m;
      re[i] += r; im[i] += m;
    }
    const { stageCos, stageSin } = this;
    for (let len = 2; len < half; len <<= 1) for (let i = 0; i < half; i += 2 * len) for (let k = 0; k < len; k++) {
      const c = stageCos[len + k], s = stageSin[len + k], a = i + k, b = a + len;
      const br = re[b], bi = im[b], ar = re[a], ai = im[a];
      const tr = br * c + bi * s, ti = bi * c - br * s;
      re[b] = ar - tr; im[b] = ai - ti;
      re[a] = ar + tr; im[a] = ai + ti;
    }
    const scale = 4 / (size * size);
    power[0] = (re[0] + im[0]) ** 2 * scale;
    power[half] = (re[0] - im[0]) ** 2 * scale;
    for (let k = 1; k < half; k++) {
      const ra = re[k], ia = im[k], rb = re[half - k], ib = im[half - k];
      const er = (ra + rb) / 2, ei = (ia - ib) / 2, or = (ia + ib) / 2, oi = (rb - ra) / 2;
      const c = cos[k], s = sin[k];
      const r = er + or * c + oi * s, i = ei + oi * c - or * s;
      power[k] = (r * r + i * i) * scale;
    }
    return power;
  }
}

const mel = hz => 2595 * Math.log10(1 + hz / 700);
const hzOfMel = m => 700 * (10 ** (m / 2595) - 1);

/** Overlapping triangular bands, evenly spaced in mel, as sparse weights. */
function melBands(count, size, low = 30, high = SR / 2) {
  const edge = i => hzOfMel(mel(low) + (mel(high) - mel(low)) * i / (count + 1)) * size / SR;
  const bands = [];
  for (let b = 0; b < count; b++) {
    const lo = edge(b), mid = edge(b + 1), hi = edge(b + 2);
    const first = Math.max(0, Math.ceil(lo)), last = Math.min(size / 2, Math.floor(hi));
    const weights = [];
    for (let k = first; k <= last; k++) {
      weights.push(Math.max(0, k < mid ? (k - lo) / (mid - lo) : (hi - k) / (hi - mid)));
    }
    // Bands narrower than one bin read between the two nearest bins instead.
    if (weights.reduce((a, w) => a + w, 0) < 0.5) {
      const k = Math.floor(mid);
      bands.push({ first: k, weights: [1 - (mid - k), mid - k] });
    } else bands.push({ first, weights });
  }
  return bands;
}

const spectra = new Map();
const spectrum = size => spectra.get(size) ?? spectra.set(size, new Spectrum(size)).get(size);

/** Energy per band per frame, for frames centred every `hop` samples up to `total`. */
function analyse(x, { size, hop, bands, filters }, total, out) {
  const fft = spectrum(size), frames = Math.ceil(total / hop) + 1;
  out = out?.fill(0) ?? new Float32Array(frames * bands);
  for (let f = 0; f < frames; f++) {
    const centre = f * hop;
    if (centre - size / 2 >= x.length) break;
    const power = fft.at(x, centre), row = f * bands;
    for (let b = 0; b < bands; b++) {
      const { first, weights } = filters[b];
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += weights[i] * power[first + i];
      out[row + b] = sum;
    }
  }
  return out;
}

/** Average blocks of `frames` x `bands` cells. */
function blur(data, width, frames, bands, out) {
  const rows = data.length / width, w = width / bands;
  out = out?.fill(0) ?? new Float32Array(Math.ceil(rows / frames) * w);
  for (let r = 0; r < rows; r++) for (let b = 0; b < width; b++) {
    out[Math.floor(r / frames) * w + Math.floor(b / bands)] += data[r * width + b] / (frames * bands);
  }
  return out;
}

const SHARP_PITCH = { size: 2048, hop: 768, bands: 96, filters: melBands(96, 2048) };
const SHARP_TIME = { size: 256, hop: 128, bands: 24, filters: melBands(24, 256) };

// Three views: sharp in pitch, sharp in time, and a blurred one that compares the
// overall loudness and colour of noise without caring about its random detail.
// Pass the previous result as `reuse` to write into the same memory.
function views(x, total, reuse = []) {
  const time = analyse(x, SHARP_TIME, total, reuse[1]);
  return [analyse(x, SHARP_PITCH, total, reuse[0]), time, blur(time, SHARP_TIME.bands, 6, 2, reuse[2])];
}

// Loudness grows roughly as a small power of energy, so errors are measured on that scale.
// This is v ** 0.3125, close to the textbook 0.3 but much cheaper to compute.
const loud = v => { const q = Math.sqrt(Math.sqrt(v)); return q * Math.sqrt(Math.sqrt(q)); };
const FLOOR = loud(1e-5); // below this, next to the loud parts, there is nothing to hear

/** Remembers a target sound and scores other sounds against it. 0 = same, 1 = as bad as silence. */
export class Comparer {
  constructor(target) {
    // Listen a little past the end, so a sound that rings on too long loses points.
    this.total = target.length + Math.round(0.12 * SR);
    this.goals = views(target, this.total).map(raw => {
      let peak = 1e-12, silence = 0;
      for (const v of raw) if (v > peak) peak = v;
      const goal = raw.map(v => Math.max(FLOOR, loud(v / peak)));
      for (const v of goal) silence += v - FLOOR;
      return { peak, goal, silence: silence || 1 };
    });
  }

  /** A small charge for a patch that lasts longer than the part of it that gets compared. */
  overrun(patch) {
    const end = this.total / SR;
    return 0.15 * Math.max(0, patchSeconds(patch) - end) / end;
  }

  loss(x) {
    const got = this.scratch = views(x, this.total, this.scratch);
    return this.goals.reduce((sum, { peak, goal, silence }, v) => {
      const mine = got[v], scale = 1 / peak;
      let d = 0;
      for (let i = 0; i < goal.length; i++) d += Math.abs(Math.max(FLOOR, loud(mine[i] * scale)) - goal[i]);
      return sum + d / silence / this.goals.length;
    }, 0);
  }
}

/** For drawing. 0..1 over a 60 dB range below the loudest point; one row per frame, low bands first. */
export function melSpectrogram(x, { bands = 96, hop = 160, size = 1024 } = {}) {
  const view = { size, hop, bands, filters: melBands(bands, size) };
  const data = analyse(x, view, x.length);
  const peak = data.reduce((m, v) => Math.max(m, v), 1e-9);
  for (let i = 0; i < data.length; i++) {
    data[i] = Math.max(0, 1 + 10 * Math.log10(data[i] / peak + 1e-12) / 60);
  }
  return { bands, frames: data.length / bands, data };
}

function resample(x, from, to) {
  if (from === to) return Float32Array.from(x);
  const ratio = from / to, cut = Math.min(1, to / from) * 0.97, reach = Math.ceil(16 / cut);
  const out = new Float32Array(Math.max(1, Math.floor(x.length / ratio)));
  for (let i = 0; i < out.length; i++) {
    const at = i * ratio, mid = Math.floor(at);
    let sum = 0;
    for (let j = Math.max(0, mid - reach + 1); j <= Math.min(x.length - 1, mid + reach); j++) {
      const d = at - j, a = Math.PI * d * cut;
      const win = 0.5 + 0.5 * Math.cos(Math.PI * d / (reach + 1));
      sum += x[j] * win * (Math.abs(a) < 1e-9 ? 1 : Math.sin(a) / a);
    }
    out[i] = sum * cut;
  }
  return out;
}

/** Loudness (RMS) in 5 ms blocks, so one stray sample does not count as sound. */
function blocks(x, size) {
  const level = new Float64Array(Math.ceil(x.length / size));
  for (let i = 0; i < x.length; i++) level[Math.floor(i / size)] += x[i] * x[i] / size;
  return level.map(Math.sqrt);
}

/** First and last block of the sound. A lone click long before the real sound is skipped. */
function findSound(level) {
  const gate = level.reduce((m, v) => Math.max(m, v), 0) * 0.01;
  if (!(gate > 1e-6)) return null;
  const runs = [];
  level.forEach((v, i) => {
    if (v <= gate) return;
    const run = runs.at(-1);
    if (run && i - run.last < 50) { run.last = i; run.energy += v * v; }
    else runs.push({ first: i, last: i, energy: v * v });
  });
  while (runs.length > 1 && runs[0].last - runs[0].first < 3 && runs.slice(1).some(r => r.energy > runs[0].energy)) runs.shift();
  return { first: runs[0].first, last: runs.at(-1).last };
}

/**
 * Get a mono recording ready for fitting: resample to SR, cut silence from both ends,
 * shorten to MAX_SECONDS and bring the peak to 0.9. Silence comes back as an empty array.
 */
export function prepare(samples, sampleRate) {
  const clean = Float32Array.from(samples, v => Number.isFinite(v) ? v : 0);
  // Remove any constant offset first: resampling would turn its edges into clicks.
  let mean = 0;
  for (const v of clean) mean += v / clean.length;
  for (let i = 0; i < clean.length; i++) clean[i] -= mean;

  const size = Math.max(1, Math.round(sampleRate / 200));
  const found = findSound(blocks(clean, size));
  if (!found) return new Float32Array(0);
  const from = Math.max(0, found.first - 2) * size;
  const to = Math.min(clean.length, (found.last + 3) * size, from + Math.ceil((MAX_SECONDS + 0.1) * sampleRate));
  const x = resample(clean.subarray(from, to), sampleRate, SR);

  const block = SR / 200, sound = findSound(blocks(x, block));
  if (!sound) return new Float32Array(0);
  const start = sound.first * block;
  const out = x.slice(start, Math.min(x.length, (sound.last + 1) * block, start + MAX_SECONDS * SR));
  let peak = 1e-9;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  // A few milliseconds of fade hide the cut if the sound had to be shortened.
  const fade = Math.min(out.length, 128);
  for (let i = 0; i < out.length; i++) out[i] *= 0.9 / peak * Math.min(1, (out.length - i) / fade);
  return out;
}
