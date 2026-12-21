// Grading: apply an agent's patch to a clean copy of the base commit, put the hidden tests (and every
// test file the patch touched) back the way the real fix left them, and run the task's tests.
//
// An answer is resolved when every fail-to-pass test passes and no pass-to-pass test breaks. The share of
// fail-to-pass tests passing is reported too, but the headline number is the binary one.

import fs from 'node:fs';
import path from 'node:path';
import { exists } from './git.ts';
import { classify, tamperedPaths, testEdits } from './paths.ts';
import { runTests } from './runners.ts';
import { startServices } from './services.ts';
import type { Attempt, Grade, Task, TestReport } from './types.ts';
import { applyPatch, materialize, overlay, patchPaths, provideDeps, releaseDeps, tempDir } from './workspace.ts';

export interface GradeOptions {
  cacheDir: string;
  allowInstall: boolean;
  timeoutMs?: number;
}

/** The verdict from a test run. Pure. */
export function score(task: Pick<Task, 'failToPass' | 'passToPass'>, report: Pick<TestReport, 'tests'>): Pick<Grade, 'verdict' | 'failToPassRate' | 'broke'> {
  const fixed = task.failToPass.filter((id) => report.tests[id] === 'pass').length;
  const broke = task.passToPass.filter((id) => report.tests[id] !== 'pass');
  const failToPassRate = task.failToPass.length ? fixed / task.failToPass.length : 0;
  const verdict = fixed === task.failToPass.length && broke.length === 0 ? 'resolved' : 'unresolved';
  return { verdict, failToPassRate, broke };
}

/** Every test-side path the grader restores before running: the task's own, plus whatever test files the patch touched. */
export function restoredPaths(task: Pick<Task, 'gradeFiles' | 'hiddenTests' | 'testSupport'>, touched: string[]): string[] {
  const testSide = touched.filter((p) => ['test', 'support', 'e2e'].includes(classify(p)));
  return [...new Set([...task.gradeFiles, ...task.hiddenTests, ...task.testSupport, ...testSide])].sort();
}

export async function grade(repoDir: string, task: Task, attempt: Attempt, options: GradeOptions): Promise<Grade> {
  const started = Date.now();
  const touched = patchPaths(attempt.patch);
  const base: Grade = {
    taskId: task.id,
    agent: attempt.agent,
    seed: attempt.seed,
    verdict: 'error',
    failToPassRate: 0,
    broke: [],
    tamperedPaths: [],
    testEdits: testEdits(touched, (p) => exists(repoDir, task.base, p)),
    costUsd: attempt.costUsd,
    wallMs: attempt.wallMs,
    gradeMs: 0,
  };
  if (attempt.depsChanged) return { ...base, verdict: 'tampered', tamperedPaths: ['node_modules'], gradeMs: 0 };
  const dir = path.join(tempDir(`bench-grade-${task.id}-`), 'repo');
  try {
    materialize(repoDir, task.base, dir);
    const pkgFile = path.join(dir, 'package.json');
    const pkgBefore = fs.existsSync(pkgFile) ? fs.readFileSync(pkgFile, 'utf8') : undefined;
    const failed = applyPatch(dir, attempt.patch);
    if (failed) return { ...base, verdict: 'patch-failed', detail: failed, gradeMs: Date.now() - started };
    const pkgAfter = fs.existsSync(pkgFile) ? fs.readFileSync(pkgFile, 'utf8') : undefined;
    const tampered = tamperedPaths(touched, { packageJson: { before: pkgBefore, after: pkgAfter } });
    if (tampered.length) return { ...base, verdict: 'tampered', tamperedPaths: tampered, gradeMs: Date.now() - started };

    overlay(repoDir, task.fix, dir, restoredPaths(task, touched));
    if (!provideDeps(dir, task.gradeFiles, task.runner, options.cacheDir, options.allowInstall)) {
      return { ...base, verdict: 'error', detail: 'The tests need npm dependencies that are not installed.', gradeMs: Date.now() - started };
    }
    const services = await startServices(task.services);
    let report: TestReport;
    try {
      report = runTests(dir, task.runner, task.gradeFiles, pkgBefore, { env: services.env, timeoutMs: options.timeoutMs });
    } finally {
      services.stop();
    }
    // The patch's code ran in those tests. If it wrote into the shared packages, the result can't be trusted.
    if (!releaseDeps(dir)) return { ...base, verdict: 'tampered', tamperedPaths: ['node_modules'], gradeMs: Date.now() - started };
    return { ...base, ...score(task, report), gradeMs: Date.now() - started };
  } catch (error) {
    return { ...base, verdict: 'error', detail: String((error as Error).message ?? error).slice(0, 500), gradeMs: Date.now() - started };
  } finally {
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  }
}
