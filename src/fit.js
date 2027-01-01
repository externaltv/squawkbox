// The plan: add layers one at a time, each from many starting points, then refine the best few patches.
import { MAX_LAYERS, encode, quantize } from './codec.js';
import { Searcher } from './search.js';
import { random } from './cma.js';

const WORTH_IT = 0.985; // a new layer has to cut the error by at least 1.5 %
const KEEP = 3; // unfinished patches carried along, in case the best one so far is a dead end
const TURNS = 4; // rounds of refining, each with smaller steps and fewer patches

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
  maxLayers = Math.min(maxLayers, MAX_LAYERS);

  const rnd = random(seed), nextSeed = () => Math.floor(rnd() * 2 ** 32);
  let bestLoss = 1;
  // Everything shown or returned was scored after rounding to the patch format.
  const offer = ({ patch, loss }) => {
    if (loss >= bestLoss) return;
    bestLoss = loss;
    Object.assign(state, { patch, code: encode(patch), match: 1 - loss, layers: patch.length });
  };

  const initial = quantize(from?.slice(0, maxLayers) ?? []);
  let beam = [{ patch: initial, loss: initial.length ? new Searcher(samples).score(initial) : 1 }];
  if (initial.length) offer(beam[0]);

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
        const note = m => { state.evals += m.evals - seen; seen = m.evals; offer(m); };
        const done = await w.run({ ...job, seed: nextSeed() }, note);
        note(done);
        results.push({ ...job, ...done });
      }
    }));
    return results.sort((a, b) => a.loss - b.loss);
  };

  const plan = async () => {
    // Up to half the time goes on finding layers, split between up to maxLayers rounds.
    const round = seconds * 500 / maxLayers;
    while (beam[0].patch.length < maxLayers && !over) {
      const lists = await Promise.all(beam.map(({ patch }, i) =>
        pool[i % pool.length].run({ guess: { patch, count: 40, seed: nextSeed() } })));
      const scored = await runAll(lists.flatMap(({ ideas }, from) => ideas.map(idea => ({ ...idea, from }))));
      const grown = await runAll(pool.map((_, i) => {
        const ideas = scored.filter(({ from }) => from === i % beam.length);
        const { patch, sigma } = ideas[Math.floor(i / beam.length)];
        return { patch, sigma, free: patch.length - 1, explore: round / 2, descend: round / 2, rate: 0.003 };
      }));
      if (grown[0].loss > beam[0].loss * WORTH_IT) break;
      beam = grown.slice(0, Math.min(KEEP, pool.length));
    }
    if (!beam[0].patch.length) return;

    state.stage = 'polish';
    const ms = Math.max(50, (seconds - clock()) * 1000 / TURNS - 5);
    for (let turn = 0; !over; turn++) {
      const rate = 0.004 / 2 ** Math.min(turn, TURNS - 1);
      // One worker slides each patch downhill. The rest shake one layer first, to get out of a rut.
      const results = await runAll(pool.map((_, i) => {
        const { patch } = beam[i % beam.length];
        if (i < beam.length && (pool.length > 1 || turn % 2 === 0)) return { patch, descend: ms, rate };
        return { patch, free: (turn + i) % patch.length, sigma: i % 2 ? 0.02 : 0.08, explore: ms / 2, descend: ms / 2, rate };
      }));
      beam = [...results, ...beam].sort((a, b) => a.loss - b.loss).slice(0, Math.max(1, KEEP - turn));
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
