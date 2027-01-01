import test from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, quantize } from '../src/codec.js';
import { LAYERS, unitsFromLayer } from '../src/synth.js';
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
      if (l.hits === 1) return assert.deepEqual([q[j].hits, q[j].gap, q[j].gapBend, q[j].hitFade], [1, 0.1, 0, 0]);
      const u = unitsFromLayer(q[j]);
      unitsFromLayer(l).forEach((x, k) => assert.ok(Math.abs(x - u[k]) < .5 / 4095 + 1e-12));
    });
  }
});

test('only repeating layers pay for the repeat settings', () => {
  const [tone, noise] = patches()(2);
  assert.equal(encode([tone]).length, 38);
  assert.equal(encode([noise]).length, 32);
  const twice = { ...tone, hits: 2, gap: 0.2, gapBend: 0, hitFade: -3 };
  assert.equal(encode([twice]).length, 38 + 9);
  assert.equal(quantize([twice])[0].hits, 2);
  // Patches from before repeats existed do not have the fields at all.
  const old = Object.fromEntries(Object.entries(tone).filter(([name]) => !/hit|gap/.test(name)));
  assert.equal(encode([old]), encode([tone]));
  assert.deepEqual(Object.keys(decode(encode([old]))[0]), ['kind', ...LAYERS.tone.map(([name]) => name)]);
});

test('rejects partial layers, bad digits and oversized patches', () => {
  for (const code of [encode(patches()(1)), encode(patches()(3).slice(2))]) {
    // A repeating layer without its last part is still a whole layer that does not repeat.
    for (let i = 0; i < code.length; i++) if (i !== 38) assert.throws(() => decode(code.slice(0,i)), Error);
    for (const s of [null, {}, '1__proto__', code + 't', code + 'r', code.slice(0,-1) + '!',
      '1' + code.slice(1).repeat(9), '1t' + 'A'.repeat(100000)])
      assert.throws(() => decode(s), /patch/i);
  }
});
