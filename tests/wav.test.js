import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeWav, decodeWav } from '../src/wav.js';

test('mono PCM round trip, clipping and partial last frame', () => {
  const b = encodeWav([-2,-.25,0,.25,2], 44100);
  assert.equal(b.length, 54);
  assert.deepEqual(decodeWav(b.buffer), {
    sampleRate: 44100, samples: Float32Array.of(-1,-.25,0,.25,32767/32768),
  });
  assert.deepEqual([...decodeWav(b.subarray(0,51)).samples], [-1,-.25,0]);
});

// One stereo frame after odd-sized metadata, inside a larger buffer.
function fixture(format, bits, data, extended) {
  const n = extended ? 40 : 16;
  const b = Buffer.alloc(50 + n + data.length).subarray(4);
  b.write('RIFF');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEJUNK', 8);
  b.writeUInt32LE(1, 16);
  b.write('fmt ',22);
  b.writeUInt32LE(n,26);
  b.writeUInt16LE(extended ? 65534 : format,30);
  b.writeUInt16LE(2,32);
  b.writeUInt32LE(48000,34);
  b.writeUInt32LE(48000 * bits / 4,38);
  b.writeUInt16LE(bits / 4,42);
  b.writeUInt16LE(bits,44);
  if (extended) {
    b.writeUInt16LE(22,46);
    b.writeUInt16LE(bits,48);
    b.set([format,0,0,0,0,0,16,0,128,0,0,170,0,56,155,113],54);
  }
  b.write('data',30+n);
  b.writeUInt32LE(data.length,34+n);
  b.set(data,38+n);
  return b;
}

test('mixdown, bit depths and extensible format', () => {
  for (const [format,bits,data] of [
    [1,8,[0,192]], [1,16,[0,128,0,64]], [1,24,[1,0,128,0,0,64]],
    [1,32,[0,0,0,128,0,0,0,64]], [3,32,[0,0,128,191,0,0,0,63]],
  ]) for (const extended of [false,true]) {
    const x = decodeWav(fixture(format,bits,data,extended));
    assert.equal(x.sampleRate,48000);
    assert.deepEqual([...x.samples], [bits === 24 ? -.25 + 2 ** -24 : -.25]);
  }
});

test('64-bit floats, and streamed files that do not say how long they are', () => {
  const data = Buffer.alloc(16);
  data.writeDoubleLE(-1, 0); data.writeDoubleLE(.5, 8);
  const b = fixture(3, 64, data);
  assert.deepEqual([...decodeWav(b).samples], [-.25]);
  const pcm = encodeWav([.5, -.5, .25], 8000);
  for (const size of [0, 0xffffffff]) {
    const streamed = Buffer.from(pcm);
    streamed.writeUInt32LE(size, 4);
    streamed.writeUInt32LE(size, 40);
    assert.deepEqual(decodeWav(streamed).samples, Float32Array.of(.5, -.5, .25));
  }
});

test('bad headers and unsupported codecs fail clearly', () => {
  for (const b of [null, new Uint8Array(55), encodeWav([], 44100).slice(0,30),
    fixture(7,8,[0,0]), fixture(3,16,[0,0,0,0])])
    assert.throws(() => decodeWav(b), /WAV/);
});
