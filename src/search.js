// One unit of search work. Runs inside a worker and knows nothing about the overall plan.
import { LAYERS, SR, isUsed, layerFromUnits, layerSeconds, render, renderLayer, unitsFromLayer } from './synth.js';
import { quantize } from './codec.js';
import { Comparer } from './dsp.js';
import { cma, random } from './cma.js';
import { guesses } from './guess.js';
import { slopes } from './slope.js';

// How boldly to step in each direction. A tone that is a semitone off already scores like
// a wrong note, so pitch moves in much smaller steps than, say, loudness.
const STEP = {
  tone: { start: 0.2, f0: 0.05, f1: 0.05, f2: 0.05, jump: 0.15, fmRatio: 0.3, gap: 0.1, gapBend: 0.5 },
  noise: { start: 0.2, f0: 0.6, f1: 0.6, f2: 0.6, gap: 0.1, gapBend: 0.5 },
};
const steps = kind => LAYERS[kind].map(([name]) => STEP[kind][name] ?? 1);

/** Positions in LAYERS of the settings worth searching: all but the extras a layer does not use. */
const active = layer => LAYERS[layer.kind].flatMap(([name], i) => isUsed(layer, name) ? [i] : []);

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
   * Score a patch, or improve it first. job: { patch, seed, explore?, free?, sigma?, descend?, rate? }
   * First `explore` ms of CMA-ES on layer number `free`, then `descend` ms of gradient descent on all.
   * `onBest({ patch, loss, evals })` fires on improvements, at most every 100 ms. Patches come back
   * rounded to the patch format, with the loss they have after that.
   */
  run(job, onBest) {
    let { patch } = job, evals = 0, told = performance.now(), toldLoss = Infinity;
    const rounded = patch => { evals++; const p = quantize(patch); return { patch: p, loss: this.score(p), evals }; };
    const note = (loss, make) => {
      evals++;
      const t = performance.now();
      if (!onBest || t - told < 100 || loss >= toldLoss) return;
      toldLoss = loss;
      onBest(rounded(make()));
      told = performance.now();
    };
    if (job.explore) patch = this.explore({ ...job, patch }, note);
    if (job.descend) patch = this.descend({ ...job, patch }, note);
    return rounded(patch);
  }

  explore({ patch, free, sigma, seed, explore }, note) {
    const { buffer, comparer } = this, { kind } = patch[free];
    const rest = new Float32Array(buffer.length);
    patch.forEach((l, i) => { if (i !== free) renderLayer(l, rest, i); });
    comparer.remember(rest);
    const units = unitsFromLayer(patch[free]), moving = active(patch[free]), scale = steps(kind);
    const build = x => {
      moving.forEach((j, k) => { units[j] = x[k]; });
      return patch.with(free, layerFromUnits(kind, units));
    };
    const until = performance.now() + explore;
    const best = cma({
      start: Float64Array.from(moving, j => units[j]), sigma, seed, scale: moving.map(j => scale[j]),
      score: (x, limit = Infinity) => {
        const now = build(x), layer = now[free], extra = comparer.overrun(now);
        buffer.set(rest);
        renderLayer(layer, buffer, free);
        const from = Math.round(layer.start * SR), to = Math.ceil(layerSeconds(layer) * SR) + 1;
        return comparer.loss(buffer, from, Math.min(to, buffer.length), limit - extra) + extra;
      },
      keepGoing: b => { note(b.loss, () => build(b.x)); return performance.now() < until; },
    });
    return build(best.x);
  }

  /** Slide every layer downhill at once (Adam). */
  descend({ patch, rate, descend }, note) {
    const { comparer } = this, { total } = comparer, begin = performance.now();
    const wave = new Float64Array(total), grad = new Float64Array(total);
    const moves = patch.map(l => ({ kind: l.kind, units: unitsFromLayer(l), moving: active(l), scale: steps(l.kind), mean: {}, square: {} }));
    let best = { patch, loss: Infinity };
    for (let n = 1; ; n++) {
      const now = moves.map(m => layerFromUnits(m.kind, m.units));
      wave.fill(0);
      now.forEach((l, i) => renderLayer(l, wave, i));
      const loss = comparer.gradient(wave, grad) + comparer.overrun(now);
      if (loss < best.loss) best = { patch: now, loss };
      note(best.loss, () => best.patch);
      const spent = (performance.now() - begin) / descend;
      if (spent > 1) return best.patch;
      const step = rate * (1 - 0.9 * spent);
      moves.forEach(({ units, moving, scale, mean, square }, i) => {
        const slope = slopes(now[i], grad, i);
        for (const j of moving) {
          const d = slope[j] * scale[j];
          mean[j] = 0.9 * (mean[j] ?? 0) + 0.1 * d;
          square[j] = 0.99 * (square[j] ?? 0) + 0.01 * d * d;
          const pull = mean[j] / (1 - 0.9 ** n) / (Math.sqrt(square[j] / (1 - 0.99 ** n)) + 1e-9);
          units[j] = Math.min(1, Math.max(0, units[j] - scale[j] * step * pull));
        }
      });
    }
  }
}
