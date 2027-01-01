import { AxeBuilder } from '@axe-core/playwright';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { encodeWav } from '../src/wav.js';

const sample = name => fileURLToPath(new URL(`../samples/${name}.wav`, import.meta.url));
/** A WAV file with `seconds` of silence and one short beep starting at `at`. */
function beep(seconds, at) {
  const rate = 8000, samples = new Float32Array(seconds * rate);
  for (let i = 0; i < rate / 2; i++) samples[at * rate + i] = Math.sin(i * 0.5) * (1 - i / (rate / 2));
  return { name: 'long take.wav', mimeType: 'audio/wav', buffer: Buffer.from(encodeWav(samples, rate)) };
}

const laser = '1t1kAASPY9uZdHsBWWRYbwAAgTQYGMcCAAAAGwt8ZAANFOTN_xatTsMqKDbRxfjfwtjbVEhEkAAtxxA9c8Kaf1kRose3b33FBujpKvpIbCBxErBQtb9AgOnRMAAgaqtp-qcd2HPbojFfzawGjEiQa';

// Every test also fails on a console error or an uncaught exception.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => m.type() === 'error' && errors.push(m.text()));
    await use(page);
    expect(errors).toEqual([]);
  },
});

// Playwright's WebKit only has Web Audio on macOS.
test.beforeEach(({ browserName }) => test.skip(browserName === 'webkit' && process.platform !== 'darwin', 'needs macOS'));

const match = async page => parseFloat(await page.locator('#metric-match').innerText());

/** Load a file, let the search run briefly, then stop it. */
async function findPatch(page, name) {
  await page.locator('#file-input').setInputFiles(sample(name));
  await expect(page.locator('#stop-fit-btn')).toBeVisible();
  await expect.poll(() => match(page), { timeout: 30_000 }).toBeGreaterThan(30);
  await page.locator('#stop-fit-btn').click();
  await expect(page.locator('#stop-fit-btn')).toBeHidden();
  await expect(page.locator('#patch-code')).toContainText(/^\s*1/);
}

test('matches a dropped-in sound, then improves it', async ({ page }) => {
  await page.goto('./');
  await findPatch(page, 'coin');
  const before = await match(page);
  await page.locator('#improve-btn').click();
  await expect(page.locator('#stop-fit-btn')).toBeVisible();
  await page.waitForTimeout(2000);
  await page.locator('#stop-fit-btn').click();
  expect(await match(page)).toBeGreaterThanOrEqual(before);
});

test('the original and the recreation both play', async ({ page }) => {
  await page.goto('./');
  await findPatch(page, 'laser');
  await page.locator('#play-original-btn').click();
  await page.locator('#play-recreation-btn').click();
  await expect(page.locator('#play-original-btn')).toBeEnabled();
  await expect(page.locator('#play-recreation-btn')).toBeEnabled();
});

test('a share link opens its patch', async ({ page }) => {
  await page.goto('./#p=' + laser);
  await expect(page.locator('#patch-code')).toContainText(laser);
  await page.locator('#play-recreation-btn').click();
});

test('a broken share link explains itself', async ({ page }) => {
  await page.goto('./#p=1nope');
  await expect(page.getByText(/link|patch/i).filter({ visible: true }).first()).toBeVisible();
});

test('the patch downloads as a WAV file', async ({ page }) => {
  await page.goto('./#p=' + laser);
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#download-wav-btn').click()]);
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
  expect(bytes.length).toBeGreaterThan(1000);
});

test('a file that is not audio gives a message', async ({ page }) => {
  await page.goto('./');
  await page.locator('#file-input').setInputFiles({ name: 'notes.wav', mimeType: 'audio/wav', buffer: Buffer.from('hello') });
  await expect(page.locator('#notice-text')).toBeVisible();
});

test('recording works twice in a row and lets go of the microphone', async ({ page }) => {
  // Browsers' own fake microphones differ or are missing, so this one hums a falling note.
  await page.addInitScript(() => {
    window.tracks = [];
    MediaDevices.prototype.getUserMedia = async () => {
      const context = new AudioContext(), hum = context.createOscillator(), out = context.createMediaStreamDestination();
      await context.resume();
      hum.frequency.setValueAtTime(900, 0);
      hum.frequency.linearRampToValueAtTime(300, 3);
      hum.connect(out);
      hum.start();
      window.tracks.push(...out.stream.getTracks());
      return out.stream;
    };
  });
  await page.goto('./');
  // Without a sound card some browsers never start their audio clock, so nothing can be recorded.
  await page.locator('h1').click();
  const running = await page.evaluate(() => Promise.race([
    new AudioContext().resume().then(() => true), new Promise(ok => setTimeout(ok, 5000, false)),
  ]));
  test.skip(!running && !process.env.CI, 'no working audio output');
  for (let i = 0; i < 2; i++) {
    await page.locator('#record-btn').click();
    await page.waitForTimeout(1200);
    await page.locator('#record-btn').click();
    await expect(page.locator('#stop-fit-btn')).toBeVisible({ timeout: 10_000 });
    await page.locator('#stop-fit-btn').click();
  }
  expect(await page.evaluate(() => window.tracks.map(t => t.readyState))).toEqual(['ended', 'ended']);
});

