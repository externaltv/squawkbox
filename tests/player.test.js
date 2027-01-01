import test from 'node:test';
import assert from 'node:assert/strict';
import { squawk } from '../player/squawkbox.js';
import { squawk as tiny } from '../player/squawkbox.min.js';
import { render } from '../src/synth.js';
import { encode, decode } from '../src/codec.js';
import { patches } from './helpers.js';

// Each player keeps the first AudioContext it makes, so they all report to the same log.
const log = { contexts: 0, buffers: 0 };
function fakeAudio(t) {
  Object.assign(log, { contexts: 0, resumed: false, stuck: false });
  globalThis.AudioContext = class {
    constructor() { log.contexts++; }
    get state() { return log.resumed && !log.stuck ? 'running' : 'suspended'; }
    resume() { log.resumed = true; }
    createBuffer(ch,n,sr) {
      assert.equal(sr, 32000);
      assert.equal(ch, 1);
      log.buffers++;
      return { copyToChannel(x) { assert.equal(x.length, n); this.samples = x; } };
    }
    createBufferSource() {
      return { playbackRate: {}, connect(g) { this.g = g; }, start() { this.started = true; }, stop() { this.stopped = true; } };
    }
    createGain() { return { gain: {}, connect() {} }; }
  };
  t.after(() => { delete globalThis.AudioContext; });
  return log;
}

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

  test(name + ' reads a repeat block that says once', () => {
    const [tone] = patches()(1), twice = encode([{ ...tone, hits: 2 }]), once = twice.slice(0, 38) + 'rAA' + twice.slice(41);
    const expected = render(decode(once));
    assert.deepEqual(player.render(once), expected);
    assert.deepEqual(expected, render(decode(twice.slice(0, 38))));
  });

  test(name + ' reuses buffers and evicts old entries', t => {
    const log = fakeAudio(t), patch = patches(), code = encode(patch(1));
    const first = player(code, { rate: 2, volume: .3 });
    assert.ok(first.started && log.resumed);
    assert.equal(first.playbackRate.value, 2);
    assert.equal(first.g.gain.value, .3);
    for (let i = 0; i < 127; i++) player(encode(patch(1)));
    assert.equal(player(code).buffer, first.buffer);
    // Playing it again made it the newest, so it outlives all the others.
    for (let i = 0; i < 127; i++) player(encode(patch(1)));
    assert.equal(player(code).buffer, first.buffer);
    for (let i = 0; i < 128; i++) player(encode(patch(1)));
    assert.notEqual(player(code).buffer, first.buffer);
    assert.equal(log.contexts, 1);
  });

  test(name + ' vary changes each call a little, and only when asked', t => {
    const log = fakeAudio(t), code = encode(patches(7)(3)), exact = player.render(code);
    for (let i = 0; i < 5; i++) {
      const node = player(code);
      assert.deepEqual(node.buffer.samples, exact);
      assert.equal(node.playbackRate.value, 1);
      assert.equal(node.g.gain.value, 1);
    }
    for (const vary of [.05, .4, 1, 7]) {
      const before = log.buffers, seen = new Set(), rates = new Set();
      for (let i = 0; i < 200; i++) {
        const node = player(code, { vary, volume: .5, rate: 2 }), { samples } = node.buffer;
        seen.add(samples);
        rates.add(node.playbackRate.value);
        assert.ok(Math.abs(Math.log2(node.playbackRate.value / 2)) <= Math.min(1, vary) / 6 + 1e-9);
        assert.ok(node.g.gain.value <= .5 && node.g.gain.value >= .37);
      }
      // A few takes, however often it plays, so a busy game does not keep rendering.
      assert.ok(seen.size > 1 && seen.size <= 6);
      assert.ok(log.buffers - before <= 6);
      assert.ok(rates.size > 190);
      for (const x of seen) {
        assert.ok(x.every(Number.isFinite));
        assert.notDeepEqual(x, exact);
        assert.ok(Math.abs(Math.log2(x.length / exact.length)) < .5);
      }
    }
    assert.deepEqual(player.render(code), exact);
  });

  test(name + ' drops sounds that were asked for while the page was still locked', async t => {
    const log = fakeAudio(t), code = encode(patches()(1));
    log.stuck = true;
    const early = player(code);
    await new Promise(ok => setTimeout(ok, 400));
    assert.ok(early.stopped);
    log.stuck = false;
    const late = player(code);
    await new Promise(ok => setTimeout(ok, 400));
    assert.ok(!late.stopped);
  });
}
