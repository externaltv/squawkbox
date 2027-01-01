// Audio preparation, spectra, and the "how different do these sound" measure.
import { SR, MAX_SECONDS, patchSeconds } from './synth.js';

/** Power spectrum of a real signal. Reuses its buffers: read the results before the next call. */
export class Spectrum {
  constructor(size) {
    const half = size / 2;
    this.size = size;
    this.power = new Float32Array(half + 1);
    this.window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
    this.re = new Float64Array(half);
    this.im = new Float64Array(half);
    this.real = new Float64Array(half + 1); // the spectrum itself, kept for `back`
    this.imag = new Float64Array(half + 1);
    this.cos = Float64Array.from({ length: half }, (_, i) => Math.cos(2 * Math.PI * i / size));
    this.sin = Float64Array.from({ length: half }, (_, i) => Math.sin(2 * Math.PI * i / size));
    // Three twiddles per radix-4 butterfly, laid out in the order they are read.
    const first = Math.log2(half) % 2 ? 2 : 4, twiddles = [];
    for (let len = first; len < half; len *= 4) for (let k = 0; k < len; k++) for (const m of [1, 2, 3]) {
      const a = Math.PI * m * k / (2 * len);
      twiddles.push(Math.cos(a), Math.sin(a));
    }
    this.first = first;
    this.twiddles = Float64Array.from(twiddles);
    const bits = Math.log2(half);
    this.swap = Uint16Array.from({ length: half }, (_, i) => {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      return r;
    });
  }

  /** Radix-4 FFT of re and im, which must already be in bit-reversed order. */
  transform() {
    const { re, im, first, twiddles } = this, half = re.length;
    // Two or four points at a time first, where no rotation is needed.
    if (first === 2) for (let i = 0; i < half; i += 2) {
      const r = re[i + 1], m = im[i + 1];
      re[i + 1] = re[i] - r; im[i + 1] = im[i] - m;
      re[i] += r; im[i] += m;
    } else for (let i = 0; i < half; i += 4) {
      const ar = re[i] + re[i + 1], ai = im[i] + im[i + 1], br = re[i] - re[i + 1], bi = im[i] - im[i + 1];
      const cr = re[i + 2] + re[i + 3], ci = im[i + 2] + im[i + 3], dr = re[i + 2] - re[i + 3], di = im[i + 2] - im[i + 3];
      re[i] = ar + cr; im[i] = ai + ci; re[i + 2] = ar - cr; im[i + 2] = ai - ci;
      re[i + 1] = br + di; im[i + 1] = bi - dr; re[i + 3] = br - di; im[i + 3] = bi + dr;
    }
    for (let len = first, base = 0; len < half; base += 6 * len, len *= 4) for (let k = 0; k < len; k++) {
      const t = base + 6 * k;
      const c1 = twiddles[t], s1 = twiddles[t + 1], c2 = twiddles[t + 2], s2 = twiddles[t + 3], c3 = twiddles[t + 4], s3 = twiddles[t + 5];
      for (let p = k; p < half; p += 4 * len) {
        // Bit-reversed order puts the second quarter at 2 * len.
        const q = p + len, r = q + len, s = r + len;
        const pr = re[p], pi = im[p], qr = re[q] * c2 + im[q] * s2, qi = im[q] * c2 - re[q] * s2;
        const rr = re[r] * c1 + im[r] * s1, ri = im[r] * c1 - re[r] * s1, sr = re[s] * c3 + im[s] * s3, si = im[s] * c3 - re[s] * s3;
        const ar = pr + qr, ai = pi + qi, br = pr - qr, bi = pi - qi, cr = rr + sr, ci = ri + si, dr = rr - sr, di = ri - si;
        re[p] = ar + cr; im[p] = ai + ci; re[r] = ar - cr; im[r] = ai - ci;
        re[q] = br + di; im[q] = bi - dr; re[s] = br - di; im[s] = bi + dr;
      }
    }
  }

