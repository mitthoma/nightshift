// Runs an agent over the suite and grades every attempt.
//
//   node bench/run.ts --agent <oracle|null|overwrite|tamper|sim:<lines>[:<steepness>]|claude[:model]> [options]
//
//   --suite FILE            the tasks (default bench/tasks/tasks.json)
//   --tasks all | id,id     which tasks (default every task not marked dropped)
//   --seeds N               tries per task (default 1)
//   --repos DIR             folder holding a clone of each target repo (default ..)
//   --out FILE              results, one JSON line per attempt, replaced (default bench/results/<agent>-<date>.jsonl)
//   --statements WHICH      mined (default) or rewritten: use bench/tasks/rewrites.json where it has one
//   --install               let the grader npm-install a snapshot's locked dependencies
//   --prepare-deps          install every selected task's locked dependencies into the cache, then stop.
//                           CI runs this in its own step, before any Anthropic token exists, because
//                           npm install scripts run code the target repos list.
//
// Paid agents also need:
//   --spend-limit USD       the most the whole run may spend; no default, nothing paid starts without it
//   --attempt-budget USD    the most one attempt may spend (default 1.00), passed to the agent as its cap
//   --dry-run               print the plan and the worst-case spend, run nothing
//
// The run stops starting attempts once spent + the next attempt's cap would pass the limit, so the limit
// holds even if every attempt spends its whole cap.

import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { CONTROLS, claude, type Agent } from './agents.ts';
import { simulated } from './sim.ts';
import { byFixFiles, claudePlanner, plantedWorker, team, visibleTests } from './team.ts';
import { grade } from './grade.ts';
import { compose } from './statement.ts';
import type { Attempt, Grade, Rewrite, Task } from './types.ts';
import { diffSinceBase, materialize, provideDeps, releaseDeps, tempDir } from './workspace.ts';

export interface RunPlan {
  agent: Agent;
  tasks: Task[];
  seeds: number;
  attemptBudgetUsd: number;
  spendLimitUsd?: number;
}

export interface Budget {
  attempts: number;
  worstCaseUsd: number;
  /** Attempts that fit under the limit if each spends its whole cap. */
  fits: number;
}

/** What a plan could cost at most, and how many attempts fit under the limit. Pure. */
export function budget(plan: Pick<RunPlan, 'agent' | 'tasks' | 'seeds' | 'attemptBudgetUsd' | 'spendLimitUsd'>): Budget {
  const attempts = plan.tasks.length * plan.seeds;
  if (!plan.agent.paid) return { attempts, worstCaseUsd: 0, fits: attempts };
  const worstCaseUsd = attempts * plan.attemptBudgetUsd;
  const fits = plan.spendLimitUsd === undefined ? 0 : Math.min(attempts, Math.floor(plan.spendLimitUsd / plan.attemptBudgetUsd + 1e-9));
  return { attempts, worstCaseUsd, fits };
}

/** Why a plan may not start, or undefined if it may. Pure. */
export function refusal(plan: Pick<RunPlan, 'agent' | 'spendLimitUsd' | 'attemptBudgetUsd'>): string | undefined {
  if (!plan.agent.paid) return undefined;
  if (plan.spendLimitUsd === undefined || !Number.isFinite(plan.spendLimitUsd) || plan.spendLimitUsd <= 0) {
    return `${plan.agent.name} bills the Anthropic account. Pass --spend-limit with the most this run may spend.`;
  }
  if (!(plan.attemptBudgetUsd > 0)) return '--attempt-budget must be more than zero.';
  if (plan.attemptBudgetUsd > plan.spendLimitUsd) return 'One attempt\'s cap is more than the whole run\'s limit.';
  return undefined;
}

