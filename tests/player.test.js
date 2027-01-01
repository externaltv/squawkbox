import test from 'node:test';
import assert from 'node:assert/strict';
import { squawk } from '../player/squawkbox.js';
import { squawk as tiny } from '../player/squawkbox.min.js';
import { render } from '../src/synth.js';
import { encode, decode } from '../src/codec.js';
import { patches } from './helpers.js';

for (const player of [squawk, tiny]) {
  const name = player === tiny ? 'minified' : 'readable';
  test(name + ' exact playback', () => {
    const patch = patches();
    for (let i = 0; i < 150; i++) {
      const code = encode(patch(1 + i % 8, [0, 1, .5][Math.floor(i / 8)]));
      const actual = player.render(code), expected = render(decode(code));
      assert.equal(actual.length, expected.length);
      const mismatch = actual.findIndex((x,j) => !Object.is(x, expected[j]));
      assert.equal(mismatch, -1, code);
    }
    for (const s of ['', '1', '1tAA', '1x', null]) assert.throws(() => player.render(s));
  });

  test(name + ' reuses buffers and evicts old entries', t => {
    let contexts = 0, resumed = false;
    globalThis.AudioContext = class {
      state = 'suspended';
      constructor() { contexts++; }
      resume() { resumed = true; }
      createBuffer(ch,n,sr) {
        assert.equal(sr, 32000);
        assert.equal(ch, 1);
        return { copyToChannel(x) { assert.equal(x.length, n); } };
      }
      createBufferSource() {
        return { playbackRate: {}, connect(g) { this.g = g; }, start() { this.started = true; } };
      }
      createGain() { return { gain: {}, connect() {} }; }
    };
    t.after(() => { delete globalThis.AudioContext; });
    const patch = patches(), code = encode(patch(1));
    const first = player(code, { rate: 2, volume: .3 });
    assert.ok(first.started && resumed);
    assert.equal(first.playbackRate.value, 2);
    assert.equal(first.g.gain.value, .3);
    assert.equal(player(code).buffer, first.buffer);
    for (let i = 0; i < 32; i++) player(encode(patch(1)));
    assert.notEqual(player(code).buffer, first.buffer);
    assert.equal(contexts, 1);
  });
}
