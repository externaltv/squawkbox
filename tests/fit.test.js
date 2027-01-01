import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { prepare } from '../src/dsp.js';
import { fit } from '../src/fit.js';
import { decode } from '../src/codec.js';
import { guesses } from '../src/guess.js';
import { random } from '../src/cma.js';
import { SR } from '../src/synth.js';
import { patches } from './helpers.js';

const tone = prepare(Float32Array.from({length: 6400}, (_,i) =>
  Math.sin(2*Math.PI*440*i/SR) * Math.exp(-i/2000)), SR);

function check(p) {
  assert.ok(p.match >= 0 && p.match <= 1);
  assert.ok(p.stage === 'sketch' || p.stage === 'polish');
  assert.ok(p.elapsed >= 0 && p.elapsed <= p.seconds + 0.5);
  if (p.patch) {
    assert.deepEqual(decode(p.code),p.patch);
    assert.equal(p.layers,p.patch.length);
  } else {
    assert.equal(p.code,'');
    assert.equal(p.match,0);
    assert.equal(p.layers,0);
  }
}

test('progress is monotone and returns a usable patch', async () => {
  const reports = [];
  const result = await fit(tone, {
    seconds: 1.5, workers: 1, maxLayers: 2, onProgress: p => reports.push(p),
  });
  assert.ok(reports.length >= 2);
  let best = 0, evals = 0;
  for (const p of [...reports,result]) {
    check(p);
    assert.ok(p.match >= best && p.evals >= evals && p.layers <= 2);
    best = p.match;
    evals = p.evals;
  }
  assert.ok(result.patch && best > 0 && evals > 0);
});

test('aborting returns the best patch already reported', async () => {
  const ctl = new AbortController();
  let atAbort;
  const result = await fit(tone, {
    seconds: 10, workers: 1, signal: ctl.signal,
    onProgress(p) {
      if (!atAbort && p.patch) {
        atAbort = p;
        ctl.abort();
      }
    },
  });
  assert.ok(atAbort && result.elapsed < 9);
  check(result);
  assert.equal(result.code, atAbort.code);
  assert.equal(result.match, atAbort.match);
});

test('silence, pre-abort and very short input', async () => {
  for (const p of [
    await fit(prepare(new Float32Array(800), SR)),
    await fit(tone, {signal: AbortSignal.abort()}),
  ]) {
    check(p);
    assert.equal(p.evals, 0);
    assert.equal(p.patch, null);
  }
  check(await fit(prepare(Float32Array.of(0,1,-1,0),SR), {seconds: 1, workers: 1}));
});

test('carrying on from a patch never gives a worse one', async () => {
  const first = await fit(tone, { seconds: 0.6, workers: 1 });
  const next = await fit(tone, { seconds: 0.4, workers: 1, from: first.patch });
  assert.ok(next.match >= first.match);
  assert.equal(next.seconds, 0.4);
});

test('a run that ends while workers are starting leaves nothing running', () => {
  const url = new URL('../src/fit.js', import.meta.url);
  const script = `const { fit } = await import(${JSON.stringify(url)});
    await fit(Float32Array.from({ length: 6400 }, (_, i) => Math.sin(i / 10)), { seconds: 0.001, workers: 1 });`;
  const { status, signal } = spawnSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 15000 });
  assert.equal(signal, null, 'Node was still running after 15 s');
  assert.equal(status, 0);
});

test('a starting patch is cut down to maxLayers', async () => {
  const layer = {
    ...patches()(1)[0], gain: 0.25, start: 0, attack: 0.001, hold: 0.001, decay: 0.3, curve: 4,
    f0: 440, f1: 440, f2: 440, vibDepth: 0, jump: 0, fm0: 0, fm1: 0, drive: 0,
  };
  const result = await fit(tone, { seconds: 0.3, workers: 1, maxLayers: 3, from: Array(5).fill(layer) });
  assert.ok(result.layers > 0 && result.layers <= 3);
});

test('a four second sound does not hold up a short time limit', async () => {
  const long = Float32Array.from({ length: 4 * SR }, (_, i) => Math.sin(i / 10));
  let last = performance.now(), gap = 0;
  const beat = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; }, 5);
  await fit(long, { seconds: 1, workers: 1 });
  clearInterval(beat);
  assert.ok(gap < 500, `blocked for ${Math.round(gap)} ms`);
});

test('first guesses are always usable numbers', () => {
  const target = new Float32Array(1024), current = new Float32Array(1024);
  target[1023] = 1;
  current[895] = 1.1;
  const ideas = guesses(target, current, 40, random(1));
  assert.equal(ideas.length, 40);
  for (const { x } of ideas) assert.ok(x.every(v => v >= 0 && v <= 1));
});