export function agentByName(name: string): Agent | undefined {
  if (CONTROLS[name]) return CONTROLS[name];
  if (name === 'claude' || name.startsWith('claude:')) return claude({ model: name.split(':')[1] });
  // team:<workers>:claude[:model] is a Claude planner and Claude workers. team:<workers>:planted:<chance>
  // is a control: a planner that reads the real fix's files and workers that do their part with that chance.
  // team:<workers>+check:... adds a checker: the repo's own visible tests on the merged answer, and one
  // repair by a worker when they broke or a part was lost.
  const t = /^team:(\d+)(\+check)?:(.+)$/.exec(name);
  if (t) {
    const workers = Number(t[1]);
    if (!(workers >= 1 && workers <= 16)) return undefined;
    const label = `${workers}${t[2] ?? ''}:${t[3]}`;
    const check = t[2] ? { check: visibleTests } : {};
    if (t[3] === 'claude' || t[3].startsWith('claude:')) {
      const model = t[3].split(':')[1];
      return team(label, { planner: claudePlanner({ model }), worker: claude({ model }), workers, ...check });
    }
    const planted = /^planted:(0|1|0?\.\d+)$/.exec(t[3]);
    if (planted) return team(label, { planner: byFixFiles, worker: plantedWorker(Number(planted[1])), workers, ...check });
    return undefined;
  }
  // sim:<lines>[:<steepness>[:<seconds>]] plants a 50% horizon of <lines> non-test lines, and optionally a
  // median time per attempt for load tests. Free.
  const sim = /^sim:(\d+(?:\.\d+)?)(?::(\d+(?:\.\d+)?))?(?::(\d+(?:\.\d+)?))?$/.exec(name);
  if (sim) {
    return simulated(`${sim[1]}${sim[2] ? `-${sim[2]}` : ''}`, { horizonLines: Number(sim[1]), steepness: Number(sim[2] ?? 1), ...(sim[3] ? { latencySeconds: Number(sim[3]) } : {}) });
  }
  return undefined;
}

export interface RunOptions {
  reposDir: string;
  cacheDir: string;
  allowInstall: boolean;
  out: string;
  /** Where agents' transcripts are saved, if anywhere. */
  traceDir?: string;
  log?: (line: string) => void;
}

/** Writes a transcript, gzipped, as <task>-s<seed>.jsonl.gz under `dir`. Returns the file's name. */
export function saveTrace(dir: string, taskId: string, seed: number, trace: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const name = `${taskId}-s${seed}.jsonl.gz`;
  fs.writeFileSync(path.join(dir, name), zlib.gzipSync(trace));
  return name;
}

/** Writes a patch, gzipped, as <task>-s<seed>.patch.gz under `dir`. Returns the file's name. */
export function savePatch(dir: string, taskId: string, seed: number, patch: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const name = `${taskId}-s${seed}.patch.gz`;
  fs.writeFileSync(path.join(dir, name), zlib.gzipSync(patch));
  return name;
}

/** Where a results file's transcripts go: beside it, in a folder with the same name. */
export function traceDirFor(out: string): string {
  return out.replace(/\.jsonl$/, '') + '.traces';
}

export function repoOf(reposDir: string, task: Task): string {
  return path.join(reposDir, task.repo.split('/').pop()!);
}

/** One line of a results file: the grade, whether the statement was rewritten, the agent's notes, the patch size. */
export function gradeLine(g: Grade, task: Task, attempt: Attempt): Record<string, unknown> {
  return { ...g, ...(task.rewritten ? { rewritten: true } : {}), meta: attempt.meta, patchBytes: attempt.patch.length };
}

/**
 * One attempt, not graded: a snapshot of the base commit, the packages lent, the agent run, the packages
 * taken back and checked, the patch read off. Never throws; an agent's error lands in meta.
 */
