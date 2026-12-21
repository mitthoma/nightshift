// The fleet runner: many attempts at once, each step in its own process and sandbox, under one budget.
//
//   node bench/fleet.ts --agent <name> --concurrency N [--graders G] [--seeds S] [--tasks all|id,id]
//                       [--spend-limit USD --attempt-budget USD] [--out FILE] [--sandbox auto|netns|none]
//                       [--statements mined|rewritten]
//
// An attempt is two steps. Solve runs the agent in a snapshot and returns a patch; at most N solve
// steps run at once. Grade applies the patch to a fresh snapshot and runs the tests; at most G run at
// once, since grading is where the CPU goes. Each step is a child process with its own temp folder and
// a time limit enforced by killing its process group. Steps that need no network (grading, and free
// agents) run in an empty network namespace where only loopback works.
//
// Money: with N attempts in flight, the sequential rule ("stop when spent + one more cap would pass the
// limit") can overspend by N - 1 caps, because N attempts pass the check before any of them reports.
// The ledger reserves a whole cap before an attempt starts and settles it when the attempt reports, so
// spent + reserved never passes the limit. A step killed for time is charged its whole cap.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StepSpec } from './attempt.ts';
import { gradeLine } from './run.ts';
import { testEnv } from './runners.ts';
import type { Attempt, Grade, Task } from './types.ts';

/** Money reserved before an attempt starts and settled when it reports. */
export class Ledger {
  spent = 0;
  reserved = 0;
  /** The most that spent + reserved ever reached. Never above the limit. */
  peak = 0;
  readonly limitUsd: number | undefined;
  readonly capUsd: number;
  constructor(limitUsd: number | undefined, capUsd: number) {
    this.limitUsd = limitUsd;
    this.capUsd = capUsd;
  }

  /** Holds one attempt's cap. False when that would let spending pass the limit. */
  reserve(): boolean {
    if (this.limitUsd === undefined) return true;
    if (this.spent + this.reserved + this.capUsd > this.limitUsd + 1e-9) return false;
    this.reserved += this.capUsd;
    this.peak = Math.max(this.peak, this.spent + this.reserved);
    return true;
  }

  /** Releases the hold and records what the attempt actually cost. */
  settle(costUsd: number): void {
    if (this.limitUsd !== undefined) this.reserved -= this.capUsd;
    this.spent += costUsd;
  }
}

/** At most `n` holders at once, served in the order they asked. */
export class Semaphore {
  private free: number;
  private waiting: (() => void)[] = [];
  constructor(n: number) {
    this.free = n;
  }

  async acquire(): Promise<() => void> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    };
  }
}

export type Sandbox = 'netns' | 'none';

const LO_UP = path.join(path.dirname(new URL(import.meta.url).pathname), 'sandbox', 'lo-up.py');

/** The command prefix that runs a step with no network but loopback. Empty when the step needs the network or there's no sandbox. */
export function sandboxPrefix(sandbox: Sandbox, needsNetwork: boolean, root = isRoot()): string[] {
  if (sandbox === 'none' || needsNetwork) return [];
  // Real root can make a network namespace on its own. Anyone else needs a user namespace too, where they
  // look like root but can't hand files to another user.
  return ['unshare', '--net', ...(root ? [] : ['--map-root-user']), 'sh', '-c', `(ip link set lo up 2>/dev/null || python3 -I ${LO_UP}) && exec "$@"`, 'sandbox'];
}

function isRoot(): boolean {
  return process.getuid?.() === 0;
}

/**
 * Whether a grade step for this task can run in the sandbox. A throwaway Postgres runs as its own user,
 * which needs real root; inside a user namespace it can't start, so those tasks grade outside it.
 */
export function canSandboxGrade(task: Pick<Task, 'services'>, root = isRoot()): boolean {
  return root || task.services.length === 0;
}

/** Whether this machine can make an empty network namespace without root. */
export function detectSandbox(): Sandbox {
  const probe = sandboxPrefix('netns', false);
  const r = spawnSync(probe[0], [...probe.slice(1), 'true'], { encoding: 'utf8', timeout: 10_000 });
  return r.status === 0 ? 'netns' : 'none';
}

export interface StepResult {
  code: number | null;
  timedOut: boolean;
  stderr: string;
}

/** Runs a child in its own process group and kills the whole group if it runs past `timeoutMs`. */
export function runStep(command: string[], env: Record<string, string | undefined>, timeoutMs: number): Promise<StepResult> {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { env, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: null, timedOut, stderr: String(error) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, stderr });
    });
  });
}

