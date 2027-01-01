# Internals

Plain ES modules, no dependencies, no build step. The site is served from the repo root.

## Patch

A patch is an array of 1 to 8 layers. A layer is a flat object: `kind` (`'tone'` or `'noise'`)
plus the parameters listed in `LAYERS` in `src/synth.js`, in physical units.
Audio is always mono `Float32Array` at `SR` (32000 Hz). Play it with
`ctx.createBuffer(1, n, SR)`; the browser resamples.

Each entry of `LAYERS` is `[name, spec]`, where `spec` has `min`, `max` and a `scale` for `fromUnit`
and `toUnit`. Some specs also have:

- `whole: true`: the setting only takes whole numbers, and `fromUnit` rounds to them.
- `off`: the value that means "not in use". A layer object may leave such a setting out.

### Repeats

The last four settings of both kinds make a layer play more than once. Each hit is an exact copy of
the first, added on top, so hits may overlap and a repeat costs little more than a single hit.

| Setting | Range | Meaning |
|---|---|---|
| `hits` | 1 to 16, whole | How many times the layer plays. 1 = no repeat, and the other three do nothing |
| `gap` | 0.002 to 1 s | From the start of the first hit to the start of the second |
| `gapBend` | -1 to 1 | Each gap is `2 ** gapBend` times the one before. 0 = even, below 0 = speeding up |
| `hitFade` | -24 to 24 dB | Level of each hit against the one before. Below 0 = dying away |

### Codes

A code is `1` followed by the layers. A layer is `t` (tone, 18 settings) or `n` (noise, 15 settings)
and then two characters per setting, in the order of `LAYERS`: a 12-bit number in URL-safe base64,
0 to 4095 for the unit range 0 to 1. A layer with more than one hit is followed by `r` and its four
repeat settings in the same form, 9 characters in all. Codes without an `r` mean what they always
did, sample for sample; `tests/golden.json` holds them to that. Players from before repeats
existed reject codes that use them.

## Modules

| Module | Exports |
|---|---|
| `src/synth.js` | `SR`, `MAX_SECONDS`, `LAYERS`, `KINDS`, `isUsed(layer, name)`, `render(patch, seconds?)`, `renderLayer`, `controls`, `patchSeconds`, `layerFromUnits`, `unitsFromLayer`, `fromUnit`, `toUnit` |
| `src/codec.js` | `encode(patch) -> string`, `decode(string) -> patch` (throws `Error` with a readable message), `quantize`, `MAX_LAYERS` |
| `src/fit.js` | `fit(samples, options) -> Promise<Result>`. The overall plan; starts the workers |
| `src/mutate.js` | `mutate(patch, amount, seed) -> patch`, `amount` 0..1, same seed gives the same result |
| `src/dsp.js` | `prepare(samples, sampleRate) -> Float32Array` (to mono SR, trim silence, normalise, cap length), `melSpectrogram(samples) -> { bands, frames, data: Float32Array }` (0..1, row = frame) |
| `src/wav.js` | `encodeWav(samples, sampleRate) -> Uint8Array` (16-bit PCM mono), `decodeWav(bytes) -> { samples, sampleRate }` |
| `src/bank.js` | `bankToModule(sounds, { vary })`, `bankToJson(sounds)`, `bankFromJson(text, limit)`, `cleanName`, `MAX_NAME`. Sound bank files, shared by the app and the command line |
| `player/squawkbox.js` | Standalone tiny player: `squawk(code, { volume, rate, vary } = {})` and `squawk.render(code) -> Float32Array` |

Used only by the search, and free to change:

| Module | What it does |
|---|---|
| `src/worker.js` | Runs `search.js` in a browser Worker or a Node worker thread |
| `src/search.js` | One job: score a patch, guess a layer, explore one layer, or slide all layers downhill |
| `src/guess.js` | First guesses for a new layer, from pitch tracks, noise and rhythm in what is still missing |
| `src/cma.js` | CMA-ES, and the seeded random numbers |
| `src/slope.js` | The synth in reverse: how the error changes with each setting, from how it changes with each sample |

`dsp.js` also has `Comparer`, which measures the error between two sounds and its gradient.

### Player

`vary` goes from 0 (the exact patch, the default) to 1. Above 0, each call picks one of six takes of
the sound at random and shifts its pitch (up to 2 semitones either way at 1) and its volume (up to
25 % quieter at 1). A take is the patch with most settings nudged a little and different noise. It is
rendered the first time it is picked, then cached, so later calls only start a buffer. The cache holds
the 128 most recently used buffers. Takes are made for `vary` rounded up to an eighth, so changing it
constantly stays cheap too.

A sound asked for while the browser still blocks audio is dropped if that lasts more than 0.3 s.

After changing `player/squawkbox.js`, regenerate `player/squawkbox.min.js` with any minifier. It may
shorten the names of layer settings, but must keep floating-point arithmetic in order.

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

It adds layers one at a time. Each new layer starts from many guesses: CMA-ES explores the best ones,
then gradient descent adjusts all layers together, and the best three patches go on to the next
round. The second half of the time refines those patches. Workers score patches after rounding, so
the numbers below are always those of `code`.

`samples` must come from `prepare`. Progress and result share these fields:

| Field | Meaning |
|---|---|
| `patch`, `code` | Best so far, already quantised. `null` / `''` before the first candidate |
| `match` | 0..1. 1 minus the error relative to silence. Never goes down during a run |
| `evals` | Candidate sounds rendered and compared so far |
| `elapsed`, `seconds` | Seconds used, and the budget |
| `stage` | `'sketch'` (finding layers) or `'polish'` (refining them together) |
| `layers` | Number of layers in `patch` |