  /** Transform `size` samples centred on `centre`; anything outside the signal is silence. */
  at(x, centre) {
    const { size, window: win, re, im, cos, sin, swap, power, real, imag } = this;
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
    this.transform();
    const scale = 4 / (size * size);
    real[0] = re[0] + im[0]; real[half] = re[0] - im[0];
    power[0] = (re[0] + im[0]) ** 2 * scale;
    power[half] = (re[0] - im[0]) ** 2 * scale;
    for (let k = 1; k < half; k++) {
      const ra = re[k], ia = im[k], rb = re[half - k], ib = im[half - k];
      const er = (ra + rb) / 2, ei = (ia - ib) / 2, or = (ia + ib) / 2, oi = (rb - ra) / 2;
      const c = cos[k], s = sin[k];
      const r = er + or * c + oi * s, i = ei + oi * c - or * s;
      real[k] = r; imag[k] = i;
      power[k] = (r * r + i * i) * scale;
    }
    return power;
  }

  /**
   * The way back. Given how much some score changes per unit of each `power` value of the last
   * call to `at`, add how much it changes per unit of each input sample to `out`.
   */
  back(slope, out, centre) {
    const { size, window: win, re, im, cos, sin, swap, real, imag } = this;
    const half = size / 2, from = centre - half, scale = 4 / (size * size);
    for (let k = 0; k < half; k++) {
      const a = slope[k] * scale * (k ? 1 : 2), b = slope[half - k] * scale * (k ? 1 : 2);
      const ar = real[k] * a, ai = imag[k] * a, br = real[half - k] * b, bi = -imag[half - k] * b;
      const er = ar + br, ei = ai + bi, dr = ar - br, di = ai - bi;
      const or = dr * cos[k] - di * sin[k], oi = dr * sin[k] + di * cos[k];
      // Swapping real and imaginary turns the forward transform into the inverse.
      im[swap[k]] = er - oi; re[swap[k]] = ei + or;
    }
    this.transform();
    for (let i = 0; i < half; i++) {
      const p = from + 2 * i;
      if (p >= 0 && p < out.length) out[p] += im[i] * win[2 * i];
      if (p + 1 >= 0 && p + 1 < out.length) out[p + 1] += re[i] * win[2 * i + 1];
    }
  }
}

const mel = hz => 2595 * Math.log10(1 + hz / 700);
const hzOfMel = m => 700 * (10 ** (m / 2595) - 1);

/** Overlapping triangular bands, evenly spaced in mel, as sparse weights laid end to end. */
function melBands(count, size, low = 30, high = SR / 2) {
  const edge = i => hzOfMel(mel(low) + (mel(high) - mel(low)) * i / (count + 1)) * size / SR;
  const first = new Int32Array(count), last = new Int32Array(count), all = [];
  for (let b = 0; b < count; b++) {
    const lo = edge(b), mid = edge(b + 1), hi = edge(b + 2);
    first[b] = Math.max(0, Math.ceil(lo));
    let weights = [];
    for (let k = first[b]; k <= Math.min(size / 2, Math.floor(hi)); k++) {
      weights.push(Math.max(0, k < mid ? (k - lo) / (mid - lo) : (hi - k) / (hi - mid)));
    }
    // Bands narrower than one bin read between the two nearest bins instead.
    if (weights.reduce((a, w) => a + w, 0) < 0.5) {
      first[b] = Math.floor(mid);
      weights = [1 - (mid - first[b]), mid - first[b]];
    }
    last[b] = first[b] + weights.length;
    all.push(...weights);
  }
  return { first, last, weights: Float64Array.from(all) };
}

const spectra = new Map();
const spectrum = size => spectra.get(size) ?? spectra.set(size, new Spectrum(size)).get(size);

/** Energy per band of the frame centred on `centre`, written to `out` from `row`. */
function analyse(fft, x, centre, { first, last, weights }, out, row) {
  const power = fft.at(x, centre);
  for (let b = 0, w = 0; b < first.length; b++) {
    let sum = 0;
    for (let k = first[b]; k < last[b]; k++) sum += weights[w++] * power[k];
    out[row + b] = sum;
  }
}

// Loudness grows roughly as a small power of energy, so errors are measured on that scale.
// This is v ** 0.3125, close to the textbook 0.3 but much cheaper to compute.
const loud = v => { const q = Math.sqrt(Math.sqrt(v)); return q * Math.sqrt(Math.sqrt(q)); };
const QUIET = 1e-5, FLOOR = loud(QUIET); // below this, next to the loud parts, there is nothing to hear

