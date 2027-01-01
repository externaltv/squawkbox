import test from 'node:test';
import assert from 'node:assert/strict';
import { mutate } from '../src/mutate.js';
import { patches } from './helpers.js';
import { LAYERS } from '../src/synth.js';

test('mutation is seeded, bounded and non-destructive', () => {
  const p = patches()(4), original = structuredClone(p);
  const changed = mutate(p,.6,27);
  assert.deepEqual(changed,mutate(p,.6,27));
  assert.notDeepEqual(changed,mutate(p,.6,28));
  assert.deepEqual(p,original);
  for (let seed = 0; seed < 100; seed++) {
    const q = mutate(p,seed/99,seed);
    assert.ok(q.length >= 1 && q.length <= 8);
    for (const l of q) for (const [key,{min,max}] of LAYERS[l.kind])
      assert.ok(l[key] >= min - 1e-10 && l[key] <= max + 1e-10);
  }
});

test('repeats vary too, but a layer that plays once still does', () => {
  const p = patches()(4), seen = new Set();
  for (let seed = 0; seed < 50; seed++) {
    const q = mutate(p, 1, seed);
    for (const i of [0, 1]) assert.deepEqual([q[i].hits, q[i].gap, q[i].gapBend, q[i].hitFade], [1, 0.1, 0, 0]);
    assert.ok(Number.isInteger(q[2].hits));
    seen.add(q[2].gap);
  }
  assert.ok(seen.size > 40);
});
