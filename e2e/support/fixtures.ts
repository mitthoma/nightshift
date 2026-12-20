import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as base } from '@playwright/test';
import { ActionsFiles, runScript, type Result } from './cli.ts';
import { FakeGitHub } from './fake-github.ts';

export interface Fixtures {
  /** A fake GitHub API on a local port, fresh for each test. */
  github: FakeGitHub;
  /** An empty folder for the test, removed afterwards. */
  workdir: string;
  /** The step output and job summary files. */
  actions: ActionsFiles;
  /** Runs `runner/<script>.ts` against the fake GitHub, with the token a workflow would pass. */
  run: (script: string, env: Record<string, string | undefined>, cwd?: string) => Promise<Result>;
}

export const test = base.extend<Fixtures>({
  github: async ({}, use) => {
    const github = new FakeGitHub();
    await github.start();
    await use(github);
    await github.stop();
  },
  workdir: async ({}, use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightshift-e2e-'));
    await use(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  },
  actions: async ({ workdir }, use) => {
    await use(new ActionsFiles(workdir));
  },
  run: async ({ github, workdir, actions }, use) => {
    await use((script, env, cwd = workdir) =>
      runScript(script, { cwd, env: { GITHUB_API_URL: github.url, GH_TOKEN: 'e2e-token', ...actions.env(), ...env } }),
    );
  },
});

export { expect } from '@playwright/test';

/** A run record comment exactly as the publish job posts it, built by hand so the tests do not lean on the code under test. */
export function recordComment(record: object, before = '**nightshift run:** Finished.'): string {
  return `${before}\n\n<!-- nightshift:run\n${JSON.stringify(record)}\nnightshift:run -->`;
}

export function runRecord(over: Record<string, unknown> = {}) {
  return {
    schema: 1,
    repo: 'mitthoma/demo',
    issue: { number: 7, title: 'Add a thing' },
    trigger: 'schedule',
    startedAt: '2026-12-05T06:17:00Z',
    finishedAt: '2026-12-05T06:26:00Z',
    runUrl: 'https://github.com/mitthoma/demo/actions/runs/1',
    agent: { tool: 'claude-code', version: '2.1.400', model: 'sonnet', turns: 20, costUsd: 0.5, failed: false, deniedToolCalls: 0 },
    checks: [{ name: 'npm test', ok: true, seconds: 3 }],
    ledger: { filesChanged: 2, linesAdded: 30, linesRemoved: 4, testLinesAdded: 12, dependenciesAdded: [], duplicateBlocksBefore: 0, duplicateBlocksAfter: 0, escapeHatchesAdded: 0, todosAdded: 0, largestFileLines: 80 },
    outcome: 'pr_opened',
    blockedPaths: [],
    pullRequest: 12,
    ...over,
  };
}

export const issue = (over: Record<string, unknown> = {}) => ({
  number: 7,
  title: 'Add a thing',
  body: 'Add the thing, with a test that proves it works.',
  state: 'open',
  user: { login: 'mitthoma' },
  labels: [{ name: 'nightshift' }],
  ...over,
});
