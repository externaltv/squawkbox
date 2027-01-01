#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { bankToJson, bankToModule, cleanName } from '../src/bank.js';
import { decode } from '../src/codec.js';
import { prepare } from '../src/dsp.js';
import { fit } from '../src/fit.js';
import { render, SR } from '../src/synth.js';
import { decodeWav, encodeWav } from '../src/wav.js';

const HELP = `Turn sound effects into tiny synth patches.

  squawkbox <sound.wav ...> [options]     find a patch for each sound
  squawkbox --render <code> -o out.wav    turn a patch back into a WAV

Options
  -s, --seconds <n>   search time for each sound (default 20)
  -l, --layers <n>    most layers to use, 1 to 8 (default 5)
  -o, --out <file>    save a sound bank: .js to play, .json to open in the app
      --render <code> render a patch instead of searching
  -h, --help          show this help

Only WAV files are read. To convert another format: ffmpeg -i sound.mp3 sound.wav`;

class UsageError extends Error {}

function readArgs(argv) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        seconds: { type: 'string', short: 's', default: '20' },
        layers: { type: 'string', short: 'l', default: '5' },
        out: { type: 'string', short: 'o' },
        render: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
}

/** "Coin_pickup.wav" becomes "Coin pickup". */
export const nameFor = file => cleanName(basename(file, extname(file)).replace(/_+/g, ' '), 'Sound');

async function search(file, options) {
  const { samples, sampleRate } = decodeWav(await readFile(file));
  const target = prepare(samples, sampleRate);
  if (!target.length) throw new Error('This file is silent.');
  const live = process.stderr.isTTY;
  const result = await fit(target, {
    ...options,
    onProgress: live && (p => process.stderr.write(`\r${basename(file)}  ${(p.match * 100).toFixed(1)}%  ${p.elapsed.toFixed(0)}/${p.seconds} s `)),
  });
  if (live) process.stderr.write('\r\x1b[K');
  if (!result.code) throw new Error('No match found. Try a longer --seconds.');
  return result;
}

async function main(argv) {
  const { values, positionals: files } = readArgs(argv);
  if (values.help) return console.log(HELP);

  if (values.render !== undefined) {
    if (!values.out) throw new UsageError('--render needs an output file, for example -o out.wav');
    return writeFile(values.out, encodeWav(render(decode(values.render)), SR));
  }

  const seconds = Number(values.seconds), maxLayers = Number(values.layers);
  if (!files.length) throw new UsageError('Give at least one WAV file.');
  if (!(seconds > 0 && seconds <= 3600)) throw new UsageError('--seconds must be more than 0 and at most 3600.');
  if (!(Number.isInteger(maxLayers) && maxLayers >= 1 && maxLayers <= 8)) throw new UsageError('--layers must be a whole number from 1 to 8.');
  if (values.out && !['.js', '.mjs', '.json'].includes(extname(values.out))) throw new UsageError('--out must end in .js, .mjs or .json.');

  const sounds = [];
  for (const file of files) {
    try {
      const { code, match } = await search(file, { seconds, maxLayers });
      const name = nameFor(file);
      sounds.push({ name, code });
      console.error(`${name}: ${(match * 100).toFixed(1)}% match, ${code.length} characters`);
      if (!values.out) console.log(code);
    } catch (error) {
      // One bad file should not throw away the sounds already found.
      console.error(`${file}: ${error.code === 'ENOENT' ? 'File not found.' : error.message}`);
      process.exitCode = 1;
    }
  }
  if (values.out && sounds.length) await writeFile(values.out, extname(values.out) === '.json' ? bankToJson(sounds) : bankToModule(sounds));
}

// True when run as a command, including through the link npm makes for it.
const { argv } = process;
if (argv[1] && realpathSync(argv[1]) === fileURLToPath(import.meta.url)) {
  main(argv.slice(2)).catch(error => {
    console.error(error.message + (error instanceof UsageError ? '\nRun squawkbox --help for the options.' : ''));
    process.exitCode = error instanceof UsageError ? 2 : 1;
  });
}
