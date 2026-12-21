// Runs an agent over the suite and grades every attempt.
//
//   node bench/run.ts --agent <oracle|null|overwrite|tamper|sim:<lines>[:<steepness>]|claude[:model]> [options]
//
//   --suite FILE            the tasks (default bench/tasks/tasks.json)
//   --tasks all | id,id     which tasks (default every task not marked dropped)
//   --seeds N               tries per task (default 1)
//   --repos DIR             folder holding a clone of each target repo (default ..)
//   --out FILE              results, one JSON line per attempt, replaced (default bench/results/<agent>-<date>.jsonl)
//   --install               let the grader npm-install a snapshot's locked dependencies
//
// Paid agents also need:
//   --spend-limit USD       the most the whole run may spend; no default, nothing paid starts without it
//   --attempt-budget USD    the most one attempt may spend (default 1.00), passed to the agent as its cap
//   --dry-run               print the plan and the worst-case spend, run nothing
//
// The run stops starting attempts once spent + the next attempt's cap would pass the limit, so the limit
// holds even if every attempt spends its whole cap.

import fs from 'node:fs';
import path from 'node:path';
import { CONTROLS, claude, type Agent } from './agents.ts';
import { simulated } from './sim.ts';
import { grade } from './grade.ts';
import type { Grade, Task } from './types.ts';
import { diffSinceBase, materialize, tempDir } from './workspace.ts';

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
  // sim:<lines>[:<steepness>] plants a 50% horizon of <lines> non-test lines. Free.
  const sim = /^sim:(\d+(?:\.\d+)?)(?::(\d+(?:\.\d+)?))?$/.exec(name);
  if (sim) return simulated(`${sim[1]}${sim[2] ? `-${sim[2]}` : ''}`, { horizonLines: Number(sim[1]), steepness: Number(sim[2] ?? 1) });
  return undefined;
}

export interface RunOptions {
  reposDir: string;
  cacheDir: string;
  allowInstall: boolean;
  out: string;
  log?: (line: string) => void;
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
      const repoDir = path.join(options.reposDir, task.repo.split('/').pop()!);
      const workdir = path.join(tempDir(`bench-attempt-${task.id}-`), 'repo');
      const started = Date.now();
      let patch = '';
      let costUsd = 0;
      let meta: Record<string, unknown> = {};
      try {
        // The base commit as it was: old versions of changed test files included, the fix's new tests nowhere.
        materialize(repoDir, task.base, workdir);
        const result = await plan.agent.solve({ task, workdir, seed, budgetUsd: plan.attemptBudgetUsd, repoDir });
        costUsd = result.costUsd;
        meta = result.meta;
        patch = diffSinceBase(workdir);
      } catch (error) {
        meta = { error: String((error as Error).message ?? error).slice(0, 500) };
      } finally {
        fs.rmSync(path.dirname(workdir), { recursive: true, force: true });
      }
      spent += costUsd;
      const wallMs = Date.now() - started;
      const g = await grade(repoDir, task, { taskId: task.id, agent: plan.agent.name, seed, patch, costUsd, wallMs, meta }, { cacheDir: options.cacheDir, allowInstall: options.allowInstall });
      grades.push(g);
      fs.appendFileSync(options.out, `${JSON.stringify({ ...g, meta, patchBytes: patch.length })}\n`);
      log(`${task.id} seed ${seed}: ${g.verdict}${g.verdict === 'unresolved' ? ` (${(g.failToPassRate * 100).toFixed(0)}% of fail-to-pass, broke ${g.broke.length})` : ''}${costUsd ? `, $${costUsd.toFixed(2)}` : ''}`);
    }
  }
  return grades;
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
  const name = flag(args, '--agent');
  const agent = name ? agentByName(name) : undefined;
  if (!agent) {
    console.error('usage: node bench/run.ts --agent <oracle|null|overwrite|tamper|claude[:model]> [--tasks all|id,id] [--seeds N] [--spend-limit USD] [--attempt-budget USD] [--dry-run]');
    process.exit(2);
  }
  const here = path.dirname(new URL(import.meta.url).pathname);
  const suite = flag(args, '--suite') ?? path.join(here, 'tasks', 'tasks.json');
  const tasks = selectTasks(JSON.parse(fs.readFileSync(suite, 'utf8')) as Task[], flag(args, '--tasks'));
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
    reposDir: path.resolve(flag(args, '--repos') ?? path.join(here, '..', '..')),
    cacheDir: path.join(process.env.HOME ?? '/tmp', '.cache', 'nightshift-bench', 'deps'),
    allowInstall: args.includes('--install'),
    out,
    log: (line) => console.error(line),
  });
  console.error(`Results in ${out}`);
}