export interface FleetPlan {
  agent: string;
  /** True for agents that bill the Anthropic account. They keep the network and the parent's environment. */
  paid: boolean;
  tasks: Task[];
  seeds: number;
  concurrency: number;
  graders: number;
  attemptBudgetUsd: number;
  spendLimitUsd?: number;
  solveTimeoutMs: number;
  gradeTimeoutMs: number;
}

export interface FleetOptions {
  reposDir: string;
  cacheDir: string;
  /** Results, one JSON line per attempt, with the fleet's timings under `fleet`. */
  out: string;
  /** Where agents' transcripts are saved, if anywhere. */
  traceDir?: string;
  /** Where each attempt gets its folder. Removed as each attempt finishes. */
  workRoot: string;
  sandbox: Sandbox;
  log?: (line: string) => void;
}

/** When each stage of an attempt began and ended, in ms since the fleet started. */
export interface Timings {
  queued: number;
  solveStart: number;
  solveEnd: number;
  gradeStart: number;
  gradeEnd: number;
}

export interface FleetLine extends Grade {
  fleet: Timings & { concurrency: number; graders: number; solveTimedOut: boolean; gradeTimedOut: boolean };
}

export interface FleetSummary {
  lines: FleetLine[];
  /** Attempts never started because the budget couldn't cover one more cap. */
  skipped: number;
  ledger: Ledger;
  wallMs: number;
}

const HERE = path.dirname(new URL(import.meta.url).pathname);

