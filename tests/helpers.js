import { KINDS, LAYERS, layerFromUnits } from '../src/synth.js';

/** Random patches. Every other pair of layers repeats. */
export function patches(seed = 42) {
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  return (n, fixed) => Array.from({ length: n }, (_, i) => {
    const kind = KINDS[i % 2], layer = layerFromUnits(kind, LAYERS[kind].map(() => fixed ?? rand()));
    if (i % 4 < 2) for (const [name, { off }] of LAYERS[kind]) if (off !== undefined) layer[name] = off;
    return layer;
  });
}
