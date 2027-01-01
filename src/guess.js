// Educated first guesses for a new layer: look at what the current patch is still
// missing and describe it as a few pitch tracks and a few noise bands.
import { LAYERS, SR, unitsFromLayer } from './synth.js';
import { Spectrum } from './dsp.js';
import { normal } from './cma.js';

const SIZE = 1024, HOP = 128, BINS = SIZE / 2;
const fft = new Spectrum(SIZE);

function magnitudes(x, frames) {
  const out = new Float32Array(frames * BINS);
  for (let f = 0; f < frames; f++) {
    const p = fft.at(x, f * HOP);
    for (let k = 1; k < BINS; k++) out[f * BINS + k] = Math.sqrt(p[k]);
  }
  return out;
}

/** The strongest smooth path through the spectrum (Viterbi), as Hz and level per frame. */
function track(mag, frames) {
  const reach = 6, score = new Float32Array(frames * BINS), from = new Int8Array(frames * BINS);
  for (let f = 0; f < frames; f++) for (let k = 1; k < BINS; k++) {
    let best = 0, step = 0;
    if (f) {
      best = -Infinity;
      for (let d = -reach; d <= reach; d++) {
        const j = k + d;
        if (j < 1 || j >= BINS) continue;
        const v = score[(f - 1) * BINS + j] - 0.002 * Math.abs(d);
        if (v > best) { best = v; step = d; }
      }
    }
    score[f * BINS + k] = best + Math.sqrt(mag[f * BINS + k]);
    from[f * BINS + k] = step;
  }
  let k = 1;
  for (let j = 1; j < BINS; j++) if (score[(frames - 1) * BINS + j] > score[(frames - 1) * BINS + k]) k = j;
  const hz = new Float32Array(frames), level = new Float32Array(frames);
  for (let f = frames - 1; f >= 0; f--) {
    const at = f * BINS + k;
    const l = mag[at - 1], m = mag[at], r = mag[at + 1] ?? 0, curve = l - 2 * m + r;
    const nudge = curve < 0 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * curve))) : 0;
    hz[f] = Math.max(30, (k + nudge) * SR / SIZE);
    level[f] = m;
    k += from[at];
  }
  return { hz, level };
}

/** Start, peak and end of a level curve, in frames. */
function span(level) {
  let peak = 0;
  level.forEach((v, i) => { if (v > level[peak]) peak = i; });
  let a = peak, b = peak;
  while (a > 0 && level[a - 1] > level[peak] * 0.1) a--;
  while (b < level.length - 1 && level[b + 1] > level[peak] * 0.05) b++;
  // At least three frames, without running off the end.
  b = Math.min(level.length - 1, Math.max(b, a + 2));
  return { a: Math.min(a, b - 2), b, peak };
}

const median = v => Float32Array.from(v).sort()[v.length >> 1];

/** Two straight lines (in log pitch) that best follow hz[a..b]. */
function bend(hz, a, b) {
  const y = i => Math.log2(hz[i]), n = b - a;
  const ends = Math.max(1, Math.round(n / 12));
  const y0 = Math.log2(median(hz.subarray(a, a + ends))), y2 = Math.log2(median(hz.subarray(b - ends + 1, b + 1)));
  let best = { cost: Infinity };
  for (let c = 1; c < 12; c++) {
    const knee = c / 12, at = a + Math.round(n * knee), y1 = y(at);
    let cost = 0;
    for (let i = a; i <= b; i++) {
      const x = (i - a) / n;
      cost += Math.abs(y(i) - (x < knee ? y0 + (y1 - y0) * x / knee : y1 + (y2 - y1) * (x - knee) / (1 - knee)));
    }
    if (cost < best.cost) best = { cost, knee, f1: 2 ** y1 };
  }
  return { f0: 2 ** y0, f1: best.f1, f2: 2 ** y2, knee: best.knee };
}

