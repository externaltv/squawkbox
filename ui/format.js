import { SR } from '../src/synth.js';
import { quote } from '../src/bank.js';

export function clonePatch(patch) {
  return patch ? patch.map((l) => ({ ...l })) : null;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(samples, sampleRate = SR) {
  if (!samples || !samples.length) return '0.00 s';
  return `${(samples.length / sampleRate).toFixed(2)} s`;
}

export function formatSeconds(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return '0.00 s';
  return `${Math.max(0, sec).toFixed(2)} s`;
}

export function formatPercent(match) {
  if (typeof match !== 'number' || Number.isNaN(match)) return '--';
  const pct = Math.max(0, Math.min(100, match * 100));
  return `${pct.toFixed(pct >= 99.5 || pct === 0 ? 0 : 1)}%`;
}

export function isSafeRelativeFile(file) {
  if (typeof file !== 'string' || !file.length) return false;
  if (file.includes('..') || file.startsWith('/') || file.includes('\\') || /^[a-zA-Z]+:/.test(file)) {
    return false;
  }
  return true;
}

export function safeDownloadBaseName(name) {
  const cleaned = (name || 'squawkbox')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return cleaned || 'squawkbox';
}

export function makeJsSnippet(code, vary = 0) {
  const v = typeof vary === 'number' && Number.isFinite(vary) ? Math.max(0, Math.min(1, Math.round(vary * 100) / 100)) : 0;
  const playCall = v > 0 ? `squawk(sound, { vary: ${v} });` : 'squawk(sound);';
  return `import { squawk } from './squawkbox.min.js';\n\nconst sound = ${quote(code)};\n${playCall}`;
}

export function makeShareUrl(code) {
  const url = new URL(window.location.href);
  url.hash = `#p=${encodeURIComponent(code)}`;
  return url.toString();
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below.
  }

  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.focus({ preventScroll: true });
  ta.select();
  try {
    ta.setSelectionRange(0, text.length);
  } catch {
    // Ignore selection range errors on unsupported platforms.
  }
  let ok = false;
  try {
    ok = Boolean(document.execCommand('copy'));
  } catch {
    ok = false;
  } finally {
    ta.remove();
  }
  return ok;
}

export function measureNonSilentSpan(samples, sampleRate) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  if (peak < 1e-4) {
    return { peak, activeDuration: 0, firstSample: 0, lastSample: 0 };
  }

  const thresh = Math.max(peak * 0.01, 1e-4);
  let first = 0;
  while (first < samples.length && Math.abs(samples[first]) < thresh) first++;
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]) < thresh) last--;
  return {
    peak,
    activeDuration: (last - first + 1) / sampleRate,
    firstSample: first,
    lastSample: last,
  };
}
