// Patch <-> short URL-safe string. Two characters (12 bits) per parameter.
import { KINDS, LAYERS, fromUnit, toUnit } from './synth.js';

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const VERSION = '1';
const TAG = { tone: 't', noise: 'n' };
export const MAX_LAYERS = 8;

export function encode(patch) {
  let s = VERSION;
  for (const layer of patch) {
    s += TAG[layer.kind];
    for (const [name, spec] of LAYERS[layer.kind]) {
      const q = Math.round(toUnit(spec, layer[name]) * 4095);
      s += ABC[q >> 6] + ABC[q & 63];
    }
  }
  return s;
}

/** Throws a readable Error if the string is not a patch. */
export function decode(code) {
  if (typeof code !== 'string' || code[0] !== VERSION) throw new Error('Not a Squawkbox patch.');
  const patch = [];
  let i = 1;
  while (i < code.length) {
    const kind = KINDS.find(k => TAG[k] === code[i]);
    if (!kind || patch.length === MAX_LAYERS) throw new Error('This patch is damaged.');
    i++;
    const layer = { kind };
    for (const [name, spec] of LAYERS[kind]) {
      const hi = ABC.indexOf(code[i]), lo = ABC.indexOf(code[i + 1]);
      if (i + 1 >= code.length || hi < 0 || lo < 0) throw new Error('This patch is cut short.');
      layer[name] = fromUnit(spec, (hi * 64 + lo) / 4095);
      i += 2;
    }
    patch.push(layer);
  }
  if (!patch.length) throw new Error('This patch is empty.');
  return patch;
}

/** What a patch becomes after a trip through its string. */
export const quantize = patch => decode(encode(patch));
