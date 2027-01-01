// Copy this module into a game. Only playback needs Web Audio.
const SR = 32000;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function unpack(code) {
  const fail = () => { throw new Error('Invalid Squawkbox patch.'); };
  if (typeof code !== 'string' || code[0] !== '1' || code.length < 2) fail();
  let i = 1;
  function digit() {
    const x = alphabet.indexOf(code[i++]);
    if (x < 0 || i > code.length) fail();
    return x;
  }
  const unit = () => (digit() * 64 + digit()) / 4095;
  const log = (a, b) => a * Math.pow(b / a, unit());
  const cube = (max, u = unit()) => max * u * u * u;
  const hz = () => log(30, 14000);
  const layers = [];
  while (i < code.length) {
    const kind = code[i++];
    if ((kind !== 't' && kind !== 'n') || layers.length === 8) fail();
    const l = {
      kind, gain: log(.003, 2), start: 2 * unit(), attack: log(.0005, 1),
      hold: log(.0005, 2), decay: log(.004, 3), curve: log(.5, 10),
      f0: hz(), f1: hz(), f2: hz(), knee: .02 + .96 * unit(),
      vibDepth: cube(12), vibRate: log(1, 120),
    };
    Object.assign(l, kind === 't' ? {
      jump: cube(24, 2 * unit() - 1), jumpAt: unit(), fmRatio: log(.25, 8),
      fm0: cube(10), fm1: cube(10), drive: unit(),
    } : { q: log(.4, 40), mode: unit(), crush: log(1, 64) });
    layers.push(l);
  }
  return layers;
}

function render(code) {
  const layers = unpack(code);
  const seconds = Math.min(4, Math.max(...layers.map(l => l.start + l.attack + l.hold + l.decay)));
  const out = new Float32Array(Math.ceil(seconds * SR));
  layers.forEach((l, i) => renderLayer(l, out, i));
  return out;
}

let context;
const cache = new Map();
export function squawk(code, { volume = 1, rate = 1 } = {}) {
  const ctx = context ??= new AudioContext();
  if (ctx.state === 'suspended') ctx.resume();
  let buffer = cache.get(code);
  if (!buffer) {
    const samples = render(code);
    buffer = ctx.createBuffer(1, samples.length, SR);
    buffer.copyToChannel(samples, 0);
    if (cache.size >= 32) cache.delete(cache.keys().next().value);
    cache.set(code, buffer);
  }
  const node = ctx.createBufferSource(), gain = ctx.createGain();
  node.buffer = buffer;
  node.playbackRate.value = rate;
  gain.gain.value = volume;
  node.connect(gain);
  gain.connect(ctx.destination);
  node.start();
  return node;
}
squawk.render = render;

function sine(x) {
  x -= Math.floor(x);
  x = x < 0.25 ? x : x < 0.75 ? 0.5 - x : x - 1;
  const y = x * x;
  return x * (6.283168 + y * (-41.337936 + y * (81.34077 - y * 70.99343)));
}

/** Add one layer into `out`. `index` only picks the noise seed. */
function renderLayer(l, out, index = 0) {
  const first = Math.round(l.start * SR);
  const life = l.attack + l.hold + l.decay;
  const n = Math.min(out.length - first, Math.floor(life * SR));
  if (n <= 0) return;
  const tone = l.kind === 't';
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
