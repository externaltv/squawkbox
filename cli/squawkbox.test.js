import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nameFor } from './squawkbox.js';
import { bankFromJson } from '../src/bank.js';
import { decodeWav } from '../src/wav.js';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const run = (...args) => new Promise(done => execFile(process.execPath, [path('squawkbox.js'), ...args],
  (error, stdout, stderr) => done({ status: error?.code ?? 0, stdout, stderr })));

test('file names become sound names', () => {
  assert.equal(nameFor('a/Coin_pickup.v2.wav'), 'Coin pickup.v2');
  assert.equal(nameFor('_.wav'), 'Sound');
});

test('finds patches, keeps going past a bad file, and renders a patch back', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'squawkbox-'));
  t.after(() => rm(dir, { recursive: true }));
  const out = join(dir, 'sounds.json'), wav = join(dir, 'coin.wav');

  const found = await run(join(dir, 'missing.wav'), path('../samples/coin.wav'), '-s', '2', '-l', '2', '-o', out);
  assert.equal(found.status, 1);
  assert.match(found.stderr, /missing\.wav: File not found\./);
  const { sounds: [coin] } = bankFromJson(await readFile(out, 'utf8'));
  assert.equal(coin.name, 'coin');
  assert.ok(coin.layers <= 2);

  assert.equal((await run('--render', coin.code, '-o', wav)).status, 0);
  assert.equal(decodeWav(await readFile(wav)).sampleRate, 32000);
});

test('bad options explain themselves', async () => {
  for (const args of [[], ['--nope'], ['a.wav', '-s', '0'], ['a.wav', '-l', '9'], ['a.wav', '-o', 'x.txt'], ['--render', '1tAA']]) {
    const { status, stderr } = await run(...args);
    assert.equal(status, 2, args.join(' '));
    assert.match(stderr, /--help/);
  }
});
