// Validation: run each candidate's tests before and after the real fix, and keep it only if some
// test fails before and passes after. Those tests are what an answer must fix; the tests that pass
// on both sides are what it must not break. Tests that change result between identical runs are dropped.
//
//   node bench/validate.ts <repos-dir> <candidates.json>... [--install] [--runs 3] [--only id,id] [--out-dir DIR]
//                          [--exclude owner/repo:path,...]   test files that can't run here, left out of pass-to-pass
//                          [--resume]                        reuse results already in <out-dir>/progress.jsonl
//
// Writes tasks.json and validation.json to DIR (default bench/tasks).

import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.ts';
import { classify } from './paths.ts';
import { packageRoot } from './mine.ts';
import { runTests } from './runners.ts';
import { startServices } from './services.ts';
import type { Candidate, Rejection, Task, TestId, TestReport, TestStatus } from './types.ts';
import { bareImports, materialize, overlay, provideDeps, tempDir } from './workspace.ts';

export interface ValidateOptions {
  /** Install the snapshot's locked dependencies if no cached copy exists. Off unless asked for. */
  allowInstall: boolean;
  cacheDir: string;
  /** Identical runs of the fixed code. A test that does not give the same result every time is dropped. */
  runs: number;
  timeoutMs?: number;
  /** Test files to leave out of the pass-to-pass checks, as `repo:path`, because they can't run where validation runs. Hidden tests are never left out. */
  exclude?: string[];
}

/** Every test file the root package has at `sha`, Playwright suites left out. */
export function testFilesAt(repoDir: string, sha: string): string[] {
  const all = git(repoDir, ['ls-tree', '-r', '--name-only', sha]).split('\n').filter(Boolean);
  const set = new Set(all);
  return all.filter((p) => classify(p) === 'test' && packageRoot(p, (q) => set.has(q)) === '').sort();
}

/** One result per test across runs: the status if every run agreed, 'flaky' if not. A test missing from a run counts as failed. */
export function settle(reports: TestReport[]): Record<TestId, TestStatus | 'flaky'> {
  const ids = new Set(reports.flatMap((r) => Object.keys(r.tests)));
  const out: Record<TestId, TestStatus | 'flaky'> = {};
  for (const id of ids) {
    const seen = new Set(reports.map((r) => r.tests[id] ?? 'fail'));
    out[id] = seen.size === 1 ? [...seen][0] : 'flaky';
  }
  return out;
}

export function fileOf(id: TestId): string {
  return id.split(' > ')[0];
}

export interface Split {
  failToPass: TestId[];
  passToPass: TestId[];
  flaky: TestId[];
}

/**
 * Compares the two sides. `after` must come from the fixed code, `before` from the base code with the
 * hidden tests copied in. A test that is missing before (its file did not load) counts as failing before.
 */
export function split(before: Record<TestId, TestStatus | 'flaky'>, after: Record<TestId, TestStatus | 'flaky'>): Split {
  const failToPass: TestId[] = [];
  const passToPass: TestId[] = [];
  const flaky: TestId[] = [];
  for (const [id, a] of Object.entries(after)) {
    const b = before[id];
    if (a === 'flaky' || b === 'flaky') {
      flaky.push(id);
      continue;
    }
    if (a !== 'pass') continue;
    if (b === 'pass') passToPass.push(id);
    else if (b === undefined || b === 'fail') failToPass.push(id);
  }
  return { failToPass: failToPass.sort(), passToPass: passToPass.sort(), flaky: flaky.sort() };
}

/**
 * A changed test file that imports a new name does not load at all before the fix, so every test in it looks
 * like fail-to-pass, including old tests of old behaviour. A test that never ran before (its file did not load)
 * and that passed in the base commit's own copy of the file is moved to pass-to-pass: the answer must still keep
 * it passing, but it is not counted as new work. A test that ran and failed before stays fail-to-pass even if
 * the old copy passed, since then its assertions changed. If moving would leave nothing, nothing is moved:
 * making the file load at all is the task.
 */
export function carryOver(s: Split, before: Record<TestId, TestStatus | 'flaky'>, own: Record<TestId, TestStatus | 'flaky'>): Split {
  const carried = s.failToPass.filter((id) => before[id] === undefined && own[id] === 'pass');
  if (carried.length === 0 || carried.length === s.failToPass.length) return s;
  return {
    failToPass: s.failToPass.filter((id) => !carried.includes(id)),
    passToPass: [...s.passToPass, ...carried].sort(),
    flaky: s.flaky,
  };
}