const slopes = new Float64Array(1025); // per FFT bin, for the largest FFT in use

// One way of looking at a sound, next to the same view of the target.
class View {
  constructor(size, hop, bands, total) {
    Object.assign(this, { size, hop, bands, fft: size && spectrum(size), filters: size && melBands(bands, size) });
    this.rows = Math.ceil(total / hop) + 1;
    this.raw = new Float32Array(this.rows * bands);
    this.goal = new Float32Array(this.rows * bands);
    this.sum = new Float64Array(this.rows + 1); // cost of the remembered sound up to each row
  }

  setGoal() {
    let silence = 0;
    const peak = this.raw.reduce((m, v) => v > m ? v : m, 1e-12);
    this.scale = 1 / peak;
    this.raw.forEach((v, i) => { this.goal[i] = Math.max(FLOOR, loud(v / peak)); silence += this.goal[i] - FLOOR; });
    this.silence = silence || 1;
  }

  read(x, row) { analyse(this.fft, x, row * this.hop, this.filters, this.raw, row * this.bands); }

  cost(row) {
    const { raw, goal, bands, scale } = this;
    let d = 0;
    for (let i = row * bands, end = i + bands; i < end; i++) {
      const v = raw[i] * scale;
      d += Math.abs((v > QUIET ? loud(v) : FLOOR) - goal[i]);
    }
    return d / this.silence / 3;
  }

  /** How the cost of a row changes with each of its energies, added to `out`. */
  lean(row, out) {
    const { raw, goal, bands, scale, silence } = this;
    for (let i = row * bands, end = i + bands; i < end; i++) {
      const v = raw[i] * scale;
      if (v <= QUIET) continue;
      const l = loud(v);
      out[i] += Math.sign(l - goal[i]) * 0.3125 * l / v * scale / silence / 3;
    }
  }

  /** Turn slopes per energy into slopes per sample, for a row whose spectrum is still in `fft`. */
  back(row, slope, out) {
    const { fft, filters: { first, last, weights }, bands } = this;
    slopes.fill(0, 0, this.size / 2 + 1);
    for (let b = 0, w = 0; b < bands; b++) {
      const s = slope[row * bands + b];
      for (let k = first[b]; k < last[b]; k++) slopes[k] += weights[w++] * s;
    }
    fft.back(slopes, out, row * this.hop);
  }

  /** Rows that hear any of the samples from..to-1, as [first, last + 1]. */
  touched(from, to) {
    const { hop, size, rows } = this;
    return [Math.max(0, Math.ceil((from - size / 2) / hop)), Math.min(rows, Math.floor((to - 1 + size / 2) / hop) + 1)];
  }
}

const BLOCK = 6; // frames of the time view per row of the blurred one

/** Remembers a target sound and scores other sounds against it. 0 = same, 1 = as bad as silence. */
export class Comparer {
  constructor(target) {
    // Listen a little past the end, so a sound that rings on too long loses points.
    this.total = target.length + Math.round(0.12 * SR);
    // Three views: sharp in pitch, sharp in time, and a blurred one that compares the
    // overall loudness and colour of noise without caring about its random detail.
    this.pitch = new View(2048, 768, 96, this.total);
    this.time = new View(256, 128, 24, this.total);
    this.blur = new View(0, 128 * BLOCK, 12, this.total);
    this.blur.rows = Math.ceil(this.time.rows / BLOCK);
    this.rest = new Float32Array(this.time.raw.length);
    this.views = [this.pitch, this.time, this.blur];
    this.scan(target);
    for (const v of this.views) v.setGoal();
    this.remember(new Float32Array(this.total));
  }

  scan(x) {
    for (const v of [this.pitch, this.time]) for (let r = 0; r < v.rows; r++) v.read(x, r);
    for (let r = 0; r < this.blur.rows; r++) this.smear(r, this.time.raw, 0, 0);
  }