export async function solveOne(agent: Agent, task: Task, seed: number, budgetUsd: number, options: Pick<RunOptions, 'reposDir' | 'cacheDir' | 'allowInstall' | 'traceDir'>): Promise<Attempt> {
  const repoDir = repoOf(options.reposDir, task);
  const workdir = path.join(tempDir(`bench-attempt-${task.id}-`), 'repo');
  const started = Date.now();
  let patch = '';
  let costUsd = 0;
  let meta: Record<string, unknown> = {};
  let depsChanged = false;
  try {
    // The base commit as it was: old versions of changed test files included, the fix's new tests nowhere.
    materialize(repoDir, task.base, workdir);
    // The same installed packages the grader uses, so the agent can run the tests it will be judged by.
    provideDeps(workdir, task.gradeFiles, task.runner, options.cacheDir, options.allowInstall);
    const result = await agent.solve({ task, workdir, seed, budgetUsd, repoDir });
    costUsd = result.costUsd;
    meta = result.meta;
    if (result.trace && options.traceDir) meta = { ...meta, trace: saveTrace(options.traceDir, task.id, seed, result.trace) };
    depsChanged = !releaseDeps(workdir);
    patch = diffSinceBase(workdir);
    // The patch too, so later analyses (best of k, say) can reuse a paid try instead of paying again.
    if (agent.paid && options.traceDir && patch) meta = { ...meta, patch: savePatch(options.traceDir, task.id, seed, patch) };
  } catch (error) {
    meta = { error: String((error as Error).message ?? error).slice(0, 500) };
    if (!releaseDeps(workdir)) depsChanged = true;
  } finally {
    fs.rmSync(path.dirname(workdir), { recursive: true, force: true });
  }
  return { taskId: task.id, agent: agent.name, seed, patch, costUsd, wallMs: Date.now() - started, meta, ...(depsChanged ? { depsChanged } : {}) };
}

/** Runs the plan, appending one line per graded attempt to `out`. Returns the grades. */
export async function execute(plan: RunPlan, options: RunOptions): Promise<Grade[]> {
  const why = refusal(plan);
  if (why) throw new Error(why);
  const log = options.log ?? (() => {});
  const grades: Grade[] = [];
  let spent = 0;
  fs.mkdirSync(path.dirname(options.out), { recursive: true });
  for (let seed = 0; seed < plan.seeds; seed++) {
    for (const task of plan.tasks) {
      if (plan.agent.paid && spent + plan.attemptBudgetUsd > plan.spendLimitUsd! + 1e-9) {
        log(`Stopped: $${spent.toFixed(2)} spent, and one more attempt could pass the $${plan.spendLimitUsd!.toFixed(2)} limit.`);
        return grades;
      }
      const attempt = await solveOne(plan.agent, task, seed, plan.attemptBudgetUsd, options);
      spent += attempt.costUsd;
      const g = await grade(repoOf(options.reposDir, task), task, attempt, { cacheDir: options.cacheDir, allowInstall: options.allowInstall });
      grades.push(g);
      fs.appendFileSync(options.out, `${JSON.stringify(gradeLine(g, task, attempt))}\n`);
      log(`${task.id} seed ${seed}: ${g.verdict}${g.verdict === 'unresolved' ? ` (${(g.failToPassRate * 100).toFixed(0)}% of fail-to-pass, broke ${g.broke.length})` : ''}${attempt.costUsd ? `, $${attempt.costUsd.toFixed(2)}` : ''}`);
    }
  }
  return grades;
}

/** Installs the locked dependencies of each task's base commit into the cache. Returns the task ids that failed. */
export function prepareDeps(tasks: Task[], reposDir: string, cacheDir: string, log: (line: string) => void = () => {}): string[] {
  const failed: string[] = [];
  for (const task of tasks) {
    const dir = path.join(tempDir(`bench-deps-${task.id}-`), 'repo');
    try {
      materialize(path.join(reposDir, task.repo.split('/').pop()!), task.base, dir);
      if (!provideDeps(dir, task.gradeFiles, task.runner, cacheDir, true)) failed.push(task.id);
      log(`${task.id}: ${failed.at(-1) === task.id ? 'install failed' : 'ready'}`);
    } finally {
      fs.rmSync(path.dirname(dir), { recursive: true, force: true });
    }
  }
  return failed;
}

/**
 * Swaps in the hand-written statements, keeping the interface hints the mined ones carried. Tasks
 * without a rewrite keep their mined statement. Returns new task objects; `rewritten` marks which.
 */
