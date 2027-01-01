// The plan: add layers one at a time, each from many starting points, then refine them all together.
import { renderLayer } from './synth.js';
import { encode, quantize } from './codec.js';
import { Comparer } from './dsp.js';
import { random } from './cma.js';

// Lets a click on Stop, or the time limit, get a turn between pieces of work.
const breathe = () => new Promise(ok => setTimeout(ok));

const WORTH_IT = 0.985; // a new layer has to cut the error by at least 1.5 %

async function startWorker(target, track) {
  const url = new URL('./worker.js', import.meta.url);
  let worker, listen;
  if (typeof Worker !== 'undefined') {
    worker = new Worker(url, { type: 'module' });
    listen = (ok, bad) => { worker.onmessage = e => ok(e.data); worker.onerror = e => bad(new Error(e.message || 'The search worker could not start.')); };
  } else {
    worker = new (await import('node:worker_threads')).Worker(url);
    listen = (ok, bad) => { worker.removeAllListeners(); worker.on('message', ok); worker.on('error', bad); };
  }
  track(worker); // before waiting, so a worker that is still starting can be stopped too
  await new Promise((ok, bad) => listen(ok, bad));
  worker.postMessage({ target });
  return {
    run: (job, onBest) => new Promise((ok, bad) => {
      listen(m => m.done ? ok(m) : onBest(m), bad);
      worker.postMessage({ job });
    }),
  };
}

const cores = () => Math.max(1, Math.min(12, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1));

/** Find a patch that sounds like `samples` (from `prepare`). See docs/INTERNALS.md. */
export async function fit(samples, { seconds = 20, maxLayers = 5, from, signal, onProgress, seed = 1, workers = cores() } = {}) {
  const began = performance.now();
  const clock = () => (performance.now() - began) / 1000;
  const state = { patch: null, code: '', match: 0, evals: 0, elapsed: 0, seconds, stage: 'sketch', layers: 0 };
  const report = () => ({ ...state, elapsed: clock() });
  if (!samples.length || signal?.aborted) return report();

  const comparer = new Comparer(samples), rnd = random(seed);
  const nextSeed = () => Math.floor(rnd() * 2 ** 32);
  let bestLoss = Infinity, told = 0;

  const score = patch => {
    const out = new Float32Array(comparer.total);
    patch.forEach((l, i) => renderLayer(l, out, i));
    return comparer.loss(out) + comparer.overrun(patch);
  };
  // Everything shown or returned is scored after rounding to the patch format.
  const offer = patch => {
    const rounded = quantize(patch), loss = score(rounded);
    if (loss < bestLoss && loss < 1) {
      bestLoss = loss;
      Object.assign(state, { patch: rounded, code: encode(rounded), match: 1 - loss, layers: rounded.length });
    }
  };

  const initial = from?.slice(0, maxLayers) ?? [];
  if (initial.length) offer(initial);

  const pool = [], threads = [];
  let halt, over = false;
  const stopped = new Promise(ok => { halt = ok; });
  const timer = setTimeout(() => halt('time'), seconds * 1000);
  const onAbort = () => halt('abort');
  signal?.addEventListener('abort', onAbort);
  const ticker = onProgress && setInterval(() => onProgress(report()), 100);

  /** Run jobs across the pool, then give back the results, best first. */
  const runAll = async jobs => {
    const queue = jobs.slice(), results = [];
    await Promise.all(pool.map(async w => {
      for (let job; (job = queue.shift());) {
        let seen = 0;
        const note = m => { state.evals += m.evals - seen; seen = m.evals; };
        const done = await w.run(job, m => { note(m); if (m.loss < bestLoss) offer(m.patch); });
        note(done);
        if (done.loss < bestLoss) offer(done.patch);
        results.push(done);
      }
    }));
    return results.sort((a, b) => a.loss - b.loss);
  };

  const all = patch => patch.map((_, i) => i);
  const spread = (list, job) => runAll(pool.map((_, i) => ({ seed: nextSeed(), ...job(list[i % list.length], i) })));

  const plan = async () => {
    // Up to half the time goes on finding layers, split between up to maxLayers rounds.
    const round = seconds * 500 / maxLayers;
    let patch = initial, loss = patch.length ? score(patch) : 1;
    while (patch.length < maxLayers && !over) {
      const index = patch.length;
      const { ideas } = await pool[0].run({ guess: { patch, count: 40, seed: nextSeed() } });
      const unscored = ideas.slice();
      await Promise.all(pool.map(async w => {
        for (let idea; (idea = unscored.shift());) {
          idea.loss = (await w.run({ score: idea.patch })).loss;
          state.evals++;
        }
      }));
      ideas.sort((x, y) => x.loss - y.loss);
      const grown = await spread(ideas.slice(0, pool.length), idea => ({ ...idea, free: [index], ms: round * 0.5 }));
      // Keep the best few, and let every layer move to make room for the new one.
      const fitted = await spread(grown.slice(0, Math.ceil(pool.length / 3)), (g, i) =>
        ({ patch: g.patch, free: i % 3 === 2 ? all(g.patch) : [i % 3 ? index : i % g.patch.length], sigma: 0.05, ms: round * 0.5 }));
      if (fitted[0].loss > loss * WORTH_IT) break;
      ({ patch, loss } = fitted[0]);
    }
    if (!patch.length) return;

    state.stage = 'polish';
    for (let turn = 0; !over; turn++) {
      // Long enough for a few hundred tries each, however fast this machine is.
      const ms = Math.max(200, Math.min(seconds * 100, 250 * clock() * 1000 * pool.length / state.evals));
      const results = await spread([patch], (p, i) => {
        const layer = (turn + i) % p.length;
        if (i % 4 === 3) return { patch: p, free: all(p), sigma: 0.01, ms };
        if (i % 4 === 2) return { patch: p, free: [layer], sigma: 0.25, bold: turn % 2 === 1, ms };
        return { patch: p, free: [layer], sigma: i % 4 ? 0.08 : 0.02, ms };
      });
      // Workers improved different layers of the same patch, so their gains often add up.
      const before = patch;
      for (const r of results) {
        if (r.loss >= loss && r !== results[0]) continue;
        const mixed = patch.map((l, i) => JSON.stringify(r.patch[i]) === JSON.stringify(before[i]) ? l : r.patch[i]);
        await breathe();
        const mixedLoss = score(mixed);
        if (mixedLoss < loss) { patch = mixed; loss = mixedLoss; }
      }
      offer(patch);
    }
  };

  try {
    await Promise.race([stopped, (async () => {
      await Promise.all(Array.from({ length: workers }, async () => {
        pool.push(await startWorker(samples, t => { threads.push(t); if (over) t.terminate(); }));
      }));
      await plan();
    })()]);
  } finally {
    clearTimeout(timer);
    clearInterval(ticker);
    signal?.removeEventListener('abort', onAbort);
    over = true;
    for (const t of threads) t.terminate();
  }
  const result = report();
  onProgress?.(result);
  return result;
}
