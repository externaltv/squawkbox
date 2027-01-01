import test from 'node:test';
import assert from 'node:assert/strict';
import { render, renderLayer, SR, MAX_SECONDS, KINDS, LAYERS, fromUnit, toUnit } from '../src/synth.js';
import { decode } from '../src/codec.js';
import { patches } from './helpers.js';

test('unit conversions invert each other', () => {
  for (const k of KINDS) for (const [, spec] of LAYERS[k]) {
    if (spec.whole) for (let v = spec.min; v <= spec.max; v++) assert.equal(fromUnit(spec, toUnit(spec, v)), v);
    else for (let i = 0; i <= 100; i++)
      assert.ok(Math.abs(toUnit(spec, fromUnit(spec, i/100)) - i/100) < 1e-12);
  }
});

test('2000 random patches stay finite', () => {
  const patch = patches();
  for (let i = 0; i < 2000; i++) {
    const out = render(patch(1 + i % 3));
    assert.ok(out.length > 0 && out.length <= SR * MAX_SECONDS);
    for (const x of out) if (!Number.isFinite(x)) assert.fail('Nonfinite sample at patch ' + i);
  }
});

test('repeatable tone and seeded noise', () => {
  for (const layer of patches()(2)) {
    const x = render([layer]);
    assert.ok(x.some(v => v !== 0));
    assert.deepEqual(render([layer]), x);
  }
});

test('no layer plays past the length limit, whatever the buffer', () => {
  const patch = decode('1t' + '_'.repeat(36)), long = new Float32Array(5 * SR);
  patch.forEach((l, i) => renderLayer(l, long, i));
  assert.ok(long.subarray(4 * SR).every(v => v === 0));
  assert.deepEqual(long.slice(0, render(patch).length), render(patch));
});

test('a repeating layer is the same hit again and again', () => {
  const [tone] = patches()(1), once = { ...tone, start: 0.01, attack: 0.01, hold: 0.01, decay: 0.03 };
  const hit = render([once]).slice(320), out = render([{ ...once, hits: 3, gap: 0.1, gapBend: 1, hitFade: -6 }]);
  assert.ok(Math.abs(out.length - 0.36 * SR) <= 1);
  // The gaps double, and each hit is 6 dB quieter than the one before.
  for (const [at, level] of [[0.01, 1], [0.11, 10 ** -0.3], [0.31, 10 ** -0.6]]) {
    const from = Math.round(at * SR);
    for (let i = 0; i < hit.length; i++) assert.ok(Math.abs(out[from + i] - hit[i] * level) < 1e-6);
  }
  assert.ok(out.subarray(0.07 * SR, 0.11 * SR).every(v => v === 0));
});

test('fields from before repeats existed are enough', () => {
  const layers = patches()(2), old = layers.map(l => Object.fromEntries(Object.entries(l).filter(([name]) => !/hit|gap/.test(name))));
  assert.deepEqual(render(old), render(layers));
});
