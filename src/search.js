// One unit of search work. Runs inside a worker and knows nothing about the overall plan.
import { LAYERS, SR, layerFromUnits, render, renderLayer, unitsFromLayer } from './synth.js';
import { Comparer } from './dsp.js';
import { cma, random } from './cma.js';
import { guesses } from './guess.js';

const size = kind => LAYERS[kind].length;

// How boldly to step in each direction. A tone that is a semitone off already scores like
// a wrong note, so pitch moves in much smaller steps than, say, loudness.
const STEP = {
  tone: { start: 0.2, f0: 0.05, f1: 0.05, f2: 0.05, jump: 0.15, fmRatio: 0.3 },
  noise: { start: 0.2, f0: 0.6, f1: 0.6, f2: 0.6 },
};
const steps = (kind, bold) => LAYERS[kind].map(([name]) => (STEP[kind][name] ?? 1) ** (bold ? 0.5 : 1));

export class Searcher {
  constructor(target) {
    this.target = target;
    this.comparer = new Comparer(target);
    this.buffer = new Float32Array(this.comparer.total);
  }

  /** Starting points for one more layer on top of `patch`. */
  guess({ patch, count, seed }) {
    const now = render(patch, this.target.length / SR);
    return guesses(this.target, now, count, random(seed))
      .map(g => ({ patch: [...patch, layerFromUnits(g.kind, g.x)], sigma: g.sigma }));
  }

  score(patch) {
    this.buffer.fill(0);
    patch.forEach((l, i) => renderLayer(l, this.buffer, i));
    return this.comparer.loss(this.buffer) + this.comparer.overrun(patch);
  }

  /**
   * Improve some layers of a patch while the rest stay as they are.
   * job: { patch, free: [layer indexes], sigma, bold, seed, ms }
   * `bold` takes larger steps in pitch.
   * `onBest(patch, loss)` fires on improvements, at most every 100 ms.
   */
  run({ patch, free, sigma, bold, seed, ms }, onBest) {
    const { buffer, comparer } = this;
    const rest = new Float32Array(buffer.length);
    patch.forEach((l, i) => { if (!free.includes(i)) renderLayer(l, rest, i); });
    const kinds = free.map(i => patch[i].kind);
    const build = x => {
      const out = patch.slice();
      let at = 0;
      free.forEach((i, k) => { const n = size(kinds[k]); out[i] = layerFromUnits(kinds[k], x.subarray(at, at + n)); at += n; });
      return out;
    };
    const start = Float64Array.from(free.flatMap(i => unitsFromLayer(patch[i])));
    const begin = performance.now();
    let evals = 0, told = begin, toldLoss = Infinity;
    const best = cma({
      start, sigma, seed, scale: kinds.flatMap(k => steps(k, bold)),
      score: x => {
        evals++;
        buffer.set(rest);
        const now = build(x);
        for (const i of free) renderLayer(now[i], buffer, i);
        return comparer.loss(buffer) + comparer.overrun(now);
      },
      keepGoing: b => {
        const t = performance.now();
        if (onBest && t - told > 100 && b.loss < toldLoss) {
          told = t; toldLoss = b.loss;
          onBest(build(b.x), b.loss, evals);
        }
        return t - begin < ms;
      },
    });
    return { patch: build(best.x), loss: best.loss, evals };
  }
}