/** The biggest sudden pitch step in hz[a..b], if there is one worth calling a jump. */
function findJump(hz, a, b) {
  let best = { semis: 0 };
  for (let i = a + 3; i < b - 3; i++) {
    const semis = 12 * Math.log2(median(hz.subarray(i + 1, i + 4)) / median(hz.subarray(i - 3, i)));
    if (Math.abs(semis) > Math.abs(best.semis)) best = { semis, at: i };
  }
  return Math.abs(best.semis) > 1 && Math.abs(best.semis) < 24 ? best : null;
}

function envelope({ a, b, peak }, level) {
  const s = HOP / SR;
  return {
    gain: Math.max(0.01, 2 * level), start: a * s, attack: Math.max(0.001, (peak - a) * s),
    hold: 0.002, decay: Math.max(0.01, (b - peak) * s * 1.2), curve: 2, vibDepth: 0, vibRate: 8,
  };
}

/** A list of `{ kind, x, sigma }` starting points, most promising first. */
export function guesses(target, current, count, rnd) {
  const frames = Math.max(3, Math.ceil(target.length / HOP) + 1);
  const left = magnitudes(target, frames), have = magnitudes(current, frames);
  for (let i = 0; i < left.length; i++) left[i] = Math.max(0, left[i] - have[i]);
  const list = [];
  const add = (layer, sigma) => {
    const x = unitsFromLayer(layer);
    if (x.every(Number.isFinite)) list.push({ kind: layer.kind, x, sigma });
  };

  // Noise, steered by where the missing energy sits.
  const energy = new Float32Array(frames), centre = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0, moment = 0;
    for (let k = 1; k < BINS; k++) { const p = left[f * BINS + k] ** 2; sum += p; moment += p * k; }
    energy[f] = Math.sqrt(sum);
    centre[f] = Math.max(60, moment / (sum || 1) * SR / SIZE);
  }
  const body = span(energy), noise = {
    kind: 'noise', ...envelope(body, median(energy.subarray(body.a, body.b + 1))), ...bend(centre, body.a, body.b),
    q: 0.8, mode: 0.5, crush: 1,
  };

  // Tones, following up to three separate pitch tracks.
  const peel = Float32Array.from(left);
  for (let t = 0; t < 3; t++) {
    const { hz, level } = track(peel, frames), s = span(level);
    const tone = { kind: 'tone', ...envelope(s, level[s.peak]), ...bend(hz, s.a, s.b), jump: 0, jumpAt: 0.5, fmRatio: 1, fm0: 0, fm1: 0, drive: 0 };
    add(tone, 0.08);
    const step = findJump(hz, s.a, s.b);
    if (step) {
      const flat = hz.map((v, i) => i >= step.at ? v / 2 ** (step.semis / 12) : v);
      const stepped = { ...tone, ...bend(flat, s.a, s.b), jump: step.semis, jumpAt: (step.at - s.a) / (s.b - s.a) };
      add(stepped, 0.05);
      add({ ...stepped, drive: 0.8 }, 0.08);
    } else add({ ...tone, drive: 0.8 }, 0.1);
    if (t === 0) add(noise, 0.12);
    // The loudest partial is often not the fundamental.
    for (const d of [2, 3]) add({ ...tone, f0: tone.f0 / d, f1: tone.f1 / d, f2: tone.f2 / d, fm0: 1.5, fm1: 0.5, drive: 0.3 }, 0.12);
    for (let f = 0; f < frames; f++) {
      const k = Math.round(hz[f] * SIZE / SR);
      for (let j = Math.max(0, k - 4); j <= Math.min(BINS - 1, k + 4); j++) peel[f * BINS + j] = 0;
    }
  }
  add({ ...noise, q: 6, mode: 1 }, 0.15);

  if (!list.length) list.push({ kind: 'noise', x: LAYERS.noise.map(() => 0.5), sigma: 0.2 });
  // Fill up with shaken copies.
  for (let i = 0, base = list.length; list.length < count; i++) {
    const g = list[i % base];
    list.push({ ...g, x: g.x.map(v => Math.min(1, Math.max(0, v + 0.12 * normal(rnd)))), sigma: 0.15 });
  }
  return list.slice(0, count);
}
