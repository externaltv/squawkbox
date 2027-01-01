import test from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, quantize } from '../src/codec.js';
import { unitsFromLayer } from '../src/synth.js';
import { patches } from './helpers.js';

test('12-bit round trip and stable codes', () => {
  const patch = patches();
  for (let i = 0; i < 250; i++) {
    const p = patch(i % 8 + 1), code = encode(p), q = decode(code);
    assert.match(code, /^1[-_a-zA-Z0-9]+$/);
    assert.equal(encode(q), code);
    assert.deepEqual(quantize(q), q);
    assert.equal(q.length, p.length);
    p.forEach((l, j) => {
      assert.equal(l.kind, q[j].kind);
      const u = unitsFromLayer(q[j]);
      unitsFromLayer(l).forEach((x, k) => assert.ok(Math.abs(x - u[k]) < .5 / 4095 + 1e-12));
    });
  }
});

test('rejects partial layers, bad digits and oversized patches', () => {
  const code = encode(patches()(1));
  for (let i = 0; i < code.length; i++) assert.throws(() => decode(code.slice(0,i)), Error);
  for (const s of [null, {}, '1__proto__', code + 't', code.slice(0,-1) + '!',
    '1' + code.slice(1).repeat(9), '1t' + 'A'.repeat(100000)])
    assert.throws(() => decode(s), /patch/i);
});