/** A commit inside a pull request whose tests are exactly the pull request's is the same task with a weaker statement. */
export function dropDuplicates(tasks: Task[]): { kept: Task[]; dropped: Rejection[] } {
  const prKeys = new Set(tasks.filter((t) => t.kind === 'pull-request').map((t) => `${t.cluster}|${t.failToPass.join(',')}`));
  const kept: Task[] = [];
  const dropped: Rejection[] = [];
  for (const t of tasks) {
    if (t.kind === 'commit' && prKeys.has(`${t.cluster}|${t.failToPass.join(',')}`)) dropped.push({ id: t.id, reason: 'duplicate', detail: `Same tests as the pull request in ${t.cluster}.` });
    else kept.push(t);
  }
  return { kept, dropped };
}

/** Runs the files `runs` times in `dir` with the services the candidate needs. */
async function runSide(dir: string, candidate: Candidate, files: string[], runs: number, timeoutMs?: number): Promise<TestReport[]> {
  const services = await startServices(candidate.services);
  try {
    const pkg = fs.existsSync(path.join(dir, 'package.json')) ? fs.readFileSync(path.join(dir, 'package.json'), 'utf8') : undefined;
    const reports: TestReport[] = [];
    for (let i = 0; i < runs; i++) reports.push(runTests(dir, candidate.runner, files, pkg, { env: services.env, timeoutMs }));
    return reports;
  } finally {
    services.stop();
  }
}

