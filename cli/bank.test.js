import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bankFromJson, bankToJson, bankToModule } from '../src/bank.js';

const code = '1n' + 'AA'.repeat(15);

test('any name survives the trip through a module', async t => {
  const names = ['Coin', 'Coin', '__proto__', 'class', `"'\`\${1}</script>`, 'a\u2028b', '音'];
  const dir = await mkdtemp(join(tmpdir(), 'squawkbox-'));
  t.after(() => rm(dir, { recursive: true }));
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  await writeFile(join(dir, 'squawkbox.min.js'), 'export const squawk = (code, options) => ({ code, options });');
  await writeFile(join(dir, 'sounds.js'), bankToModule(names.map(name => ({ name, code })), { vary: 0.2 }));
  const { patches, play } = await import(pathToFileURL(join(dir, 'sounds.js')));
  assert.deepEqual(Object.keys(patches), ['Coin', 'Coin 2', '__proto__', 'class', `"'\`\${1}</script>`, 'a b', '音']);
  assert.deepEqual(play('__proto__', { rate: 2 }), { code, options: { vary: 0.2, rate: 2 } });
  assert.throws(() => play('toString'), /Unknown sound/);
});

test('a bank reads back what it wrote, and skips what is not a patch', () => {
  assert.deepEqual(bankFromJson(bankToJson([{ name: 'Hit', code }])), { sounds: [{ name: 'Hit', code, layers: 1 }], skipped: 0 });
  const { sounds, skipped } = bankFromJson(JSON.stringify([null, 7, { code: 'nope' }, { code }, { name: {}, code }]));
  assert.deepEqual(sounds.map(s => s.name), ['Sound 1', 'Sound 2']);
  assert.equal(skipped, 3);
  assert.throws(() => bankFromJson('{'), /not valid JSON/);
  assert.throws(() => bankFromJson('null'), /no list/);
});
