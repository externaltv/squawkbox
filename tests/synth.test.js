import test from 'node:test';
import assert from 'node:assert/strict';
import { render, renderLayer, SR, MAX_SECONDS, KINDS, LAYERS, fromUnit, toUnit } from '../src/synth.js';
import { decode } from '../src/codec.js';
import { patches } from './helpers.js';

test('unit conversions invert each other', () => {
  for (const k of KINDS) for (const [, spec] of LAYERS[k]) {
    for (let i = 0; i <= 100; i++)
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
