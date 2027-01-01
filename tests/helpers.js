import { KINDS, LAYERS, layerFromUnits } from '../src/synth.js';

export function patches(seed = 42) {
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  return (n, fixed) => Array.from({ length: n }, (_, i) => {
    const kind = KINDS[i % 2];
    return layerFromUnits(kind, LAYERS[kind].map(() => fixed ?? rand()));
  });
}
