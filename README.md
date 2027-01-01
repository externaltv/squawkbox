# Squawkbox

Turn a sound effect into a line of text.

Drop in a sound, or make one with your mouth. Squawkbox searches for synth settings that recreate it and gives you a patch of about 200 characters. You can play the patch from a 3 KB script, edit it by hand, or vary it so your game's coin pickup never sounds exactly the same twice.

**[Try it in your browser](https://externaltv.github.io/squawkbox/)**. Your sounds stay on your computer: there is no server and no AI model.

![A recorded bell above its recreation, shown as two spectrograms](docs/screenshot.png)

## Use a patch

Copy [`player/squawkbox.min.js`](player/squawkbox.min.js) into your project (or the readable [`player/squawkbox.js`](player/squawkbox.js)):

```js
import { squawk } from './squawkbox.min.js';

const laser = '1t27AAJIdDgMAAsnsRcJAAAxpXld4KhEAaBNC7ttxDFkfKLprK1fdUHOgeGAAcoTDNFa4BCCMAAtkiC6qGC0THXRiOgFbqCAAAeeMzi6ZYLXAAIEtmGAAF0UdINaXo-tHpSAFZshNeDaHSDEcISCWnaqIlvyARLSp4j5VMSPUePlMBOkhmH6';
squawk(laser);
squawk(laser, { volume: 0.5, rate: 1.2 });
squawk(laser, { vary: 0.3 }); // a little different each time
```

That string is the whole laser sound. `squawk.render(laser)` returns the raw samples (mono, 32 kHz) if you want to play them yourself. Browsers only allow sound after a click or key press.

### Many sounds

Save patches to the **sound bank** in the app and export them as one JavaScript module, or as JSON to open again later. The bank lives in your browser's storage, so export it if you want to keep it.

To convert a folder of WAV files, use the command line. It needs [Node](https://nodejs.org/) 22 or later and a copy of this repository:

```sh
node cli/squawkbox.js coin.wav jump.wav hit.wav -o sounds.js
```

Then, with `squawkbox.min.js` next to `sounds.js`:

```js
import { play } from './sounds.js';

play('coin');
```

Use `-o sounds.json` for a bank the app can open, `--seconds` to search for longer, and `--help` for the rest.

## How close does it get?

These are the built-in samples with the default settings (20 seconds, up to 5 layers). Run it yourself with `npm run bench`.

| Sound | Source | WAV | Patch | Match | Check | Noise |
|---|---|---|---|---|---|---|
| Coin | synthetic | 35 KB | 198 B | 88% | 0.97 | 0.45 |
| Laser | synthetic | 27 KB | 180 B | 95% | 0.99 | 0.42 |
| Blast | synthetic | 64 KB | 201 B | 84% | 0.95 | 0.93 |
| Bell | recorded | 64 KB | 198 B | 82% | 0.87 | 0.61 |
| Door close | recorded | 40 KB | 189 B | 69% | 0.90 | 0.76 |
| Glass | recorded | 20 KB | 207 B | 77% | 0.91 | 0.79 |
| Paper | recorded | 27 KB | 155 B | 69% | 0.83 | 0.79 |
| Splash | recorded | 36 KB | 210 B | 75% | 0.92 | 0.82 |
| Spring | recorded | 52 KB | 216 B | 70% | 0.91 | 0.63 |

- **Match** is the number shown in the app: how much of the difference between silence and the target has been closed, in perceived loudness. It is strict. Two bursts of plain white noise only reach about 86% against each other.
- **Check** is a separate score from 0 to 1 that shares no code with the search, to catch it fooling itself.
- **Noise** is what that same check gives plain noise with the target's volume curve. It is the score to beat. The blast only just beats it, because a blast is mostly noise with a volume curve.

On 18 other recordings that were set aside while the search was being tuned, match averages 70% and the check 0.89.

It works best on short, simple sounds: blips, lasers, coins, hits, chimes, whooshes. Real recordings come back as a recognisable synth version, not a copy. Speech and music will not work.

## How it works

1. **The synth.** A patch is up to 8 layers. Each is a tone (bending pitch, vibrato, a pitch jump, FM, drive) or filtered noise, with its own volume curve, and can repeat up to 16 times with the gaps and volume changing as it goes.
2. **The ear.** Two sounds are compared as spectrograms, on a scale that follows perceived loudness. There are three views: one precise in pitch, one precise in time, and a blurred one that judges noise by its colour rather than its random detail.
3. **The search.** Squawkbox looks at what is still missing from the sound, follows its strongest pitch tracks and rhythms, and uses them as first guesses for a new layer. [CMA-ES](https://arxiv.org/abs/1604.00772), an optimiser that learns which settings matter together, explores around the best guesses on up to 12 CPU cores at once. Then gradient descent adjusts every layer together: the synth can also be run backwards, to find out which way to turn each setting.

Every setting is stored in 12 bits, as two characters. The synth avoids `Math.sin` in its audio loop, so patches sound the same across browsers.

## Limits

- Sounds are mono and at most 4 seconds.
- There is no echo or reverb.
- Repeats are exact copies, so an irregular rattle still uses up layers.
- Player scripts copied before repeats were added cannot play patches that use them. The current script plays every older patch exactly as before.
- Results vary between runs, because the search is limited by time and partly random. A few points is normal, and the spring has landed anywhere from 62% to 70%. "Keep improving" helps after a poor run.

## Develop

Plain ES modules with no dependencies and no build step. Serve the folder with any static server, for example `python -m http.server`, and open it. You need Node 22 or later for `npm test` and `npm run bench`. [docs/INTERNALS.md](docs/INTERNALS.md) describes the modules.

The browser tests run in Chromium, Firefox and WebKit, and have their own dependencies:

```sh
cd browser-tests
npm ci
npx playwright install
npx playwright test
```

## Credits

The recorded samples are CC0; see [samples/CREDITS.md](samples/CREDITS.md). Thanks to [sfxr](https://www.drpetter.se/project_sfxr.html) and [ZzFX](https://github.com/KilledByAPixel/ZzFX) for showing how far a tiny synth can go.

MIT licence.
