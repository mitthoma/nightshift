// Simulated agents, for checking the measuring tools before money goes into them.
//
// A simulated agent has a skill planted by hand: the chance it solves a task falls with the task's size
// along a logistic curve whose 50% point is known. It answers with the real fix (solved) or with nothing
// (not solved), so its attempts go through the real grader. If the report can't recover the planted
// 50% point and the planted gap between two agents, a real result from the same pipeline means nothing.
//
// The second half is a power calculation: how many tasks and tries a real run needs before a given gap
// between two agents is likely to show up as more than noise. That number is what decides what a paid
// run should cost. Pure, seeded.

import type { Agent } from './agents.ts';
import { oracle } from './agents.ts';
import { clusterBootstrap, horizon50, mean, rng } from './stats.ts';

export interface Skill {
  /** Task size, in non-test lines changed, at which the agent succeeds half the time. */
  horizonLines: number;
  /** How sharply success falls with size. Per doubling of size, in log-odds. METR's fits land near 1. */
  steepness: number;
  /** Median seconds an attempt takes, for load tests. Times are log-normal around it. Unset: instant. */
  latencySeconds?: number;
}

/** How long this attempt takes: log-normal around the median, the same every time for the same (agent, task, seed). */
export function latencyMs(name: string, skill: Skill, taskId: string, seed: number): number {
  if (!skill.latencySeconds) return 0;
  const r = rng(hash(`${name}|${taskId}|${seed}|time`));
  // Box-Muller from two uniforms; sigma 0.5 puts the 90th percentile near 1.9 times the median.
  const z = Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  return Math.round(skill.latencySeconds * 1000 * Math.exp(0.5 * z));
}

/** The planted chance of solving a task of this size. */
export function chance(skill: Skill, sizeLines: number): number {
  const x = Math.log2(sizeLines + 1) - Math.log2(skill.horizonLines + 1);
  return 1 / (1 + Math.exp(skill.steepness * x));
}

/** A string hashed to a 32-bit seed, so a (task, seed) pair always gets the same draw. */
export function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Whether the simulated agent solves this task on this try. Deterministic. */
export function solves(name: string, skill: Skill, taskId: string, sizeLines: number, seed: number): boolean {
  return rng(hash(`${name}|${taskId}|${seed}`))() < chance(skill, sizeLines);
}

/** An agent for the real harness: applies the real fix when the planted draw says it solves the task. Costs nothing. */
export function simulated(name: string, skill: Skill): Agent {
  return {
    name: `sim:${name}`,
    paid: false,
    async solve(ctx) {
      const ok = solves(name, skill, ctx.task.id, ctx.task.size.sourceLines, ctx.seed);
      const wait = latencyMs(name, skill, ctx.task.id, ctx.seed);
      if (wait) await new Promise((done) => setTimeout(done, wait));
      if (ok) await oracle.solve(ctx);
      return { costUsd: 0, meta: { planted: chance(skill, ctx.task.size.sourceLines), solved: ok } };
    },
  };
}

export interface Outcome {
  task: string;
  cluster: string;
  size: number;
  seed: number;
  success: 0 | 1;
}

/** One simulated run without the grader: every task, every seed, drawn from the planted curve. */
export function simulateRun(name: string, skill: Skill, tasks: { id: string; cluster: string; size: number }[], seeds: number, runSeed = 0): Outcome[] {
  const out: Outcome[] = [];
  for (let seed = 0; seed < seeds; seed++) {
    for (const t of tasks) out.push({ task: t.id, cluster: t.cluster, size: t.size, seed, success: solves(`${name}#${runSeed}`, skill, t.id, t.size, seed) ? 1 : 0 });
  }
  return out;
}

export interface Recovery {
  planted: number;
  /** Median of the recovered 50% points across simulated runs. */
  median: number;
  /** Middle 90% of the recovered 50% points. */
  low: number;
  high: number;
  /** Runs in which no 50% point could be fitted (success did not fall with size). */
  failedFits: number;
}

