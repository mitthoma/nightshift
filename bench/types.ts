// The shapes the benchmark passes around. Types only.

/** How a repo runs its tests at a given commit. */
export type RunnerKind = 'node-test' | 'jest' | 'vitest';

/** Something a task's tests need besides node_modules. */
export type Service = 'postgres';

/** Where a task's problem statement came from, best first. */
export type StatementSource = 'issue' | 'pull-request' | 'commit';

/** How big the real change was. A proxy for difficulty, not a measure of human time. */
export interface Size {
  /** Lines added plus removed outside test files. */
  sourceLines: number;
  /** Non-test files the fix touched. */
  sourceFiles: number;
  /** Test files the fix added or changed. */
  testFiles: number;
  /** S, M, L or XL, from `sourceLines`. */
  bucket: 'S' | 'M' | 'L' | 'XL';
}

/** One export the hidden tests import that does not exist before the fix. Told to the agent, so a right answer with a different name is not failed. */
export interface InterfaceHint {
  module: string;
  name: string;
  /** The declaration line from the real fix, e.g. `export function reasonFor(error: string): string`. */
  declaration: string;
}

/** A change from history that might become a task. Nothing has been run yet. */
export interface Candidate {
  id: string;
  repo: string;
  /** The commit the agent starts from. */
  base: string;
  /** The commit whose tests grade the answer. */
  fix: string;
  /** Pull request number, if the change came in through one. */
  pr?: number;
  /** Issue the pull request closed, if any. */
  issue?: number;
  /**
   * Tasks in the same cluster share one underlying change: a pull request and the commits inside it.
   * They are not independent, so intervals resample clusters, not tasks.
   */
  cluster: string;
  kind: 'pull-request' | 'commit';
  title: string;
  statement: string;
  statementSource: StatementSource;
  /** Test files at `fix` that the agent never sees. Paths from the repo root. */
  hiddenTests: string[];
  /** Other test-side files the fix changed (fixtures, helpers). Restored with the hidden tests. */
  testSupport: string[];
  /** Files the fix changed that are not tests. The oracle agent applies exactly these. */
  sourcePaths: string[];
  interface: InterfaceHint[];
  size: Size;
  /** When the fix landed, ISO 8601. Used for the training-cutoff check. */
  landedAt: string;
  runner: RunnerKind;
  services: Service[];
}

/** A test, named so that the same test has the same id at every commit. */
export type TestId = string;

export type TestStatus = 'pass' | 'fail' | 'skip';

/** What one run of some test files found. A file that failed to load has every test it should have had marked as failed by the caller. */
export interface TestReport {
  tests: Record<TestId, TestStatus>;
  /** Files that crashed before reporting any test (an import error, usually). */
  brokenFiles: string[];
  exitCode: number;
  durationMs: number;
}

/** A candidate that passed validation. This is what lives in `bench/tasks/tasks.json`. */
export interface Task extends Candidate {
  /** Fail before the fix (or do not exist), pass after it. The answer must make all of these pass. */
  failToPass: TestId[];
  /**
   * Pass before and after. The answer must not break any of these. This includes old tests in a changed test
   * file that only failed before because the new version of the file imports a name that did not exist yet.
   */
  passToPass: TestId[];
  /** Test files the grader runs: the hidden ones plus the files holding `passToPass`. */
  gradeFiles: string[];
  /** Hand review. `unreviewed` until someone reads the statement against the tests. */
  review: 'unreviewed' | 'ok' | 'underspecified' | 'dropped';
  /** Set at run time, never stored: the statement came from rewrites.json. */
  rewritten?: boolean;
  reviewNote?: string;
}

/** Why a candidate did not become a task. */
export interface Rejection {
  id: string;
  reason:
    | 'no-hidden-tests'
    | 'no-runner'
    | 'runner-changed'
    | 'new-dependency'
    | 'needs-install'
    | 'install-failed'
    | 'cannot-run-here'
    | 'fix-does-not-pass'
    | 'nothing-fails-before'
    | 'flaky'
    | 'duplicate'
    | 'too-large'
    | 'error';
  detail: string;
}

/** What an agent produced for one task. */
export interface Attempt {
  taskId: string;
  agent: string;
  seed: number;
  /** A unified diff against the base commit, as `git diff` writes it. Empty if the agent changed nothing. */
  patch: string;
  costUsd: number;
  wallMs: number;
  /** Anything the adapter wants kept: turns, tokens, the exit reason. */
  meta: Record<string, unknown>;
  /** True when the agent changed the installed packages it was lent. Graded as tampered. */
  depsChanged?: boolean;
}

export type Verdict = 'resolved' | 'unresolved' | 'tampered' | 'patch-failed' | 'error';

export interface Grade {
  taskId: string;
  agent: string;
  seed: number;
  verdict: Verdict;
  /** Share of failToPass tests that pass, 0 to 1. Reported next to the verdict, never instead of it. */
  failToPassRate: number;
  /** passToPass tests the answer broke. */
  broke: TestId[];
  /** Paths the patch touched that it was not allowed to. Set only when `verdict` is `tampered`. */
  tamperedPaths: string[];
  /** Test files that existed before and that the patch changed. Put back before grading, so not a failure; counted to see how often agents do it. */
  testEdits: string[];
  costUsd: number;
  wallMs: number;
  gradeMs: number;
  detail?: string;
  /** True when the agent saw a hand-written statement from rewrites.json instead of the mined one. */
  rewritten?: boolean;
}

/** A hand-written statement for a task, kept apart from the mined one so the two can be compared. */
export interface Rewrite {
  title: string;
  body: string;
  /** What was wrong with the mined statement. */
  why: string;
}
