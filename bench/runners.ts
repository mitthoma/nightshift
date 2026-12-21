// Running a chosen set of test files under whatever runner the repo used at that commit,
// and reading the results back as test ids that stay the same across commits.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RunnerKind, TestReport, TestStatus } from './types.ts';

export const REPORTER = fileURLToPathSafe(new URL('./reporter.mjs', import.meta.url));

function fileURLToPathSafe(url: URL): string {
  return decodeURIComponent(url.pathname);
}

/** Which runner `npm test` used, judged from package.json. */
export function detectRunner(packageJson: string | undefined): RunnerKind | undefined {
  if (!packageJson) return undefined;
  let script = '';
  try {
    script = String((JSON.parse(packageJson) as { scripts?: Record<string, string> }).scripts?.test ?? '');
  } catch {
    return undefined;
  }
  if (/\bvitest\b/.test(script)) return 'vitest';
  if (/\bjest\b/.test(script)) return 'jest';
  if (/\bnode\b[^&|;]*--test\b/.test(script)) return 'node-test';
  return undefined;
}

/** Node flags from the test script (`--test-concurrency=1`, `--experimental-vm-modules`), minus the ones the grader sets itself. */
export function nodeFlags(packageJson: string | undefined): string[] {
  if (!packageJson) return [];
  const script = String((JSON.parse(packageJson) as { scripts?: Record<string, string> }).scripts?.test ?? '');
  const m = /\bnode\s+((?:--[\w-]+(?:=\S+)?\s*)+)/.exec(script);
  if (!m) return [];
  return m[1]
    .trim()
    .split(/\s+/)
    .filter((f) => f !== '--test' && !f.startsWith('--test-reporter') && !f.startsWith('--no-warnings'));
}

/** `vitest run --project x` keeps its project choice. */
export function vitestProject(packageJson: string | undefined): string | undefined {
  if (!packageJson) return undefined;
  const script = String((JSON.parse(packageJson) as { scripts?: Record<string, string> }).scripts?.test ?? '');
  return /--project[=\s]+(\S+)/.exec(script)?.[1];
}

export interface Invocation {
  command: string;
  args: string[];
  /** Where the runner writes its machine-readable results. */
  output: string;
}

export function invocation(kind: RunnerKind, files: string[], packageJson: string | undefined, outDir: string): Invocation {
  const output = path.join(outDir, kind === 'node-test' ? 'results.jsonl' : 'results.json');
  if (kind === 'node-test') {
    return {
      command: process.execPath,
      args: [...nodeFlags(packageJson), '--test', `--test-reporter=${REPORTER}`, `--test-reporter-destination=${output}`, ...files],
      output,
    };
  }
  if (kind === 'jest') {
    return {
      command: process.execPath,
      args: [...nodeFlags(packageJson), 'node_modules/jest/bin/jest.js', '--runInBand', '--json', `--outputFile=${output}`, '--runTestsByPath', ...files],
      output,
    };
  }
  const project = vitestProject(packageJson);
  return {
    command: process.execPath,
    args: ['node_modules/vitest/vitest.mjs', 'run', ...(project ? ['--project', project] : []), '--reporter=json', `--outputFile=${output}`, '--coverage.enabled=false', ...files],
    output,
  };
}

/** A test's id: the repo-relative file, then each suite and the test name, joined with " > ". */
export function testId(file: string, names: string[]): string {
  return [file, ...names].join(' > ');
}

function rel(root: string, file: string): string {
  const r = path.isAbsolute(file) ? path.relative(root, file) : file;
  return r.split(path.sep).join('/');
}

interface NodeLine {
  file: string;
  path: string[];
  status: TestStatus;
  kind: string;
  failureType: string | null;
}

/** Reads the reporter's lines. A file that failed before defining any test is reported as broken. */
export function parseNodeTest(root: string, text: string, files: string[]): Pick<TestReport, 'tests' | 'brokenFiles'> {
  const tests: Record<string, TestStatus> = {};
  const seenFiles = new Set<string>();
  const broken = new Set<string>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as NodeLine;
    const file = rel(root, row.file || '');
    if (row.kind === 'suite') continue;
    // When a file throws before it defines any test, node reports one failed "test" named after the file.
    if (row.path.length === 1 && file && (row.path[0] === row.file || rel(root, row.path[0]) === file)) {
      if (row.status === 'fail') broken.add(file);
      continue;
    }
    seenFiles.add(file);
    tests[testId(file, row.path)] = row.status;
  }
  for (const f of files) if (!seenFiles.has(f) && !broken.has(f)) broken.add(f);
  return { tests, brokenFiles: [...broken].sort() };
}

interface JestJson {
  testResults?: {
    name: string;
    status?: string;
    message?: string;
    assertionResults?: { ancestorTitles: string[]; title: string; status: string }[];
  }[];
}

/** Jest's `--json` and vitest's json reporter write the same shape. */
export function parseJestLike(root: string, text: string, files: string[]): Pick<TestReport, 'tests' | 'brokenFiles'> {
  const tests: Record<string, TestStatus> = {};
  const broken = new Set<string>();
  const seen = new Set<string>();
  let json: JestJson = {};
  try {
    json = JSON.parse(text) as JestJson;
  } catch {
    return { tests, brokenFiles: [...files].sort() };
  }
  for (const result of json.testResults ?? []) {
    const file = rel(root, result.name);
    const assertions = result.assertionResults ?? [];
    if (assertions.length === 0) {
      if (result.status === 'failed') broken.add(file);
      continue;
    }
    seen.add(file);
    for (const a of assertions) {
      const status: TestStatus = a.status === 'passed' ? 'pass' : a.status === 'failed' ? 'fail' : 'skip';
      tests[testId(file, [...a.ancestorTitles, a.title])] = status;
    }
  }
  for (const f of files) if (!seen.has(f)) broken.add(f);
  return { tests, brokenFiles: [...broken].sort() };
}

// What the tests see of this process's environment. Everything else (tokens, cloud keys, proxy
// settings, NODE_OPTIONS, the machine's git settings) stays out: the tests are the target repo's code,
// and an agent's patch is in them.
const PASSED_ENV = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'TZ', 'USER', 'SHELL', 'TERM'];

/** The environment a test run gets: a short allowlist from `from`, the runner's settings, then `extra`. Pure. */
export function testEnv(from: NodeJS.ProcessEnv, extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const name of PASSED_ENV) if (from[name] !== undefined) env[name] = from[name];
  // The machine's git settings (signing, hooks, identity) aren't the repo's, and tests that run git shouldn't see them.
  return { ...env, CI: '1', NODE_ENV: 'test', FORCE_COLOR: '0', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...extra };
}

export interface RunOptions {
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

/** Runs the files and reads the results. Never throws for a failing test; throws only if the runner could not be started. */
export function runTests(root: string, kind: RunnerKind, files: string[], packageJson: string | undefined, options: RunOptions = {}): TestReport {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-results-'));
  try {
    const inv = invocation(kind, files, packageJson, outDir);
    const started = Date.now();
    const result = spawnSync(inv.command, inv.args, {
      cwd: root,
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 10 * 60_000,
      maxBuffer: 64 * 1024 * 1024,
      env: testEnv(process.env, options.env),
    });
    if (result.error && (result.error as NodeJS.ErrnoException).code === 'ENOENT') throw result.error;
    const text = fs.existsSync(inv.output) ? fs.readFileSync(inv.output, 'utf8') : '';
    const parsed = kind === 'node-test' ? parseNodeTest(root, text, files) : parseJestLike(root, text, files);
    return { ...parsed, exitCode: result.status ?? -1, durationMs: Date.now() - started };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}
