// The synth in reverse: given how a score changes with every sample (Comparer.gradient), how it
// changes with every setting of a layer. Costs about four renders of the layer, where nudging
// the settings one by one would cost a render for each.
import { LAYERS, MAX_SECONDS, SR, controls, fromUnit, sine, unitsFromLayer } from './synth.js';

const TAU = 2 * Math.PI, NUDGE = 1e-6;
const LEVEL = new Set(['gain', 'attack', 'hold', 'decay', 'curve']);
const PITCH = new Set(['attack', 'hold', 'decay', 'f0', 'f1', 'f2', 'knee', 'vibDepth', 'vibRate', 'jump', 'jumpAt']);
const sum = new Float64Array(MAX_SECONDS * SR), hit = new Float64Array(MAX_SECONDS * SR);
const tape = Array.from({ length: 6 }, () => new Float64Array(MAX_SECONDS * SR));

/** Slopes of the score per unit (0..1) of each setting, in the order of LAYERS. `hits` and `crush` give 0. */
export function slopes(l, grad, index) {
  const specs = LAYERS[l.kind], units = unitsFromLayer(l), tone = l.kind === 'tone', { life, level, pitch } = controls(l);
  const first = Math.round(l.start * SR), end = Math.min(grad.length, MAX_SECONDS * SR);
  const n = Math.min(end - first, Math.floor(life * SR)), by = {};
  if (n <= 0) return units.map(() => 0);
  const hits = l.hits > 1 ? l.hits : 1;

  // Every hit is a copy, so what the score asks of each copy can be added up first.
  let g = grad.subarray(first, first + n);
  const places = [];
  if (hits > 1) {
    g = sum.fill(0, 0, n).subarray(0, n);
    for (let k = 0, at = 0, gap = l.gap, loud = 1; k < hits; k++) {
      const from = first + Math.round(at * SR), m = Math.min(n, end - from);
      for (let i = 0; i < m; i++) g[i] += grad[from + i] * loud;
      places.push({ from, m, loud });
      at += gap; gap *= 2 ** l.gapBend; loud *= 10 ** (l.hitFade / 20);
    }
  }

  // Forwards once, keeping notes, then backwards. One slope per control block comes out.
  const blocks = Math.ceil(n / 16), dEnv = new Float64Array(blocks + 1), dPitch = new Float64Array(blocks);
  const env = new Float64Array(blocks + 1), ramp = tape[4];
  for (let b = 0; b <= blocks; b++) env[b] = level(b * 16 / SR);
  for (let i = 0; i < n; i++) { const b = i >> 4; ramp[i] = env[b] + (env[b + 1] - env[b]) * (i & 15) / 16; }
  const wave = hit.subarray(0, n);
  if (tone) {
    const [arg, mods] = tape, { fmRatio } = l, drive = 150 * l.drive ** 4, steps = new Float64Array(blocks);
    const fmStart = l.fm0 / TAU, fmStep = (l.fm1 - l.fm0) / (TAU * life * SR), fmUsed = l.fm0 > 1e-3 || l.fm1 > 1e-3;
    for (let i = 0, phase = 0, mod = 0; i < n; i++) {
      if (!(i & 15)) steps[i >> 4] = Math.min(15000, 2 ** pitch(i / SR)) / SR;
      phase += steps[i >> 4]; mod += steps[i >> 4] * fmRatio;
      mods[i] = mod;
      arg[i] = fmUsed ? phase + (fmStart + fmStep * i) * sine(mod) : phase;
      const s = sine(arg[i]);
      wave[i] = s * (1 + drive) / (1 + drive * Math.abs(s));
    }
    let toPhase = 0, toMod = 0, ratio = 0, dDrive = 0, fm0 = 0, fm1 = 0;
    for (let i = n - 1; i >= 0; i--) {
      const b = i >> 4, e = ramp[i], w = g[i] * wave[i], part = (i & 15) / 16;
      dEnv[b] += w * (1 - part); dEnv[b + 1] += w * part;
      const s = sine(arg[i]), size = Math.abs(s), soft = 1 + drive * size;
      dDrive += g[i] * e * s * (1 - size) / (soft * soft);
      const q = g[i] * e * (1 + drive) / (soft * soft) * TAU * sine(arg[i] + 0.25);
      toPhase += q;
      if (fmUsed) {
        const turn = q * sine(mods[i]) / TAU, x = i / (life * SR);
        fm0 += turn * (1 - x); fm1 += turn * x;
        toMod += q * (fmStart + fmStep * i) * TAU * sine(mods[i] + 0.25);
        ratio += steps[b] * toMod;
      }
      dPitch[b] += (toPhase + fmRatio * toMod) * steps[b] * Math.LN2;
    }
    Object.assign(by, { fmRatio: ratio, fm0, fm1, drive: dDrive * 600 * l.drive ** 3 });
  } else {
    const [lows, bands, outLow, outBand] = tape, damp = 1 / l.q, { mode } = l, crush = Math.round(l.crush);
    const coef = new Float64Array(blocks * 4), noise = tape[5];
    let seed = 0x9e3779b9 ^ Math.imul(index + 1, 0x85ebca6b), held = 0, wait = 0, low = 0, band = 0;
    for (let i = 0; i < n; i++) {
      const c = (i >> 4) * 4;
      if (!(i & 15)) {
        const f = Math.tan(Math.PI * Math.min(15000, 2 ** pitch(i / SR)) / SR), g1 = 1 / (1 + f * (f + damp));
        coef[c] = f; coef[c + 1] = g1; coef[c + 2] = f * g1; coef[c + 3] = f * f * g1;
      }
      if (wait-- === 0) {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
        held = seed / 2147483648; wait = crush - 1;
      }
      const v3 = held - low, v1 = coef[c + 1] * band + coef[c + 2] * v3, v2 = low + coef[c + 2] * band + coef[c + 3] * v3;
      lows[i] = low; bands[i] = band; noise[i] = held; outBand[i] = v1; outLow[i] = v2;
      band = 2 * v1 - band; low = 2 * v2 - low;
      wave[i] = v2 + (v1 * damp - v2) * mode;
    }
    let toLow = 0, toBand = 0, dDamp = 0, dMode = 0;
    for (let b = blocks - 1; b >= 0; b--) {
      const f = coef[b * 4], g1 = coef[b * 4 + 1], g2 = coef[b * 4 + 2], g3 = coef[b * 4 + 3];
      let d1 = 0, d2 = 0, d3 = 0;
      for (let i = Math.min(n, b * 16 + 16) - 1; i >= b * 16; i--) {
        const e = ramp[i], w = g[i] * wave[i], part = (i & 15) / 16, q = g[i] * e;
        dEnv[b] += w * (1 - part); dEnv[b + 1] += w * part;
        dMode += q * (outBand[i] * damp - outLow[i]);
        dDamp += q * mode * outBand[i];
        const to1 = q * mode * damp + 2 * toBand, to2 = q * (1 - mode) + 2 * toLow, v3 = noise[i] - lows[i];
        d1 += to1 * bands[i]; d2 += to1 * v3 + to2 * bands[i]; d3 += to2 * v3;
        toBand = -toBand + to1 * g1 + to2 * g2;
        toLow = -toLow + to2 - to1 * g2 - to2 * g3;
      }
      // g1, g2 and g3 all come from the cutoff and the damping.
      const g1f = -g1 * g1 * (2 * f + damp), g1d = -g1 * g1 * f;
      const slope = d1 * g1f + d2 * (g1 + f * g1f) + d3 * (2 * f * g1 + f * f * g1f);
      dDamp += d1 * g1d + d2 * f * g1d + d3 * f * f * g1d;
      const free = 2 ** pitch(b * 16 / SR) < 15000;
      if (free) dPitch[b] = slope * (1 + f * f) * Math.atan(f) * Math.LN2;
    }
    Object.assign(by, { q: -dDamp * damp * damp, mode: dMode });
  }

  for (let i = 0; i < n; i++) wave[i] *= ramp[i];
  // Timing: sliding a hit along by one sample changes each sample into its neighbour.
  const slide = ({ from, m, loud }) => {
    let d = 0;
    for (let i = 1; i < m - 1; i++) d += grad[from + i] * (wave[i - 1] - wave[i + 1]);
    return d * loud * SR / 2;
  };
  if (hits > 1) {
    let start = 0, gap = 0, bend = 0, fade = 0, at = 0, lean = 0, size = 1, sizeLean = 0;
    places.forEach((p, k) => {
      const d = slide(p);
      start += d; gap += d * at; bend += d * lean * l.gap;
      let dot = 0;
      for (let i = 0; i < p.m; i++) dot += grad[p.from + i] * wave[i];
      fade += dot * p.loud * k * Math.LN10 / 20;
      at += size; lean += sizeLean;
      size *= 2 ** l.gapBend; sizeLean = (k + 1) * Math.LN2 * size;
    });
    Object.assign(by, { start, gap, gapBend: bend, hitFade: fade });
  } else by.start = slide({ from: first, m: n, loud: 1 });

  // The level and pitch curves are cheap, so for their settings a small nudge will do.
  const base = Float64Array.from(dPitch, (_, b) => pitch(b * 16 / SR));
  return specs.map(([name, spec], j) => {
    if (by[name] !== undefined) {
      const u = units[j], a = Math.max(0, u - NUDGE), b = Math.min(1, u + NUDGE);
      return by[name] * (fromUnit(spec, b) - fromUnit(spec, a)) / (b - a);
    }
    const e = LEVEL.has(name), p = PITCH.has(name);
    if (!e && !p) return 0;
    const nudge = units[j] > 0.5 ? -NUDGE : NUDGE, other = controls({ ...l, [name]: fromUnit(spec, units[j] + nudge) });
    let d = 0;
    if (e) for (let b = 0; b <= blocks; b++) d += dEnv[b] * (other.level(b * 16 / SR) - env[b]);
    if (p) for (let b = 0; b < blocks; b++) d += dPitch[b] * (other.pitch(b * 16 / SR) - base[b]);
    return d / nudge;
  });
}
