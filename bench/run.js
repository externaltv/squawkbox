import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { decodeWav } from '../src/wav.js';
import { Comparer, prepare } from '../src/dsp.js';
import { fit } from '../src/fit.js';
import { decode } from '../src/codec.js';
import { render } from '../src/synth.js';
import { similarity, shapedNoise } from './metric.js';

const { values } = parseArgs({options: {seconds: {type: 'string', short: 's', default: '20'}}});
const seconds = Number(values.seconds);
if (!(seconds > 0 && Number.isFinite(seconds))) throw Error('Expected --seconds followed by a positive number.');
const dir = new URL('../samples/', import.meta.url);
const results = [];
const round = x => Number(x.toFixed(4));
for (const {file} of JSON.parse(await readFile(new URL('index.json',dir),'utf8'))) {
  const bytes = await readFile(new URL(file,dir));
  const {samples,sampleRate} = decodeWav(bytes);
  const x = prepare(samples,sampleRate);
  const {code,match,layers,evals} = await fit(x,{seconds});
  const silence = new Float32Array(x.length);
  const y = code ? render(decode(code)) : silence;
  results.push({
    file, match: round(match), independent: round(similarity(x,y)),
    silence: round(similarity(x,silence)), noise: round(similarity(x,shapedNoise(x))),
    layers, chars: code.length, wavBytes: bytes.length, evals, code,
  });
}
console.table(results.map(({code,...row}) => row));
// How well one burst of white noise matches another: the practical ceiling for noisy sounds.
const burst = () => Float32Array.from({length: 32000}, () => Math.random() - 0.5);
const noiseCeiling = round(Array.from({length: 10}, () => 1 - new Comparer(burst()).loss(burst())).reduce((a,b) => a+b) / 10);
console.log('Noise against other noise:', noiseCeiling);
await writeFile(new URL('results.json',import.meta.url), JSON.stringify({seconds,noiseCeiling,results},null,2) + '\n');
