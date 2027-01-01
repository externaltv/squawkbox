import test from 'node:test';
import assert from 'node:assert/strict';
import { Comparer } from '../src/dsp.js';
import { slopes } from '../src/slope.js';
import { LAYERS, SR, layerFromUnits, render, renderLayer, unitsFromLayer } from '../src/synth.js';
import { random } from '../src/cma.js';
import { patches } from './helpers.js';

test('a partial comparison gives the same loss as a full one', () => {
  const rnd = random(3), target = Float32Array.from({ length: 9000 }, () => rnd() - 0.5), comparer = new Comparer(target);
  const rest = Float32Array.from({ length: comparer.total }, () => 0.3 * (rnd() - 0.5));
  for (const [from, to] of [[0, 300], [2000, 2001], [5000, 9000], [comparer.total - 10, comparer.total], [4000, 4000]]) {
    const x = rest.slice();
    for (let i = from; i < to; i++) x[i] += rnd() - 0.5;
    const full = comparer.loss(x);
    comparer.remember(rest);
    assert.ok(Math.abs(comparer.loss(x, from, to) - full) < 1e-9);
    assert.ok(comparer.loss(x, from, to, full / 2) > full / 2);
  }
  assert.ok(comparer.loss(target) < 1e-6);
});

test('the gradient predicts what small changes to a sound do', () => {
  const rnd = random(4), target = Float32Array.from({ length: 6000 }, (_, i) => Math.sin(i / 9) * rnd());
  const comparer = new Comparer(target), x = Float64Array.from({ length: comparer.total }, (_, i) => 0.2 * Math.sin(i / 5) + 0.1 * rnd());
  const grad = new Float64Array(x.length), loss = comparer.gradient(x, grad);
  assert.ok(Math.abs(loss - comparer.loss(x)) < 1e-9);
  const nudge = grad.map(v => v * 1e-4), at = k => comparer.loss(x.map((v, i) => v + k * nudge[i]));
  const expected = nudge.reduce((a, v, i) => a + v * grad[i], 0), actual = (at(1) - at(-1)) / 2;
  assert.ok(Math.abs(actual / expected - 1) < 0.02, `${actual} against ${expected}`);
});

test('setting slopes agree with nudging each setting', () => {
  const rnd = random(5), grad = Float64Array.from({ length: SR }, (_, i) => Math.sin(i * 0.03) + 0.3 * Math.sin(i * 0.21));
  const errors = {}, patch = patches();
  for (let t = 0; t < 12; t++) for (const layer of patch(4)) {
    const { kind } = layer, units = unitsFromLayer(layer).map((u, j) => LAYERS[kind][j][1].off === undefined ? 0.1 + 0.8 * rnd() : u);
    const base = layerFromUnits(kind, units), found = slopes(base, grad, t);
    const total = units => {
      const out = new Float64Array(grad.length);
      renderLayer(layerFromUnits(kind, units), out, t);
      return out.reduce((a, v, i) => a + v * grad[i], 0);
    };
    LAYERS[kind].forEach(([name], j) => {
      // Start and gap land on whole samples, and the rest of these move in steps too.
      if (['start', 'gap', 'gapBend', 'hits', 'jumpAt', 'crush'].includes(name)) return;
      const a = units.slice(), b = units.slice();
      a[j] -= 1e-6; b[j] += 1e-6;
      const expected = (total(b) - total(a)) / 2e-6;
      (errors[kind + ' ' + name] ??= []).push(Math.abs(found[j] - expected) / (Math.abs(expected) + 1e-3));
    });
  }
  for (const name in errors) {
    const sorted = errors[name].sort((a, b) => a - b);
    assert.ok(sorted[sorted.length >> 1] < 0.05, `${name}: ${sorted[sorted.length >> 1]}`);
  }
});

test('sliding in time follows the slope for start and gap', () => {
  const layer = { ...patches()(1)[0], start: 0.2, attack: 0.02, hold: 0.05, decay: 0.1, f0: 200, f1: 200, f2: 200, vibDepth: 0, jump: 0, fm0: 0, fm1: 0, hits: 3, gap: 0.2, gapBend: 0, hitFade: 0 };
  const grad = Float64Array.from({ length: SR }, (_, i) => Math.sin(i * 0.04)), score = l => render([l], 1).reduce((a, v, i) => a + v * grad[i], 0);
  const found = slopes(layer, grad, 0), at = name => LAYERS.tone.findIndex(([n]) => n === name), d = 3 / SR;
  const start = (score({ ...layer, start: 0.2 + d }) - score({ ...layer, start: 0.2 - d })) / (2 * d) * 2;
  const gap = (score({ ...layer, gap: 0.2 + d }) - score({ ...layer, gap: 0.2 - d })) / (2 * d) * 0.2 * Math.log(500);
  assert.ok(Math.abs(found[at('start')] - start) < 0.05 * Math.abs(start) + 0.05, `${found[at('start')]} against ${start}`);
  assert.ok(Math.abs(found[at('gap')] - gap) < 0.05 * Math.abs(gap) + 0.05, `${found[at('gap')]} against ${gap}`);
});
