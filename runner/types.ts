// Shapes shared by the runner scripts.

/** The fields of a GitHub issue that pick.ts and collect.ts read. */
export interface Issue {
  number: number;
  title: string;
  body: string | null;
  state: string;
  user: { login: string } | null;
  labels: Array<{ name: string } | string>;
  pull_request?: unknown;
}

// The shape of one run, as it is stored in log/runs.json and in the issue comment.

export type Outcome =
  | 'pr_opened' // the agent changed something and every check passed
  | 'pr_opened_checks_failed' // a draft pull request, opened so the failure is visible
  | 'no_change' // the agent finished without changing a file
  | 'blocked_paths' // the agent touched a path it is not allowed to; nothing was pushed
  | 'agent_failed'; // the agent crashed, timed out or ran out of budget

export interface Check {
  name: string;
  ok: boolean;
  seconds: number;
}

export interface Ledger {
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  testLinesAdded: number;
  dependenciesAdded: string[];
  /** Repeated 6-line blocks in source files, before and after the change. */
  duplicateBlocksBefore: number;
  duplicateBlocksAfter: number;
  /** Shortcuts that tend to become debt, counted in added lines only. */
  escapeHatchesAdded: number;
  todosAdded: number;
  largestFileLines: number;
}

export interface RunRecord {
  schema: 1;
  repo: string;
  issue: { number: number; title: string };
  trigger: 'manual' | 'schedule';
  startedAt: string;
  finishedAt: string;
  runUrl: string;
  agent: {
    tool: 'claude-code';
    version: string;
    model: string;
    turns: number | null;
    costUsd: number | null;
    failed: boolean;
    deniedToolCalls: number;
  };
  checks: Check[];
  ledger: Ledger | null;
  outcome: Outcome;
  blockedPaths: string[];
  pullRequest: number | null;
}

/** What collect.ts adds once it has looked at the pull request. */
export interface LoggedRun extends RunRecord {
  status: 'open' | 'merged_as_is' | 'merged_after_fixes' | 'rejected' | 'no_pull_request';
  humanCommits: number;
}
