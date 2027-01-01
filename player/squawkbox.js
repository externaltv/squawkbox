// Copy this module into a game. Only playback needs Web Audio.
const SR = 32000;
const { PI, abs, ceil, floor, imul, log2, max, min, pow, random, round, tan } = Math;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// With `vary` above 0, most settings land a little off their mark: by up to `loose` of their range.
function unpack(code, vary) {
  const fail = () => { throw Error('Invalid Squawkbox patch.'); };
  if (typeof code !== 'string' || code[0] !== '1' || code.length < 2) fail();
  let i = 1;
  function digit() {
    const x = alphabet.indexOf(code[i++]);
    if (x < 0 || i > code.length) fail();
    return x;
  }
  const unit = (loose = 0) => {
    const u = (digit() * 64 + digit()) / 4095;
    return vary ? min(1, max(0, u + loose * vary * (2 * random() - 1))) : u;
  };
  const log = (a, b, loose) => a * pow(b / a, unit(loose));
  const cube = (top, u = unit()) => top * u * u * u;
  const signed = top => cube(top, 2 * unit() - 1);
  const hz = () => log(30, 14000, .004);
  const layers = [];
  while (i < code.length) {
    const kind = code[i++];
    if ((kind !== 't' && kind !== 'n') || layers.length === 8) fail();
    const l = {
      kind, gain: log(.003, 2, .04), start: 2 * unit(), attack: log(.0005, 1, .03),
      hold: log(.0005, 2, .03), decay: log(.004, 3, .03), curve: log(.5, 10, .05),
      f0: hz(), f1: hz(), f2: hz(), knee: .02 + .96 * unit(.05),
      vibDepth: cube(12), vibRate: log(1, 120, .03), last: 0,
    };
    Object.assign(l, kind === 't' ? {
      jump: signed(24), jumpAt: unit(), fmRatio: log(.25, 8),
      fm0: cube(10), fm1: cube(10), drive: unit(),
    } : { q: log(.4, 40, .03), mode: unit(.05), crush: log(1, 64) });
    // A repeat block: how often the layer plays, and how the hits are spaced and fade.
    if (code[i] === 'r') {
      i++;
      const hits = round(1 + 15 * unit());
      let gap = log(.002, 1, .01), at = 0, level = 1;
      const bend = 2 ** signed(1), fade = 10 ** (signed(24) / 20);
      if (hits > 1) l.hits = [];
      for (let k = 0; k < hits; k++) {
        l.hits?.push([l.last = at, level]);
        at += gap; gap *= bend; level *= fade;
      }
    }
    layers.push(l);
  }
  return layers;
}

function render(code, vary = 0) {
  const layers = unpack(code, vary);
  const seconds = min(4, max(...layers.map(l => l.start + l.attack + l.hold + l.decay + l.last)));
  const out = new Float32Array(ceil(seconds * SR));
  const noise = vary ? floor(random() * 1e6) : 0;
  layers.forEach((l, i) => renderLayer(l, out, i + noise));
  return out;
}

let context;
const cache = new Map(), TAKES = 6;
/**
 * Play a patch. `vary` from 0 to 1 makes each call sound a little different: it picks one of a
 * few takes, rendered when first needed, and shifts its pitch and volume slightly. 0 is exact.
 */
export function squawk(code, { volume = 1, rate = 1, vary = 0 } = {}) {
  const ctx = context ??= new AudioContext();
  vary = min(1, max(0, vary));
  const key = vary ? [code, ceil(vary * 8), floor(random() * TAKES)].join() : code;
  let buffer = cache.get(key);
  if (!buffer) {
    const samples = render(code, ceil(vary * 8) / 8);
    buffer = ctx.createBuffer(1, samples.length, SR);
    buffer.copyToChannel(samples, 0);
  }
  // The most recently used sounds stay in the cache.
  cache.delete(key);
  cache.set(key, buffer);
  if (cache.size > 128) cache.delete(cache.keys().next().value);
  const node = ctx.createBufferSource(), gain = ctx.createGain();
  node.buffer = buffer;
  node.playbackRate.value = rate * 2 ** (vary * (random() - .5) / 3);
  gain.gain.value = volume * (1 - vary * random() / 4);
  node.connect(gain);
  gain.connect(ctx.destination);
  node.start();
  if (ctx.state !== 'running') {
    ctx.resume();
    // Sounds asked for before the first click must not all go off together at that click.
    setTimeout(() => { if (ctx.state !== 'running') node.stop(); }, 300);
  }
  return node;
}
squawk.render = code => render(code);

function sine(x) {
  x -= floor(x);
  x = x < 0.25 ? x : x < 0.75 ? 0.5 - x : x - 1;
  const y = x * x;
  return x * (6.283168 + y * (-41.337936 + y * (81.34077 - y * 70.99343)));
}

/** Add one layer into `out`. `index` only picks the noise seed. */
function renderLayer(l, out, index) {
  const first = round(l.start * SR);
  const life = l.attack + l.hold + l.decay;
  const n = min(out.length - first, floor(life * SR));
  if (n <= 0) return;
  if (l.hits) {
    // Later hits are copies of the first.
    const hit = new Float32Array(n);
    renderLayer({ ...l, hits: 0, start: 0 }, hit, index);
    for (const [at, level] of l.hits) {
      const from = first + round(at * SR);
      for (let i = 0; i < n && from + i < out.length; i++) out[from + i] += hit[i] * level;
    }
    return;
  }
  const tone = l.kind === 't';
  const a = log2(l.f0), b = log2(l.f1), c = log2(l.f2);
  const jump = tone ? l.jump / 12 : 0;
  const drive = tone ? 150 * l.drive ** 4 : 0;
  const crush = tone ? 1 : round(l.crush);
  const release = l.attack + l.hold;
  const { fmRatio, mode } = l, damp = tone ? 0 : 1 / l.q;
  const level = t => l.gain * (t < l.attack ? t / l.attack
    : t < release ? 1
    : t < life ? pow(1 - (t - release) / l.decay, l.curve) : 0);
  let phase = 0, mod = 0, low = 0, band = 0, held = 0, wait = 0;
  let seed = 0x9e3779b9 ^ imul(index + 1, 0x85ebca6b);
  let env = level(0), slope = 0, step = 0, fm = 0, fmSlope = 0, g1 = 0, g2 = 0, g3 = 0;

  for (let i = 0; i < n; i++) {
    // Controls are worked out every 16 samples (0.5 ms); level and FM glide in between.
    if ((i & 15) === 0) {
      const t = i / SR, x = t / life;
      let o = x < l.knee ? a + (b - a) * x / l.knee : b + (c - b) * (x - l.knee) / (1 - l.knee);
      if (jump && x >= l.jumpAt) o += jump;
      o += l.vibDepth / 12 * sine(l.vibRate * t);
      const freq = min(15000, pow(2, o));
      env = level(t);
      slope = (level(t + 16 / SR) - env) / 16;
      if (tone) {
        step = freq / SR;
        fm = (l.fm0 + (l.fm1 - l.fm0) * x) / (2 * PI);
        fmSlope = (l.fm1 - l.fm0) / (2 * PI * life * SR);
      } else {
        const g = tan(PI * freq / SR);
        g1 = 1 / (1 + g * (g + damp)); g2 = g * g1; g3 = g * g2;
      }
    }
    let s;
    if (tone) {
      phase += step;
      mod += step * fmRatio;
      s = sine(fm > 1e-4 ? phase + fm * sine(mod) : phase);
      s = s * (1 + drive) / (1 + drive * abs(s));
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
