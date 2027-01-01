// CMA-ES: an optimiser that learns which directions are worth exploring.
// Follows Hansen's tutorial (arXiv:1604.00772). Works inside the unit cube.

/** Small seeded generator (mulberry32), so runs can be repeated. */
export function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const normal = rnd => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());

/** Eigen-decomposition of a symmetric matrix by Jacobi rotation. Columns of V are the vectors. */
function eigen(C, n) {
  const A = Float64Array.from(C), V = new Float64Array(n * n);
  for (let i = 0; i < n; i++) V[i * n + i] = 1;
  for (let sweep = 0; sweep < 12; sweep++) {
    let off = 0, diag = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (i === j) diag += A[i * n + i] ** 2; else off += A[i * n + j] ** 2;
    }
    if (off < 1e-16 * diag) break;
    for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) {
      const apq = A[p * n + q];
      if (Math.abs(apq) < 1e-300) continue;
      const theta = (A[q * n + q] - A[p * n + p]) / (2 * apq);
      const t = (theta < 0 ? -1 : 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) {
        const x = A[k * n + p], y = A[k * n + q];
        A[k * n + p] = c * x - s * y; A[k * n + q] = s * x + c * y;
      }
      for (let k = 0; k < n; k++) {
        const x = A[p * n + k], y = A[q * n + k];
        A[p * n + k] = c * x - s * y; A[q * n + k] = s * x + c * y;
        const v = V[k * n + p], w = V[k * n + q];
        V[k * n + p] = c * v - s * w; V[k * n + q] = s * v + c * w;
      }
    }
  }
  return { values: Float64Array.from({ length: n }, (_, i) => A[i * n + i]), V };
}

/**
 * Minimise `score(x, limit)` from `start`. A score above `limit` may be any number above it.
 * `keepGoing(best)` is asked before every evaluation.
 * `scale` sets the relative first step per coordinate.
 * Points outside the cube are scored at the nearest wall plus a penalty for the distance.
 */
export function cma({ start, sigma, scale, score, seed, keepGoing, population }) {
  const n = start.length, rnd = random(seed);
  const lambda = population ?? 4 + Math.floor(3 * Math.log(n)), mu = lambda >> 1;
  let w = Array.from({ length: mu }, (_, i) => Math.log((lambda + 1) / 2) - Math.log(i + 1));
  const total = w.reduce((a, b) => a + b);
  w = w.map(v => v / total);
  const mueff = 1 / w.reduce((a, b) => a + b * b, 0);
  const cs = (mueff + 2) / (n + mueff + 5), cc = (4 + mueff / n) / (n + 4 + 2 * mueff / n);
  const c1 = 2 / ((n + 1.3) ** 2 + mueff);
  const cmu = Math.min(1 - c1, 2 * (mueff - 2 + 1 / mueff) / ((n + 2) ** 2 + mueff));
  const damp = 1 + 2 * Math.max(0, Math.sqrt((mueff - 1) / (n + 1)) - 1) + cs;
  const chi = Math.sqrt(n) * (1 - 1 / (4 * n) + 1 / (21 * n * n));
  const refresh = Math.max(1, Math.floor(1 / ((c1 + cmu) * n * 10)));

  let mean = Float64Array.from(start), C = new Float64Array(n * n), B = new Float64Array(n * n);
  const D = new Float64Array(n).fill(1), ps = new Float64Array(n), pc = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    B[i * n + i] = 1;
    D[i] = scale?.[i] ?? 1;
    C[i * n + i] = D[i] ** 2;
  }
  const clamp = x => x.map(v => v < 0 ? 0 : v > 1 ? 1 : v);
  const best = { x: clamp(Float64Array.from(start)), loss: Infinity };
  if (!keepGoing(best)) return best;
  best.loss = score(best.x);

  for (let gen = 1; ; gen++) {
    const pop = [], kept = new Float64Array(mu).fill(Infinity); // the best mu so far, in order
    for (let k = 0; k < lambda; k++) {
      if (!keepGoing(best)) return best;
      const z = new Float64Array(n), y = new Float64Array(n);
      for (let i = 0; i < n; i++) z[i] = normal(rnd) * D[i];
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) y[i] += B[i * n + j] * z[j];
      const x = y.map((v, i) => mean[i] + sigma * v), inside = clamp(x);
      let away = 0;
      for (let i = 0; i < n; i++) away += (x[i] - inside[i]) ** 2;
      // Only the best mu are learnt from, so the rest need not be scored exactly.
      const loss = score(inside, Math.max(best.loss, kept[mu - 1] - away)), f = loss + away;
      if (loss < best.loss) { best.loss = loss; best.x = inside; }
      pop.push({ y, f });
      for (let i = mu - 1; i >= 0 && f < kept[i]; i--) { if (i < mu - 1) kept[i + 1] = kept[i]; kept[i] = f; }
    }
    pop.sort((a, b) => a.f - b.f);
    const step = new Float64Array(n);
    for (let i = 0; i < mu; i++) for (let j = 0; j < n; j++) step[j] += w[i] * pop[i].y[j];
    mean = mean.map((m, i) => m + sigma * step[i]);

    // C^(-1/2) * step, through the eigenbasis.
    const white = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      let p = 0;
      for (let i = 0; i < n; i++) p += B[i * n + j] * step[i];
      p /= D[j];
      for (let i = 0; i < n; i++) white[i] += B[i * n + j] * p;
    }
    let norm = 0;
    for (let i = 0; i < n; i++) {
      ps[i] = (1 - cs) * ps[i] + Math.sqrt(cs * (2 - cs) * mueff) * white[i];
      norm += ps[i] ** 2;
    }
    norm = Math.sqrt(norm);
    const h = norm / Math.sqrt(1 - (1 - cs) ** (2 * gen)) / chi < 1.4 + 2 / (n + 1) ? 1 : 0;
    for (let i = 0; i < n; i++) pc[i] = (1 - cc) * pc[i] + h * Math.sqrt(cc * (2 - cc) * mueff) * step[i];
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
      let v = (1 - c1 - cmu + (1 - h) * c1 * cc * (2 - cc)) * C[i * n + j] + c1 * pc[i] * pc[j];
      for (let k = 0; k < mu; k++) v += cmu * w[k] * pop[k].y[i] * pop[k].y[j];
      C[i * n + j] = C[j * n + i] = v;
    }
    sigma = Math.min(0.5, sigma * Math.exp(cs / damp * (norm / chi - 1)));
    if (gen % refresh === 0) {
      const e = eigen(C, n);
      B = e.V;
      for (let i = 0; i < n; i++) D[i] = Math.sqrt(Math.max(1e-14, e.values[i]));
    }
    if (sigma * Math.max(...D) < 2e-4) return best; // finer than the patch format can store
  }
}
