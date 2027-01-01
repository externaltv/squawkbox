// The synth. A patch is a list of layers; each layer is a tone or a band of noise.
// Everything is rendered at one fixed rate so a patch means the same samples everywhere.

export const SR = 32000;
export const MAX_SECONDS = 4;

const log = (min, max) => ({ min, max, scale: 'log' });
const lin = (min, max) => ({ min, max, scale: 'lin' });
// Signed and bunched around zero, for things that are usually "none".
const cub = (min, max) => ({ min, max, scale: 'cub' });

const COMMON = [
  ['gain', log(0.003, 2)],
  ['start', lin(0, 2)], // s
  ['attack', log(0.0005, 1)], // s
  ['hold', log(0.0005, 2)], // s
  ['decay', log(0.004, 3)], // s, time to reach exactly zero
  ['curve', log(0.5, 10)], // 1 = linear fade, higher = more percussive
  ['f0', log(30, 14000)], // Hz at the start of the layer
  ['f1', log(30, 14000)], // Hz at the knee
  ['f2', log(30, 14000)], // Hz at the end
  ['knee', lin(0.02, 0.98)], // where the knee sits, as a fraction of the layer
  ['vibDepth', cub(0, 12)], // semitones
  ['vibRate', log(1, 120)], // Hz
];

export const LAYERS = {
  tone: [
    ...COMMON,
    ['jump', cub(-24, 24)], // semitones, a sudden step (coins, power-ups)
    ['jumpAt', lin(0, 1)], // fraction of the layer
    ['fmRatio', log(0.25, 8)],
    ['fm0', cub(0, 10)], // FM index at the start
    ['fm1', cub(0, 10)], // FM index at the end
    ['drive', lin(0, 1)], // 0 = sine, 1 = close to square
  ],
  noise: [
    ...COMMON, // f0..f2 steer the filter here
    ['q', log(0.4, 40)], // filter resonance
    ['mode', lin(0, 1)], // 0 = low-pass, 1 = band-pass
    ['crush', log(1, 64)], // sample-and-hold length, for 8-bit noise
  ],
};
export const KINDS = ['tone', 'noise'];

export function fromUnit({ min, max, scale }, u) {
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  if (scale === 'log') return min * Math.pow(max / min, u);
  if (scale === 'lin') return min + (max - min) * u;
  if (min < 0) { const s = 2 * u - 1; return max * s * s * s; }
  return max * u * u * u;
}

export function toUnit({ min, max, scale }, v) {
  v = v < min ? min : v > max ? max : v;
  if (scale === 'log') return Math.log(v / min) / Math.log(max / min);
  if (scale === 'lin') return (v - min) / (max - min);
  if (min < 0) return (Math.cbrt(v / max) + 1) / 2;
  return Math.cbrt(v / max);
}

/** Unit vector (0..1 per parameter) -> layer object with physical values. */
export function layerFromUnits(kind, units) {
  const layer = { kind };
  LAYERS[kind].forEach(([name, spec], i) => { layer[name] = fromUnit(spec, units[i]); });
  return layer;
}

export const unitsFromLayer = layer =>
  LAYERS[layer.kind].map(([name, spec]) => toUnit(spec, layer[name]));

export const layerSeconds = l => l.start + l.attack + l.hold + l.decay;

export const patchSeconds = patch =>
  Math.min(MAX_SECONDS, patch.reduce((m, l) => Math.max(m, layerSeconds(l)), 0));

/** sin(2 pi x) from a polynomial: faster than Math.sin, and identical in every engine. */
function sine(x) {
  x -= Math.floor(x);
  x = x < 0.25 ? x : x < 0.75 ? 0.5 - x : x - 1;
  const y = x * x;
  return x * (6.283168 + y * (-41.337936 + y * (81.34077 - y * 70.99343)));
}

/** Add one layer into `out`. `index` only picks the noise seed. */
export function renderLayer(l, out, index = 0) {
  const first = Math.round(l.start * SR);
  const life = l.attack + l.hold + l.decay;
  const n = Math.min(Math.min(out.length, MAX_SECONDS * SR) - first, Math.floor(life * SR));
  if (n <= 0) return;
  const tone = l.kind === 'tone';
  const a = Math.log2(l.f0), b = Math.log2(l.f1), c = Math.log2(l.f2);
  const jump = tone ? l.jump / 12 : 0;
  const drive = tone ? 150 * l.drive ** 4 : 0;
  const crush = tone ? 1 : Math.round(l.crush);
  const release = l.attack + l.hold;
  const { fmRatio, mode } = l, damp = tone ? 0 : 1 / l.q;
  const level = t => l.gain * (t < l.attack ? t / l.attack
    : t < release ? 1
    : t < life ? Math.pow(1 - (t - release) / l.decay, l.curve) : 0);
  let phase = 0, mod = 0, low = 0, band = 0, held = 0, wait = 0;
  let seed = 0x9e3779b9 ^ Math.imul(index + 1, 0x85ebca6b);
  let env = level(0), slope = 0, step = 0, fm = 0, fmSlope = 0, g1 = 0, g2 = 0, g3 = 0;

  for (let i = 0; i < n; i++) {
    // Controls are worked out every 16 samples (0.5 ms); level and FM glide in between.
    if ((i & 15) === 0) {
      const t = i / SR, x = t / life;
      let o = x < l.knee ? a + (b - a) * x / l.knee : b + (c - b) * (x - l.knee) / (1 - l.knee);
      if (jump && x >= l.jumpAt) o += jump;
      o += l.vibDepth / 12 * sine(l.vibRate * t);
      const freq = Math.min(15000, Math.pow(2, o));
      env = level(t);
      slope = (level(t + 16 / SR) - env) / 16;
      if (tone) {
        step = freq / SR;
        fm = (l.fm0 + (l.fm1 - l.fm0) * x) / (2 * Math.PI);
        fmSlope = (l.fm1 - l.fm0) / (2 * Math.PI * life * SR);
      } else {
        const g = Math.tan(Math.PI * freq / SR);
        g1 = 1 / (1 + g * (g + damp)); g2 = g * g1; g3 = g * g2;
      }
    }
    let s;
    if (tone) {
      phase += step;
      mod += step * fmRatio;
      s = sine(fm > 1e-4 ? phase + fm * sine(mod) : phase);
      s = s * (1 + drive) / (1 + drive * Math.abs(s));
      fm += fmSlope;
    } else {
      if (wait-- === 0) {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
        held = seed / 2147483648;
        wait = crush - 1;
      }
      // Trapezoidal state-variable filter: stays stable under fast sweeps.
      const v3 = held - low, v1 = g1 * band + g2 * v3, v2 = low + g2 * band + g3 * v3;
      band = 2 * v1 - band; low = 2 * v2 - low;
      s = v2 + (v1 * damp - v2) * mode;
    }
    out[first + i] += s * env;
    env += slope;
  }
}

/** Render a whole patch to mono samples at SR. Values can exceed +-1; players should clamp. */
export function render(patch, seconds = patchSeconds(patch)) {
  const out = new Float32Array(Math.max(1, Math.ceil(Math.min(seconds, MAX_SECONDS) * SR)));
  patch.forEach((l, i) => renderLayer(l, out, i));
  return out;
}
