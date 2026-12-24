// The compute allocator: given a pile of money and a set of tasks, which tasks get more tries?
//
// Spending evenly (k tries on everything) wastes money on tasks that are already done. Spending by the
// grade is cheating: the grading tests are the answer key. What's left is a signal an agent could
// really have: the repo's own tests, the ones the checker in team.ts runs. A try is "green" when its
// patch applies, changes something and breaks no visible test that passed before.
//
// Nothing here pays for a try. The policies replay tries already paid for, in shuffled order, and the
// interval resamples tasks (by cluster) as well as the order of their tries, so it says something about
// tasks like these, not just these 18.
//
//   node bench/allocate.ts signals --results a.jsonl[,b.jsonl] --traces DIR --out signals.jsonl [--tasks id,id] [--repos ..]
//   node bench/allocate.ts compare --signals signals.jsonl [--budget USD] [--resamples N]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseArgs } from 'node:util';
import type { AgentContext } from './agents.ts';
import { loadTasks, repoOf } from './run.ts';
import { hash } from './sim.ts';
import { quantile, rng } from './stats.ts';
import { regressions, visibleTests } from './team.ts';
import type { Task, TestReport } from './types.ts';
import { applyPatch, materialize, provideDeps, releaseDeps, tempDir } from './workspace.ts';

/** One paid try, as the allocator sees it. */
export interface Try {
  resolved: boolean;
  costUsd: number;
  /** The cheap signal: applies, changes something, breaks no visible test. */
  green: boolean;
}

export interface Pool {
  /** Tries per task, in the order they were paid for. */
  tries: Map<string, Try[]>;
  /** Tasks that share an underlying change resample together. */
  clusterOf: Map<string, string>;
}

/** What one policy did on one draw of tasks and try order. */
export interface Outcome {
  solved: number;
  spentUsd: number;
  tries: number;
}

/** A policy: given each task's tries in some order, which does it pay for and which does it hand in? */
export interface Policy {
  name: string;
  run(tasks: Try[][]): Outcome;
}

/** The answer handed in from the tries paid for: the first green one, else the last. Pure. */
export function handIn(paid: Try[]): Try | undefined {
  return paid.find((t) => t.green) ?? paid.at(-1);
}

function total(tasks: Try[][], paidFor: Try[][]): Outcome {
  let solved = 0;
  let spentUsd = 0;
  let tries = 0;
  for (const paid of paidFor) {
    if (handIn(paid)?.resolved) solved++;
    spentUsd += paid.reduce((a, t) => a + t.costUsd, 0);
    tries += paid.length;
  }
  void tasks;
  return { solved, spentUsd, tries };
}

/** k tries on every task, whatever they show. */
export function fixed(k: number): Policy {
  return { name: `${k} each`, run: (tasks) => total(tasks, tasks.map((ts) => ts.slice(0, k))) };
}

/** Tries a task until one comes back green, at most `cap` times. */
export function untilGreen(cap: number): Policy {
  return {
    name: `until green, at most ${cap}`,
    run: (tasks) =>
      total(
        tasks,
        tasks.map((ts) => {
          const paid: Try[] = [];
          for (const t of ts.slice(0, cap)) {
            paid.push(t);
            if (t.green) break;
          }
          return paid;
        }),
      ),
  };
}

/**
 * A shared budget: round after round, one more try for every task that isn't green yet, until the
 * money runs out. The next try's cost isn't known until it's paid, so a round stops at the first try
 * that would pass the budget. At most `cap` tries per task.
 */
export function spread(budgetUsd: number, cap: number): Policy {
  return {
    name: `$${budgetUsd.toFixed(2)} shared, at most ${cap} per task`,
    run: (tasks) => {
      const paid: Try[][] = tasks.map(() => []);
      let spent = 0;
      for (let round = 0; round < cap; round++) {
        let any = false;
        for (let i = 0; i < tasks.length; i++) {
          if (paid[i].some((t) => t.green) || round >= tasks[i].length) continue;
          const next = tasks[i][round];
          if (spent + next.costUsd > budgetUsd) return total(tasks, paid);
          paid[i].push(next);
          spent += next.costUsd;
          any = true;
        }
        if (!any) break;
      }
      return total(tasks, paid);
    },
  };
}

