// Variations: the same sound, a bit different each time.
import { LAYERS, fromUnit, isUsed, toUnit } from './synth.js';
import { random, normal } from './cma.js';

// How far each parameter may wander at amount 1, as a share of its range.
const WANDER = {
  gain: 0.04, start: 0, attack: 0.05, hold: 0.06, decay: 0.05, curve: 0.08, f0: 0.05, f1: 0.05, f2: 0.05,
  knee: 0.15, vibDepth: 0.08, vibRate: 0.12, jump: 0.05, jumpAt: 0.1, fmRatio: 0.06, fm0: 0.12, fm1: 0.12,
  drive: 0.15, q: 0.1, mode: 0.2, crush: 0.1, hits: 0.05, gap: 0.03, gapBend: 0.05, hitFade: 0.05,
};

/** Same patch, amount (0..1) and seed always give the same variation. Amount 0 changes nothing. */
export function mutate(patch, amount, seed) {
  const rnd = random(Math.imul(seed + 1, 0x9e3779b1)), pull = () => amount * Math.max(-2, Math.min(2, normal(rnd)));
  // Pitch and length move for the whole sound at once, so layers stay in tune and in step.
  const pitch = 2 ** (0.35 * pull()), time = 2 ** (0.3 * pull());
  return patch.map(layer => {
    const out = { kind: layer.kind };
    for (const [name, spec] of LAYERS[layer.kind]) {
      let v = layer[name] ?? spec.off;
      if (!isUsed(layer, name)) { out[name] = v; continue; }
      if (/^f[012]$/.test(name)) v *= pitch;
      if (['start', 'attack', 'hold', 'decay', 'gap'].includes(name)) v *= time;
      // Something switched off stays off: no surprise wobble on a clean tone.
      const off = ['vibDepth', 'jump', 'fm0', 'fm1', 'drive'].includes(name) && Math.abs(v) < 0.01;
      const nudge = WANDER[name] * pull();
      out[name] = off || amount === 0 ? v : fromUnit(spec, toUnit(spec, v) + nudge);
    }
    return out;
  });
}
