import test from 'node:test';
import assert from 'node:assert/strict';
import { similarity, shapedNoise } from '../bench/metric.js';

test('identity, silence, noise and extra tails', () => {
  const x = Float32Array.from({length: 3200}, (_,i) => Math.sin(i*.12));
  assert.equal(similarity(x,x),1);
  assert.equal(similarity(x,new Float32Array(x.length)),0);
  const noise = shapedNoise(x);
  assert.deepEqual(noise,shapedNoise(x));
  const score = similarity(x,noise);
  assert.ok(score > 0 && score < .95);
  assert.ok(similarity(x,Float32Array.of(...x,...x)) < .9);
});
