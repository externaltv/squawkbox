# Internals

Plain ES modules, no dependencies, no build step. The site is served from the repo root.

## Patch

A patch is an array of 1 to 8 layers. A layer is a flat object: `kind` (`'tone'` or `'noise'`)
plus the parameters listed in `LAYERS` in `src/synth.js`, in physical units.
Audio is always mono `Float32Array` at `SR` (32000 Hz). Play it with
`ctx.createBuffer(1, n, SR)`; the browser resamples.

## Modules

| Module | Exports |
|---|---|
| `src/synth.js` | `SR`, `MAX_SECONDS`, `LAYERS`, `KINDS`, `render(patch, seconds?)`, `renderLayer`, `patchSeconds`, `layerFromUnits`, `unitsFromLayer`, `fromUnit`, `toUnit` |
| `src/codec.js` | `encode(patch) -> string`, `decode(string) -> patch` (throws `Error` with a readable message), `quantize` |
| `src/fit.js` | `fit(samples, options) -> Promise<Result>` |
| `src/mutate.js` | `mutate(patch, amount, seed) -> patch`, `amount` 0..1, same seed gives the same result |
| `src/dsp.js` | `prepare(samples, sampleRate) -> Float32Array` (to mono SR, trim silence, normalise, cap length), `melSpectrogram(samples) -> { bands, frames, data: Float32Array }` (0..1, row = frame) |
| `src/wav.js` | `encodeWav(samples, sampleRate) -> Uint8Array` (16-bit PCM mono), `decodeWav(bytes) -> { samples, sampleRate }` |
| `player/squawkbox.js` | Standalone tiny player: `squawk(code, { volume, rate } = {})` and `squawk.render(code) -> Float32Array` |

### fit

```js
const result = await fit(samples, {
  seconds: 20,             // time budget
  maxLayers: 5,            // 1 to 8
  from: patch,             // optional: carry on from an earlier result
  signal,                  // AbortSignal; aborting resolves with the best so far
  onProgress(p) {},        // about 10 times a second
});
```

`samples` must come from `prepare`. Progress and result share these fields:

| Field | Meaning |
|---|---|
| `patch`, `code` | Best so far, already quantised. `null` / `''` before the first candidate |
| `match` | 0..1. 1 minus the error relative to silence. Never goes down during a run |
| `evals` | Candidate sounds rendered and compared so far |
| `elapsed`, `seconds` | Seconds used, and the budget |
| `stage` | `'sketch'` (finding layers) or `'polish'` (refining them together) |
| `layers` | Number of layers in `patch` |
