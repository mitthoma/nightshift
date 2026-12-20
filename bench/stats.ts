// The statistics every number in a report goes through. Small runs make wide intervals, and the
// report prints the interval, not just the point. Pure and seeded: the same input gives the same output.

/** A seeded random number generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Interval {
  point: number;
  low: number;
  high: number;
}

/** Wilson score interval for k successes in n tries. Behaves at 0 and n, unlike the normal approximation. */
export function wilson(k: number, n: number, z = 1.96): Interval {
  if (n === 0) return { point: Number.NaN, low: 0, high: 1 };
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { point: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.NaN;
}

export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Percentile bootstrap that resamples whole clusters. Tries of the same task are not independent (an agent
 * that can do a task tends to do it every time), so resampling tries would make the interval too narrow.
 * `statistic` gets the resampled clusters' rows flattened.
 */
export function clusterBootstrap<T>(rows: T[], clusterOf: (row: T) => string, statistic: (rows: T[]) => number, options: { resamples?: number; seed?: number; level?: number } = {}): Interval {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = clusterOf(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const clusters = [...groups.values()];
  const point = statistic(rows);
  if (clusters.length < 2) return { point, low: Number.NaN, high: Number.NaN };
  const draw = rng(options.seed ?? 1);
  const stats: number[] = [];
  for (let b = 0; b < (options.resamples ?? 2000); b++) {
    const sample: T[] = [];
    for (let i = 0; i < clusters.length; i++) sample.push(...clusters[Math.floor(draw() * clusters.length)]);
    const s = statistic(sample);
    if (Number.isFinite(s)) stats.push(s);
  }
  stats.sort((a, b) => a - b);
  const alpha = (1 - (options.level ?? 0.95)) / 2;
  return { point, low: quantile(stats, alpha), high: quantile(stats, 1 - alpha) };
}

/** Chance that at least one of k tries succeeds, estimated without bias from n tries with c successes (Chen et al. 2021). */
export function passAtK(n: number, c: number, k: number): number {
  if (k > n) throw new Error(`pass@${k} needs at least ${k} tries, got ${n}`);
  if (n - c < k) return 1;
  let fail = 1;
  for (let i = n - c + 1; i <= n; i++) fail *= 1 - k / i;
  return 1 - fail;
}

export interface Logistic {
  intercept: number;
  slope: number;
  converged: boolean;
}

/** Logistic regression of y (0 or 1) on one x, by Newton's method. A small ridge term keeps separable data finite. */
export function logistic(xs: number[], ys: number[], ridge = 1e-3): Logistic {
  let b0 = 0;
  let b1 = 0;
  for (let iter = 0; iter < 100; iter++) {
    let g0 = 0;
    let g1 = -ridge * b1;
    let h00 = 0;
    let h01 = 0;
    let h11 = ridge;
    for (let i = 0; i < xs.length; i++) {
      const p = 1 / (1 + Math.exp(-(b0 + b1 * xs[i])));
      const w = p * (1 - p);
      g0 += ys[i] - p;
      g1 += (ys[i] - p) * xs[i];
      h00 += w;
      h01 += w * xs[i];
      h11 += w * xs[i] * xs[i];
    }
    const det = h00 * h11 - h01 * h01;
    if (Math.abs(det) < 1e-12) return { intercept: b0, slope: b1, converged: false };
    const d0 = (h11 * g0 - h01 * g1) / det;
    const d1 = (h00 * g1 - h01 * g0) / det;
    b0 += d0;
    b1 += d1;
    if (Math.abs(d0) + Math.abs(d1) < 1e-9) return { intercept: b0, slope: b1, converged: true };
  }
  return { intercept: b0, slope: b1, converged: false };
}

/**
 * The task size at which the fitted chance of success is 50%, METR's "time horizon" with change size standing
 * in for human time: success is regressed on log2(size), and the 50% point is turned back into lines.
 * Undefined when success does not fall with size (slope ≥ 0), since then there is no such point.
 */
export function horizon50(sizes: number[], successes: number[]): number | undefined {
  const fit = logistic(
    sizes.map((s) => Math.log2(s + 1)),
    successes,
  );
  if (fit.slope >= 0) return undefined;
  return 2 ** (-fit.intercept / fit.slope) - 1;
}

/** Mean of (a - b) over the tasks both cover, with a cluster bootstrap over tasks. For comparing two agents on the same tasks. */
export function pairedDifference(a: Map<string, number[]>, b: Map<string, number[]>, options: { resamples?: number; seed?: number } = {}): Interval & { tasks: number } {
  const diffs: { task: string; d: number }[] = [];
  for (const [task, xs] of a) {
    const ys = b.get(task);
    if (!ys || xs.length === 0 || ys.length === 0) continue;
    diffs.push({ task, d: mean(xs) - mean(ys) });
  }
  const interval = clusterBootstrap(diffs, (r) => r.task, (rows) => mean(rows.map((r) => r.d)), options);
  return { ...interval, tasks: diffs.length };
}
