// Small, dependency-free statistics for A/B benchmark samples.

export function sorted(xs) {
  return [...xs].sort((a, b) => a - b);
}

export function mean(xs) {
  return xs.reduce((s, x) => s + x, 0) / xs.length;
}

export function median(xs) {
  const s = sorted(xs);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Nearest-rank percentile, p in [0, 100]. */
export function percentile(xs, p) {
  const s = sorted(xs);
  if (s.length === 0) return NaN;
  const rank = Math.ceil((p / 100) * s.length);
  return s[Math.min(s.length - 1, Math.max(0, rank - 1))];
}

export function stddev(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}

export function summarize(xs) {
  return {
    n: xs.length,
    median: median(xs),
    mean: mean(xs),
    p95: percentile(xs, 95),
    min: Math.min(...xs),
    max: Math.max(...xs),
    stddev: stddev(xs),
  };
}

// Standard normal CDF (Abramowitz–Stegun 7.1.26 approximation).
function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z));
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * Two-sided Mann–Whitney U test with normal approximation and tie correction.
 * Distribution-free, so it suits skewed timing data. Returns { u, z, p }.
 * With very small samples (n < 4 each) the p-value is only indicative.
 */
export function mannWhitney(a, b) {
  const n1 = a.length;
  const n2 = b.length;
  const all = [...a.map((v) => ({ v, g: 0 })), ...b.map((v) => ({ v, g: 1 }))].sort((x, y) => x.v - y.v);
  const ranks = new Array(all.length);
  let tieTerm = 0;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j + 1 < all.length && all[j + 1].v === all[i].v) j++;
    const r = (i + j + 2) / 2; // average 1-based rank
    for (let k = i; k <= j; k++) ranks[k] = r;
    const t = j - i + 1;
    tieTerm += t ** 3 - t;
    i = j + 1;
  }
  let r1 = 0;
  all.forEach((x, i) => {
    if (x.g === 0) r1 += ranks[i];
  });
  const u1 = r1 - (n1 * (n1 + 1)) / 2;
  const u = Math.min(u1, n1 * n2 - u1);
  const n = n1 + n2;
  const mu = (n1 * n2) / 2;
  const sigma = Math.sqrt(((n1 * n2) / 12) * (n + 1 - tieTerm / (n * (n - 1))));
  if (sigma === 0) return { u, z: 0, p: 1 };
  const z = (u - mu + 0.5) / sigma; // continuity correction, u <= mu
  const p = Math.min(1, 2 * normalCdf(z));
  return { u, z, p };
}

/** Percent change from a to b. */
export function pctChange(a, b) {
  if (a === 0) return b === 0 ? 0 : Infinity;
  return ((b - a) / Math.abs(a)) * 100;
}