test('opens on a finished example that is ready to play', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('#patch-code')).toContainText(/^\s*1/);
  await expect(page.locator('#play-original-btn')).toBeEnabled();
  await expect(page.locator('#play-recreation-btn')).toBeEnabled();
  expect(new URL(page.url()).hash).toBe('');
  await page.locator('#play-recreation-btn').click();
  await expect(page.locator('#play-recreation-btn')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#play-recreation-btn')).toHaveAttribute('aria-pressed', 'false');
});

test('a long file asks which part to use, and cancelling brings back the last sound', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('#source-meta')).toContainText('Bell (');
  const before = await page.locator('#source-meta').innerText();
  await page.locator('#file-input').setInputFiles(beep(9, 6));
  await expect(page.locator('#region-picker')).toBeVisible();
  await expect(page.locator('#region-readout')).toContainText('5.9'); // starts just before the beep
  await page.locator('#region-handle-start').press('ArrowLeft');
  await page.locator('#region-cancel-btn').click();
  await expect(page.locator('#source-meta')).toHaveText(before);

  await page.locator('#file-input').setInputFiles(beep(9, 6));
  await page.locator('#region-match-btn').click();
  await expect(page.locator('#stop-fit-btn')).toBeVisible();
  await expect(page.locator('#source-meta')).toContainText('long take');
});

test('a layer can be made to repeat', async ({ page }) => {
  await page.goto('./#p=' + laser);
  await page.locator('#tweak-toggle').click();
  const gap = page.locator('#tweak-l0-gap'), code = page.locator('#patch-code');
  await expect(gap).toBeHidden();
  await page.locator('#tweak-l0-hits').focus();
  await page.keyboard.press('ArrowRight');
  await expect(gap).toBeVisible();
  await expect(code).toContainText(/^\s*1t.{36}r/);
  await page.keyboard.press('ArrowLeft');
  await expect(gap).toBeHidden();
  await expect(code).toHaveText(laser);
});

test('two tabs share one sound bank', async ({ page, context }) => {
  await page.goto('./#p=' + laser);
  const other = await context.newPage();
  await other.goto(page.url());
  for (const [tab, name] of [[page, 'First'], [other, 'Second <b>']]) {
    await tab.locator('#save-bank-name').fill(name);
    await tab.locator('#save-bank-btn').click();
    for (const each of [page, other]) await expect(each.locator('#bank-list')).toContainText(name);
  }
  await page.reload();
  await expect(page.locator('#bank-list li')).toHaveCount(2);
});

test('an exported bank plays in a page of its own', async ({ page, baseURL }) => {
  await page.goto('./#p=' + laser);
  await page.locator('#save-bank-name').fill('Zap "1"');
  await page.locator('#save-bank-btn').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#bank-export-js-btn').click()]);
  const source = await readFile(await download.path(), 'utf8');
  await page.route('**/player/bank.js', route => route.fulfill({ contentType: 'text/javascript', body: source }));
  const length = await page.evaluate(async url => (await import(url)).play('Zap "1"').buffer.length, baseURL + 'player/bank.js');
  expect(length).toBeGreaterThan(1000);
});

test('shortcuts work after using a slider but not while typing', async ({ page }) => {
  await page.goto('./#p=' + laser);
  const button = page.locator('#play-recreation-btn');
  await page.locator('#save-bank-name').fill('');
  await page.locator('#save-bank-name').press('2');
  await expect(page.locator('#save-bank-name')).toHaveValue('2');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#variation-amount').press('2');
  await expect(button).toHaveAttribute('aria-pressed', 'true');
});

for (const colorScheme of ['light', 'dark']) {
  test(`no accessibility violations in the ${colorScheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('./');
    await expect(page.locator('#play-original-btn')).toBeEnabled();
    await page.locator('#save-bank-btn').click();
    await page.locator('#tweak-toggle').click();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(', ')}`)).toEqual([]);
  });
}

for (const width of [320, 768, 1920]) {
  test(`nothing scrolls sideways at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('./#p=' + laser);
    await expect(page.locator('#patch-code')).toContainText(laser);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
}