/** The upper bound nobody can buy: k tries, and the grader picks. */
export function oracle(k: number): Policy {
  return {
    name: `best of ${k}, picked by the grader`,
    run: (tasks) => {
      const paidFor = tasks.map((ts) => ts.slice(0, k));
      return { ...total(tasks, paidFor), solved: paidFor.filter((p) => p.some((t) => t.resolved)).length };
    },
  };
}

function shuffled<T>(xs: T[], next: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface Comparison {
  policy: string;
  /** Mean share of tasks solved, with a 95% interval. */
  solved: { mean: number; low: number; high: number };
  spentUsd: number;
  tries: number;
  /** Solved share minus the first policy's, on the same draws. */
  versusFirst: { mean: number; low: number; high: number };
}

/**
 * Every policy on the same draws: tasks resampled by cluster, each task's tries shuffled. Pure for a
 * given seed. The first policy is the baseline the differences are against.
 */
export function compare(pool: Pool, policies: Policy[], options: { resamples?: number; seed?: number } = {}): Comparison[] {
  const resamples = options.resamples ?? 2000;
  const next = rng(options.seed ?? 1);
  const clusters = new Map<string, string[]>();
  for (const id of pool.tries.keys()) {
    const c = pool.clusterOf.get(id) ?? id;
    clusters.set(c, [...(clusters.get(c) ?? []), id]);
  }
  const keys = [...clusters.keys()];
  const shares: number[][] = policies.map(() => []);
  const spend: number[][] = policies.map(() => []);
  const counts: number[][] = policies.map(() => []);
  for (let r = 0; r < resamples; r++) {
    const ids = Array.from({ length: keys.length }, () => clusters.get(keys[Math.floor(next() * keys.length)])!).flat();
    const draw = ids.map((id) => shuffled(pool.tries.get(id)!, next));
    policies.forEach((p, i) => {
      const o = p.run(draw);
      shares[i].push(o.solved / ids.length);
      spend[i].push(o.spentUsd / ids.length);
      counts[i].push(o.tries / ids.length);
    });
  }
  const summary = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return { mean: xs.reduce((a, b) => a + b, 0) / xs.length, low: quantile(s, 0.025), high: quantile(s, 0.975) };
  };
  const n = pool.tries.size;
  return policies.map((p, i) => ({
    policy: p.name,
    solved: summary(shares[i]),
    spentUsd: (spend[i].reduce((a, b) => a + b, 0) / resamples) * n,
    tries: (counts[i].reduce((a, b) => a + b, 0) / resamples) * n,
    versusFirst: summary(shares[i].map((x, r) => x - shares[0][r])),
  }));
}

/** How well green predicts resolved, over every try. Pure. */
export function signalQuality(pool: Pool): { green: number; greenResolved: number; notGreen: number; notGreenResolved: number } {
  const all = [...pool.tries.values()].flat();
  const g = all.filter((t) => t.green);
  const ng = all.filter((t) => !t.green);
  return { green: g.length, greenResolved: g.filter((t) => t.resolved).length, notGreen: ng.length, notGreenResolved: ng.filter((t) => t.resolved).length };
}

/** A signals file as a pool. */
export function poolFrom(jsonl: string, tasks: Pick<Task, 'id' | 'cluster'>[]): Pool {
  const tries = new Map<string, Try[]>();
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as { taskId: string; resolved: boolean; costUsd: number; green: boolean };
    tries.set(row.taskId, [...(tries.get(row.taskId) ?? []), { resolved: row.resolved, costUsd: row.costUsd, green: row.green }]);
  }
  return { tries, clusterOf: new Map(tasks.map((t) => [t.id, t.cluster])) };
}

/** Runs the visible tests on a recorded patch, against the same tests at the base. Free, slow-ish. */
export async function signalFor(task: Task, patch: string, base: TestReport | undefined, options: { reposDir: string; cacheDir: string }): Promise<{ applies: boolean; empty: boolean; failing: string[]; brokenFiles: string[]; base: TestReport }> {
  const dir = path.join(tempDir(`bench-signal-${task.id}-`), 'repo');
  const ctx = { task } as AgentContext;
  try {
    materialize(repoOf(options.reposDir, task), task.base, dir);
    provideDeps(dir, task.gradeFiles, task.runner, options.cacheDir, false);
    const pkgFile = path.join(dir, 'package.json');
    const pkg = fs.existsSync(pkgFile) ? fs.readFileSync(pkgFile, 'utf8') : undefined;
    const before = base ?? (await visibleTests(ctx, dir, pkg));
    const empty = !patch.trim();
    const failed = applyPatch(dir, patch);
    if (failed) return { applies: false, empty, failing: [], brokenFiles: [], base: before };
    const after = empty ? before : await visibleTests(ctx, dir, pkg);
    const found = regressions(before, after);
    return { applies: true, empty, ...found, base: before };
  } finally {
    releaseDeps(dir);
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  }
}

