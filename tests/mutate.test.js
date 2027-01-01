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