/** Plants a horizon, simulates `runs` runs over the real task sizes, and reports how well horizon50 recovers it. */
export function horizonRecovery(skill: Skill, tasks: { id: string; cluster: string; size: number }[], seeds: number, runs = 200): Recovery {
  const found: number[] = [];
  let failedFits = 0;
  for (let r = 0; r < runs; r++) {
    const rows = simulateRun('h', skill, tasks, seeds, r);
    const h = horizon50(
      rows.map((o) => o.size),
      rows.map((o) => o.success),
    );
    if (h === undefined || !Number.isFinite(h)) failedFits++;
    else found.push(h);
  }
  found.sort((a, b) => a - b);
  const at = (q: number) => (found.length ? found[Math.min(found.length - 1, Math.floor(q * found.length))] : Number.NaN);
  return { planted: skill.horizonLines, median: at(0.5), low: at(0.05), high: at(0.95), failedFits };
}

export interface Power {
  tasks: number;
  seeds: number;
  /** Share of simulated experiments whose 95% interval for (b - a) sits entirely above zero. */
  power: number;
  /** Share whose interval sits entirely below zero: the experiment pointing the wrong way. */
  wrongWay: number;
}

/**
 * How often a run of `seeds` tries on these tasks would show agent b beating agent a with a 95% interval
 * that excludes zero, given their planted skills. Each experiment draws both agents on the same tasks and
 * compares them task by task with the cluster bootstrap the report uses.
 */
export function power(a: Skill, b: Skill, tasks: { id: string; cluster: string; size: number }[], seeds: number, experiments = 200, resamples = 400): Power {
  let wins = 0;
  let wrong = 0;
  for (let e = 0; e < experiments; e++) {
    const ra = simulateRun('a', a, tasks, seeds, e);
    const rb = simulateRun('b', b, tasks, seeds, e);
    const perTask = tasks.map((t) => ({
      cluster: t.cluster,
      d: mean(rb.filter((o) => o.task === t.id).map((o) => o.success)) - mean(ra.filter((o) => o.task === t.id).map((o) => o.success)),
    }));
    const ci = clusterBootstrap(perTask, (r) => r.cluster, (rows) => mean(rows.map((r) => r.d)), { resamples, seed: e + 1 });
    if (ci.low > 0) wins++;
    else if (ci.high < 0) wrong++;
  }
  return { tasks: tasks.length, seeds, power: wins / experiments, wrongWay: wrong / experiments };
}

if (import.meta.main) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const here = path.dirname(new URL(import.meta.url).pathname);
  const all = (JSON.parse(fs.readFileSync(path.join(here, 'tasks', 'tasks.json'), 'utf8')) as { id: string; cluster: string; size: { sourceLines: number }; review: string }[])
    .filter((t) => t.review !== 'dropped')
    .map((t) => ({ id: t.id, cluster: t.cluster, size: t.size.sourceLines }));
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const lines = ['## What the suite can and can\'t measure', '', `Simulated agents with a skill planted by hand, run through the same statistics as a real run, over the suite's ${all.length} task sizes. Nothing here costs anything.`, ''];
  lines.push('### Recovering a planted 50% size horizon', '', '| Planted | Tries per task | Recovered (median) | Middle 90% of runs | Runs with no fit |', '|---|---|---|---|---|');
  for (const planted of [30, 100, 300]) {
    for (const seeds of [1, 3]) {
      const r = horizonRecovery({ horizonLines: planted, steepness: 1 }, all, seeds);
      lines.push(`| ${planted} lines | ${seeds} | ${Math.round(r.median)} | ${Math.round(r.low)} to ${Math.round(r.high)} | ${r.failedFits} of 200 |`);
    }
  }
  lines.push('', '### Telling two agents apart', '', 'Agent B has twice agent A\'s 50% horizon (100 lines against 50). Power is the share of simulated experiments whose 95% interval for the gap sits above zero.', '', '| Tasks | Tries per task | Power | Pointed the wrong way |', '|---|---|---|---|');
  const ten = all.filter((_, i) => i % 3 === 0);
  for (const [set, label] of [[ten, `${ten.length}`], [all, `${all.length}`]] as const) {
    for (const seeds of [1, 3, 5]) {
      const p = power({ horizonLines: 50, steepness: 1 }, { horizonLines: 100, steepness: 1 }, set, seeds);
      lines.push(`| ${label} | ${seeds} | ${pct(p.power)} | ${pct(p.wrongWay)} |`);
    }
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}