/* v8 ignore start -- the command line; the functions above are what's tested */
if (import.meta.url === `file://${process.argv[1]}`) {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: { results: { type: 'string' }, traces: { type: 'string' }, out: { type: 'string' }, tasks: { type: 'string' }, repos: { type: 'string' }, signals: { type: 'string' }, budget: { type: 'string' }, resamples: { type: 'string' } },
  });
  const tasks = loadTasks(['--statements', 'rewritten']);
  if (command === 'signals' && values.results && values.traces && values.out) {
    const wanted = values.tasks ? new Set(values.tasks.split(',')) : undefined;
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const reposDir = path.resolve(values.repos ?? '..');
    const cacheDir = path.join(os.homedir(), '.cache', 'nightshift-bench', 'deps');
    const bases = new Map<string, TestReport>();
    for (const file of values.results.split(',')) {
      const traceDir = path.join(values.traces, path.basename(file).replace(/\.jsonl$/, '.traces'));
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        const row = JSON.parse(line) as { taskId: string; seed: number; verdict: string; costUsd: number; meta?: { patch?: string } };
        const task = byId.get(row.taskId);
        if (!task || (wanted && !wanted.has(row.taskId))) continue;
        const patchFile = row.meta?.patch ? path.join(traceDir, row.meta.patch) : undefined;
        const patch = patchFile && fs.existsSync(patchFile) ? zlib.gunzipSync(fs.readFileSync(patchFile)).toString('utf8') : '';
        const s = await signalFor(task, patch, bases.get(task.id), { reposDir, cacheDir });
        bases.set(task.id, s.base);
        const green = s.applies && !s.empty && !s.failing.length && !s.brokenFiles.length;
        const out = { taskId: row.taskId, seed: row.seed, run: path.basename(file), resolved: row.verdict === 'resolved', verdict: row.verdict, costUsd: row.costUsd, green, applies: s.applies, empty: s.empty, failing: s.failing.length, brokenFiles: s.brokenFiles.length };
        fs.appendFileSync(values.out, `${JSON.stringify(out)}\n`);
        console.error(`${row.taskId} s${row.seed}: ${green ? 'green' : 'not green'}, ${row.verdict}`);
      }
    }
  } else if (command === 'compare' && values.signals) {
    const pool = poolFrom(fs.readFileSync(values.signals, 'utf8'), tasks);
    const q = signalQuality(pool);
    console.log(`Green tries: ${q.green}, of which resolved ${q.greenResolved}. Not green: ${q.notGreen}, of which resolved ${q.notGreenResolved}.`);
    const perTask = [...pool.tries.values()].flat().reduce((a, t) => a + t.costUsd, 0) / [...pool.tries.values()].flat().length;
    const budget = Number(values.budget ?? (pool.tries.size * perTask * 2).toFixed(2));
    const policies = [fixed(1), fixed(2), untilGreen(2), fixed(4), untilGreen(4), spread(budget, 4), oracle(2), oracle(4)];
    console.log(`\n| Policy | Solved | 95% interval | vs one try | Spend | Tries |\n|---|---|---|---|---|---|`);
    for (const c of compare(pool, policies, { resamples: Number(values.resamples ?? 2000), seed: hash('allocate') })) {
      const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
      const d = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}`;
      console.log(`| ${c.policy} | ${pct(c.solved.mean)} | ${pct(c.solved.low)} to ${pct(c.solved.high)} | ${d(c.versusFirst.mean)} (${d(c.versusFirst.low)} to ${d(c.versusFirst.high)}) | $${c.spentUsd.toFixed(2)} | ${c.tries.toFixed(0)} |`);
    }
  } else {
    console.error('usage: node bench/allocate.ts signals --results a.jsonl[,b.jsonl] --traces DIR --out FILE [--tasks ids] [--repos DIR]\n       node bench/allocate.ts compare --signals FILE [--budget USD] [--resamples N]');
    process.exit(2);
  }
}
/* v8 ignore stop */