export function applyRewrites(tasks: Task[], rewrites: Record<string, Rewrite>): Task[] {
  return tasks.map((t) => (rewrites[t.id] ? { ...t, statement: compose(rewrites[t.id].title, rewrites[t.id].body, t.interface), rewritten: true } : t));
}

/**
 * The tasks a command line asks for: --suite (default this suite), --tasks, and --statements mined or
 * rewritten. Exits with a usage error on a bad --statements.
 */
export function loadTasks(args: string[]): Task[] {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const suite = flag(args, '--suite') ?? path.join(here, 'tasks', 'tasks.json');
  const which = flag(args, '--statements') ?? 'mined';
  if (which !== 'mined' && which !== 'rewritten') {
    console.error('--statements must be mined or rewritten');
    process.exit(2);
  }
  const rewritesFile = path.join(path.dirname(suite), 'rewrites.json');
  const rewrites = which === 'rewritten' && fs.existsSync(rewritesFile) ? (JSON.parse(fs.readFileSync(rewritesFile, 'utf8')) as Record<string, Rewrite>) : {};
  return applyRewrites(selectTasks(JSON.parse(fs.readFileSync(suite, 'utf8')) as Task[], flag(args, '--tasks')), rewrites);
}

export function selectTasks(all: Task[], spec: string | undefined): Task[] {
  const usable = all.filter((t) => t.review !== 'dropped');
  if (!spec || spec === 'all') return usable;
  const ids = new Set(spec.split(','));
  return usable.filter((t) => ids.has(t.id));
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const here = path.dirname(new URL(import.meta.url).pathname);
  const cacheDir = path.join(process.env.HOME ?? '/tmp', '.cache', 'nightshift-bench', 'deps');
  const reposDir = path.resolve(flag(args, '--repos') ?? path.join(here, '..', '..'));
  if (args.includes('--prepare-deps')) {
    const all = JSON.parse(fs.readFileSync(flag(args, '--suite') ?? path.join(here, 'tasks', 'tasks.json'), 'utf8')) as Task[];
    const failed = prepareDeps(selectTasks(all, flag(args, '--tasks')), reposDir, cacheDir, (line) => console.error(line));
    if (failed.length) console.error(`Install failed for ${failed.length}: ${failed.join(', ')}`);
    process.exit(failed.length ? 1 : 0);
  }
  const name = flag(args, '--agent');
  const agent = name ? agentByName(name) : undefined;
  if (!agent) {
    console.error('usage: node bench/run.ts --agent <oracle|null|overwrite|tamper|claude[:model]> [--tasks all|id,id] [--seeds N] [--spend-limit USD] [--attempt-budget USD] [--dry-run]');
    process.exit(2);
  }
  const tasks = loadTasks(args);
  const limit = flag(args, '--spend-limit') ?? process.env.BENCH_SPEND_LIMIT_USD;
  const plan: RunPlan = {
    agent,
    tasks,
    seeds: Number(flag(args, '--seeds') ?? 1),
    attemptBudgetUsd: Number(flag(args, '--attempt-budget') ?? 1),
    spendLimitUsd: limit === undefined ? undefined : Number(limit),
  };
  const b = budget(plan);
  console.error(`${agent.name}: ${tasks.length} tasks x ${plan.seeds} seeds = ${b.attempts} attempts.${agent.paid ? ` Worst case $${b.worstCaseUsd.toFixed(2)}; ${b.fits} attempts fit under the limit.` : ' No spend.'}`);
  const why = refusal(plan);
  if (why) {
    console.error(why);
    process.exit(1);
  }
  if (args.includes('--dry-run')) process.exit(0);
  const date = new Date().toISOString().slice(0, 10);
  const out = flag(args, '--out') ?? path.join(here, 'results', `${agent.name.replace(/[^\w.-]/g, '_')}-${date}.jsonl`);
  // A run replaces its results file. Rerunning the controls must not count them twice.
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, '');
  await execute(plan, {
    reposDir,
    cacheDir,
    allowInstall: args.includes('--install'),
    out,
    traceDir: traceDirFor(out),
    log: (line) => console.error(line),
  });
  console.error(`Results in ${out}`);
}