  /** One row of the blurred view. Frames outside first..last-1 come from the remembered sound. */
  smear(row, other, first, last) {
    const out = this.blur.raw, { raw, rows } = this.time, at = row * 12;
    for (let b = 0; b < 12; b++) out[at + b] = 0;
    for (let f = row * BLOCK; f < Math.min(rows, (row + 1) * BLOCK); f++) {
      const from = f >= first && f < last ? raw : other;
      for (let b = 0; b < 24; b++) out[at + (b >> 1)] += from[f * 24 + b] / (BLOCK * 2);
    }
  }

  /** Take `x` as the sound that later calls to `loss` only differ from in part. */
  remember(x) {
    this.scan(x);
    this.rest.set(this.time.raw);
    for (const v of this.views) for (let r = 0; r < v.rows; r++) v.sum[r + 1] = v.sum[r] + v.cost(r);
  }

  /** A small charge for a patch that lasts longer than the part of it that gets compared. */
  overrun(patch) {
    const end = this.total / SR;
    return 0.15 * Math.max(0, patchSeconds(patch) - end) / end;
  }

  /** The loss of `x`. Fills `out` with how much it changes per unit of each sample. */
  gradient(x, out) {
    const { pitch, time, blur } = this;
    out.fill(0);
    let d = 0;
    const slope = this.slope ??= this.views.map(v => new Float64Array(v.raw.length));
    for (const s of slope) s.fill(0);
    // The time view has to wait for the blurred one, so its spectra are put aside.
    const width = time.size / 2 + 1, kept = this.kept ??= new Float64Array(2 * width * time.rows);
    for (let r = 0; r < time.rows; r++) {
      time.read(x, r); d += time.cost(r); time.lean(r, slope[1]);
      kept.set(time.fft.real, 2 * r * width); kept.set(time.fft.imag, (2 * r + 1) * width);
    }
    for (let r = 0; r < blur.rows; r++) { this.smear(r, this.rest, 0, time.rows); d += blur.cost(r); blur.lean(r, slope[2]); }
    for (let i = 0; i < slope[1].length; i++) slope[1][i] += slope[2][Math.floor(i / (24 * BLOCK)) * 12 + (i % 24 >> 1)] / (BLOCK * 2);
    for (let r = 0; r < time.rows; r++) {
      time.fft.real.set(kept.subarray(2 * r * width, (2 * r + 1) * width));
      time.fft.imag.set(kept.subarray((2 * r + 1) * width, (2 * r + 2) * width));
      time.back(r, slope[1], out);
    }
    for (let r = 0; r < pitch.rows; r++) { pitch.read(x, r); d += pitch.cost(r); pitch.lean(r, slope[0]); pitch.back(r, slope[0], out); }
    return d;
  }

  /**
   * How far `x` is from the target. With `from` and `to`, `x` must equal the remembered sound
   * outside those samples. Gives up with some number above `limit` once it is clear the loss is higher.
   */
  loss(x, from = 0, to = this.total, limit = Infinity) {
    const { pitch, time, blur } = this;
    const kept = (v, a, b) => v.sum[a] + v.sum[v.rows] - v.sum[b];
    const [p0, p1] = pitch.touched(from, to), [t0, t1] = time.touched(from, to);
    const b0 = Math.floor(t0 / BLOCK), b1 = Math.ceil(t1 / BLOCK);
    let d = kept(pitch, p0, Math.max(p0, p1)) + kept(time, t0, Math.max(t0, t1)) + kept(blur, b0, Math.max(b0, b1));
    for (let r = t0; r < t1; r++) { time.read(x, r); d += time.cost(r); }
    for (let r = b0; r < b1; r++) { this.smear(r, this.rest, t0, t1); d += blur.cost(r); }
    for (let r = p0; r < p1 && d <= limit; r++) { pitch.read(x, r); d += pitch.cost(r); }
    return d;
  }
}

/** For drawing. 0..1 over a 60 dB range below the loudest point; one row per frame, low bands first. */
export function melSpectrogram(x, { bands = 96, hop = 160, size = 1024 } = {}) {
  const filters = melBands(bands, size), fft = spectrum(size);
  const data = new Float32Array((Math.ceil(x.length / hop) + 1) * bands);
  for (let f = 0; f * bands < data.length; f++) analyse(fft, x, f * hop, filters, data, f * bands);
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