export async function validate(repoDir: string, candidate: Candidate, options: ValidateOptions): Promise<Task | Rejection> {
  const work = tempDir(`bench-validate-${candidate.id}-`);
  try {
    const afterDir = path.join(work, 'after');
    const beforeDir = path.join(work, 'before');
    const ownDir = path.join(work, 'own');
    materialize(repoDir, candidate.fix, afterDir);
    materialize(repoDir, candidate.base, beforeDir);
    materialize(repoDir, candidate.base, ownDir);
    overlay(repoDir, candidate.fix, beforeDir, [...candidate.hiddenTests, ...candidate.testSupport]);

    // The hidden tests, plus every other test file that exists on both sides, so the answer can be checked for breakage.
    const atBase = new Set(testFilesAt(repoDir, candidate.base));
    const excluded = new Set((options.exclude ?? []).filter((e) => e.startsWith(`${candidate.repo}:`)).map((e) => e.slice(candidate.repo.length + 1)));
    const unrunnable = candidate.hiddenTests.filter((f) => excluded.has(f));
    if (unrunnable.length) return { id: candidate.id, reason: 'cannot-run-here', detail: `Hidden tests that can't run where validation ran: ${unrunnable.join(', ')}` };
    let files = testFilesAt(repoDir, candidate.fix).filter((f) => candidate.hiddenTests.includes(f) || (atBase.has(f) && !excluded.has(f)));

    for (const dir of [afterDir, beforeDir, ownDir]) {
      if (provideDeps(dir, files, candidate.runner, options.cacheDir, options.allowInstall)) continue;
      // Without the repo's packages, keep the hidden tests if they need none, and drop the other files that do.
      const hiddenNeed = candidate.runner !== 'node-test' || bareImports(dir, candidate.hiddenTests).length > 0;
      if (hiddenNeed) {
        return {
          id: candidate.id,
          reason: options.allowInstall ? 'install-failed' : 'needs-install',
          detail: options.allowInstall ? 'npm ci failed for this snapshot.' : `The hidden tests need npm packages (${bareImports(dir, candidate.hiddenTests).join(', ') || candidate.runner}), and installing them was not allowed for this run.`,
        };
      }
      files = files.filter((f) => candidate.hiddenTests.includes(f) || bareImports(dir, [f]).length === 0);
    }

    const afterReports = await runSide(afterDir, candidate, files, options.runs, options.timeoutMs);
    const beforeReports = await runSide(beforeDir, candidate, files, Math.max(2, Math.ceil(options.runs / 2)), options.timeoutMs);
    // The base commit with its own, older test files: which tests passed before anyone touched them.
    const ownReports = await runSide(ownDir, candidate, files.filter((f) => atBase.has(f)), 1, options.timeoutMs);
    const after = settle(afterReports);
    const before = settle(beforeReports);
    const own = settle(ownReports);

    const hiddenPassing = Object.entries(after).some(([id, s]) => s === 'pass' && candidate.hiddenTests.includes(fileOf(id)));
    if (!hiddenPassing) {
      const broken = afterReports[0].brokenFiles.filter((f) => candidate.hiddenTests.includes(f));
      return { id: candidate.id, reason: 'fix-does-not-pass', detail: broken.length ? `Hidden test files did not load after the fix: ${broken.join(', ')}` : 'No hidden test passes on the fixed code.' };
    }
    const { failToPass, passToPass, flaky } = carryOver(split(before, after), before, own);
    if (failToPass.length === 0) {
      return { id: candidate.id, reason: flaky.length ? 'flaky' : 'nothing-fails-before', detail: flaky.length ? `${flaky.length} tests changed result between runs.` : 'Every hidden test already passes before the fix.' };
    }
    const gradeFiles = [...new Set([...failToPass, ...passToPass].map(fileOf))].sort();
    return { ...candidate, failToPass, passToPass, gradeFiles, review: 'unreviewed' };
  } catch (error) {
    return { id: candidate.id, reason: 'error', detail: String((error as Error).message ?? error).slice(0, 500) };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const reposDir = args[0];
  const valued = new Set(['--runs', '--only', '--cache', '--out-dir', '--exclude']);
  const inputs = args.slice(1).filter((a, i, rest) => !a.startsWith('--') && !(i > 0 && valued.has(rest[i - 1])));
  if (!reposDir || inputs.length === 0) {
    console.error('usage: node bench/validate.ts <repos-dir> <candidates.json>... [--install] [--runs 3] [--only id,id]');
    process.exit(2);
  }
  const only = flag(args, '--only')?.split(',');
  const options: ValidateOptions = {
    allowInstall: args.includes('--install'),
    cacheDir: flag(args, '--cache') ?? path.join(process.env.HOME ?? '/tmp', '.cache', 'nightshift-bench', 'deps'),
    runs: Number(flag(args, '--runs') ?? 3),
    exclude: flag(args, '--exclude')?.split(','),
  };
  const outDir = flag(args, '--out-dir') ?? path.join(path.dirname(new URL(import.meta.url).pathname), 'tasks');
  fs.mkdirSync(outDir, { recursive: true });
  // Each result is kept as it comes, so a stopped run loses nothing: --resume reuses what's there.
  const progressFile = path.join(outDir, 'progress.jsonl');
  const done = new Map<string, Task | Rejection>();
  if (args.includes('--resume') && fs.existsSync(progressFile)) {
    for (const line of fs.readFileSync(progressFile, 'utf8').split('\n').filter(Boolean)) {
      const r = JSON.parse(line) as Task | Rejection;
      done.set(r.id, r);
    }
  } else fs.writeFileSync(progressFile, '');
  const tasks: Task[] = [];
  const rejections: Rejection[] = [];
  for (const file of inputs) {
    const mined = JSON.parse(fs.readFileSync(file, 'utf8')) as { candidates: Candidate[]; rejections: Rejection[] };
    rejections.push(...mined.rejections);
    for (const candidate of mined.candidates) {
      if (only && !only.includes(candidate.id)) continue;
      const repoDir = path.join(reposDir, candidate.repo.split('/').pop()!);
      const started = Date.now();
      const result = done.get(candidate.id) ?? (await validate(repoDir, candidate, options));
      if (!done.has(candidate.id)) fs.appendFileSync(progressFile, `${JSON.stringify(result)}\n`);
      const took = ((Date.now() - started) / 1000).toFixed(0);
      if ('reason' in result) {
        rejections.push(result);
        console.error(`  ${candidate.id}: ${result.reason} (${took}s) ${result.detail.slice(0, 120)}`);
      } else {
        tasks.push(result);
        console.error(`  ${candidate.id}: task, ${result.failToPass.length} fail-to-pass, ${result.passToPass.length} pass-to-pass (${took}s)`);
      }
    }
  }
  const { kept, dropped } = dropDuplicates(tasks);
  rejections.push(...dropped);
  tasks.length = 0;
  tasks.push(...kept);
  fs.writeFileSync(path.join(outDir, 'tasks.json'), `${JSON.stringify(tasks, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'validation.json'), `${JSON.stringify(rejections, null, 2)}\n`);
  console.error(`${tasks.length} tasks, ${rejections.length} left out`);
}
