import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decode, encode } from '../src/codec.js';
import { render } from '../src/synth.js';
import { squawk } from '../player/squawkbox.js';
import { squawk as tiny } from '../player/squawkbox.min.js';

// Forty samples of each sound, as rendered by the first public version (82b16bc). Links with these
// codes are out there, so never regenerate this file to make a test pass.
const golden = JSON.parse(await readFile(new URL('golden.json', import.meta.url), 'utf8'));

for (const [name, play] of [['src', code => render(decode(code))], ['player', squawk.render], ['minified player', tiny.render]]) {
  test(name + ' plays old codes as it always has', () => {
    for (const { code, length, energy, samples } of golden) {
      const x = play(code);
      assert.equal(x.length, length);
      // Engines may round Math.pow and friends differently in the last digit, hence the tolerance.
      samples.forEach((v, i) => assert.ok(Math.abs(x[Math.floor(i * (length - 1) / 39)] - v) < 1e-5, code));
      assert.ok(Math.abs(x.reduce((a, v) => a + v * v, 0) - energy) < 1e-4 * (energy + 1), code);
    }
  });
}

test('old codes do not change when saved again', () => {
  for (const { code } of golden) assert.equal(encode(decode(code)), code);
});