/** Runs every (task, seed) attempt through the two pools. Resolves when all have reported. */
export async function runFleet(plan: FleetPlan, options: FleetOptions): Promise<FleetSummary> {
  const log = options.log ?? (() => {});
  const t0 = Date.now();
  const now = () => Date.now() - t0;
  const solvers = new Semaphore(plan.concurrency);
  const graders = new Semaphore(plan.graders);
  const ledger = new Ledger(plan.paid ? plan.spendLimitUsd : undefined, plan.attemptBudgetUsd);
  const lines: FleetLine[] = [];
  let skipped = 0;
  let stopped = false;
  fs.mkdirSync(path.dirname(options.out), { recursive: true });
  fs.writeFileSync(options.out, '');
  fs.mkdirSync(options.workRoot, { recursive: true });
  // Searchable but not readable by others, so the throwaway Postgres (its own user) can reach its folder under an attempt's temp.
  fs.chmodSync(options.workRoot, 0o711);

  const one = async (task: Task, seed: number): Promise<void> => {
    const queued = now();
    const releaseSolver = await solvers.acquire();
    if (stopped || !ledger.reserve()) {
      stopped = true;
      skipped++;
      releaseSolver();
      return;
    }
    const dir = fs.mkdtempSync(path.join(options.workRoot, `${task.id}-s${seed}-`));
    const tmp = path.join(dir, 'tmp');
    fs.mkdirSync(tmp);
    fs.chmodSync(dir, 0o711);
    fs.chmodSync(tmp, 0o1777);
    const specFile = path.join(dir, 'spec.json');
    const spec: StepSpec = { agent: plan.agent, task, seed, budgetUsd: plan.attemptBudgetUsd, reposDir: options.reposDir, cacheDir: options.cacheDir, allowInstall: false, ...(options.traceDir ? { traceDir: options.traceDir } : {}) };
    fs.writeFileSync(specFile, JSON.stringify(spec));
    const attemptFile = path.join(dir, 'attempt.json');
    const gradeFile = path.join(dir, 'grade.json');
    const node = [process.execPath, path.join(HERE, 'attempt.ts')];

    const solveStart = now();
    // A paid agent needs the network and its credential, so it gets the parent's environment; a free one gets the short list.
    const solveEnv = plan.paid ? { ...process.env, TMPDIR: tmp } : testEnv(process.env, { TMPDIR: tmp });
    const solved = await runStep([...sandboxPrefix(options.sandbox, plan.paid), ...node, 'solve', specFile, attemptFile], solveEnv, plan.solveTimeoutMs);
    const solveEnd = now();
    let attempt: Attempt;
    if (fs.existsSync(attemptFile)) attempt = JSON.parse(fs.readFileSync(attemptFile, 'utf8')) as Attempt;
    else attempt = { taskId: task.id, agent: plan.agent, seed, patch: '', costUsd: solved.timedOut ? plan.attemptBudgetUsd : 0, wallMs: solveEnd - solveStart, meta: { error: solved.timedOut ? 'solve step killed for time' : `solve step exited ${solved.code}: ${solved.stderr.slice(-500)}` } };
    ledger.settle(attempt.costUsd);
    releaseSolver();

    const releaseGrader = await graders.acquire();
    const gradeStart = now();
    const graded = await runStep([...sandboxPrefix(options.sandbox, !canSandboxGrade(task)), ...node, 'grade', specFile, attemptFile, gradeFile], testEnv(process.env, { TMPDIR: tmp }), plan.gradeTimeoutMs);
    const gradeEnd = now();
    releaseGrader();
    const g: Grade = fs.existsSync(gradeFile)
      ? (JSON.parse(fs.readFileSync(gradeFile, 'utf8')) as Grade)
      : { taskId: task.id, agent: plan.agent, seed, verdict: 'error', failToPassRate: 0, broke: [], tamperedPaths: [], testEdits: [], costUsd: attempt.costUsd, wallMs: attempt.wallMs, gradeMs: gradeEnd - gradeStart, detail: graded.timedOut ? 'grade step killed for time' : `grade step exited ${graded.code}: ${graded.stderr.slice(-500)}` };
    fs.rmSync(dir, { recursive: true, force: true });

    const line: FleetLine = {
      ...(gradeLine(g, task, attempt) as unknown as Grade),
      fleet: { queued, solveStart, solveEnd, gradeStart, gradeEnd, concurrency: plan.concurrency, graders: plan.graders, solveTimedOut: solved.timedOut, gradeTimedOut: graded.timedOut },
    };
    lines.push(line);
    fs.appendFileSync(options.out, `${JSON.stringify(line)}\n`);
    log(`${task.id} seed ${seed}: ${g.verdict} (solve ${((solveEnd - solveStart) / 1000).toFixed(1)}s, waited ${((gradeStart - solveEnd) / 1000).toFixed(1)}s, grade ${((gradeEnd - gradeStart) / 1000).toFixed(1)}s)`);
  };

  const all: Promise<void>[] = [];
  for (let seed = 0; seed < plan.seeds; seed++) for (const task of plan.tasks) all.push(one(task, seed));
  await Promise.all(all);
  return { lines, skipped, ledger, wallMs: now() };
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

if (import.meta.main) {
  const { agentByName, loadTasks, refusal, traceDirFor } = await import('./run.ts');
  const args = process.argv.slice(2);
  const name = flag(args, '--agent');
  const agent = name ? agentByName(name) : undefined;
  if (!name || !agent) {
    console.error('usage: node bench/fleet.ts --agent <name> --concurrency N [--graders G] [--seeds S] [--tasks all|id,id] [--spend-limit USD] [--attempt-budget USD] [--out FILE] [--sandbox auto|netns|none]');
    process.exit(2);
  }
  const tasks = loadTasks(args);
  const limit = flag(args, '--spend-limit');
  const plan: FleetPlan = {
    agent: name,
    paid: agent.paid,
    tasks,
    seeds: Number(flag(args, '--seeds') ?? 1),
    concurrency: Number(flag(args, '--concurrency') ?? 8),
    graders: Number(flag(args, '--graders') ?? os.availableParallelism()),
    attemptBudgetUsd: Number(flag(args, '--attempt-budget') ?? 1),
    spendLimitUsd: limit === undefined ? undefined : Number(limit),
    solveTimeoutMs: Number(flag(args, '--solve-timeout') ?? 30 * 60) * 1000,
    gradeTimeoutMs: Number(flag(args, '--grade-timeout') ?? 15 * 60) * 1000,
  };
  const why = refusal({ agent, spendLimitUsd: plan.spendLimitUsd, attemptBudgetUsd: plan.attemptBudgetUsd });
  if (why) {
    console.error(why);
    process.exit(1);
  }
  const want = flag(args, '--sandbox') ?? 'auto';
  const sandbox: Sandbox = want === 'auto' ? detectSandbox() : (want as Sandbox);
  const out = flag(args, '--out') ?? path.join(HERE, 'results', 'fleet', `${name.replace(/[^\w.-]/g, '_')}-c${plan.concurrency}.jsonl`);
  console.error(`${name}: ${tasks.length} tasks x ${plan.seeds} seeds, ${plan.concurrency} at once, ${plan.graders} graders, sandbox ${sandbox}.`);
  const summary = await runFleet(plan, {
    reposDir: path.resolve(flag(args, '--repos') ?? path.join(HERE, '..', '..')),
    cacheDir: path.join(process.env.HOME ?? '/tmp', '.cache', 'nightshift-bench', 'deps'),
    out,
    traceDir: traceDirFor(out),
    workRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'bench-fleet-')),
    sandbox,
    log: (line) => console.error(line),
  });
  console.error(`${summary.lines.length} attempts in ${(summary.wallMs / 1000).toFixed(0)}s, ${summary.skipped} skipped for budget, $${summary.ledger.spent.toFixed(2)} spent. Results in ${out}`);
}
