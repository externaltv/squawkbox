import test from 'node:test';
import assert from 'node:assert/strict';
import { prepare, melSpectrogram } from '../src/dsp.js';
import { SR, MAX_SECONDS } from '../src/synth.js';

test('resample, trim and normalize', () => {
  const x = new Float32Array(16000);
  for (let i = 4000; i < 12000; i++) x[i] = .1 * Math.sin(Math.PI * i / 8);
  const y = prepare(x,16000);
  assert.ok(Math.abs(y.length - SR / 2) < 500);
  assert.ok(Math.abs(Math.max(...y) - .9) < .01);
  const long = Float32Array.from({length: SR * 6}, (_,i) => Math.sin(i));
  assert.equal(prepare(long,SR).length, SR * MAX_SECONDS);
});

test('silence and short samples', () => {
  assert.equal(prepare(new Float32Array(500), SR).length, 0);
  assert.ok(prepare(Float32Array.of(1,-1), SR).every(Number.isFinite));
});

test('mel frames respond to sound and stay normalized', () => {
  const x = Float32Array.from({length: SR}, (_,i) => i < SR/2 ? Math.sin(i) : 0);
  const {data, bands, frames} = melSpectrogram(x);
  assert.ok(data instanceof Float32Array && bands > 1 && frames > 1);
  assert.equal(data.length, bands * frames);
  assert.ok(data.every(x => x >= 0 && x <= 1));
  assert.ok(Math.max(...data.slice(0,bands*3)) > Math.max(...data.slice(-bands*3)));
  assert.deepEqual(melSpectrogram(x).data, data);
});

test('a stray click, an offset or a bad sample does not hide the sound', () => {
  for (const rate of [8000, 32000, 96000]) {
    const x = Float32Array.from({ length: 6 * rate }, (_, i) =>
      0.05 + (i >= 5 * rate ? 0.3 * Math.sin(2 * Math.PI * 440 * i / rate) : 0));
    x[0] = 1;
    x[5.5 * rate] = NaN;
    const seconds = prepare(x, rate).length / 32000;
    assert.ok(Math.abs(seconds - 1) < 0.05, `${rate} Hz kept ${seconds} s`);
  }
});

test('a constant offset alone is silence at every rate', () => {
  for (const rate of [8000, 32000, 44100, 96000]) {
    assert.equal(prepare(new Float32Array(rate).fill(0.05), rate).length, 0);
  }
});
