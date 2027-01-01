// Independent score, not a perceptual percentage. Compare Hann-windowed
// magnitudes at 96 evenly spaced frequencies using Goertzel recurrences.
// Cosine-like overlap 2<a,b>/(||a||^2+||b||^2) penalizes level errors too.
// Average two log spectra (4 and 32 ms) and a 5 ms RMS envelope. Zero
// padding to the longer sound counts missing attacks and spurious tails.
function overlap(a, b) {
  let dot = 0, norm = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]*b[i];
    norm += a[i]**2 + b[i]**2;
  }
  return norm ? 2 * dot / norm : 1;
}

function envelope(x, length) {
  const e = new Float64Array(Math.ceil(length / 160));
  for (let i = 0; i < x.length; i++) e[Math.floor(i/160)] += x[i] ** 2 / 160;
  return e.map(Math.sqrt);
}

function spectrum(x, length, n) {
  const out = [], frame = new Float64Array(n);
  const window = frame.map((_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / n));
  const coefficients = Float64Array.from({length: 96}, (_, k) => 2 * Math.cos(Math.PI * (k+.5)/96));
  for (let mid = 0; mid < length + n/2; mid += n/2) {
    for (let i = 0; i < n; i++) frame[i] = (x[mid+i-n/2] ?? 0) * window[i];
    for (const c of coefficients) {
      let u = 0, v = 0;
      for (let i = 0; i < n; i++) {
        const y = frame[i] + c*u - v;
        v = u;
        u = y;
      }
      out.push(Math.log1p(1000 * Math.sqrt(Math.max(0, u*u + v*v - c*u*v)) / n));
    }
  }
  return out;
}

export function similarity(a,b) {
  const length = Math.max(a.length,b.length);
  let score = overlap(envelope(a,length), envelope(b,length));
  for (const n of [128,1024]) score += overlap(spectrum(a,length,n), spectrum(b,length,n));
  return score / 3;
}

export function shapedNoise(x) {
  const e = envelope(x,x.length);
  let seed = 73;
  return x.map((_,i) => {
    seed = (Math.imul(1664525,seed) + 1013904223) >>> 0;
    return (seed / 2**31 - 1) * Math.sqrt(3) * e[Math.floor(i/160)];
  });
}
