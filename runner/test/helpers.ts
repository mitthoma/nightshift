// Shared by the unit tests. Nothing here talks to the network: fetch is
// replaced with a fake that answers from a table, and git runs against
// throwaway repositories in the system temp folder.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, vi } from 'vitest';
import type { Issue } from '../pick.ts';
import type { LoggedRun, RunRecord } from '../types.ts';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

/** A fresh folder, removed after the test. */
export function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightshift-test-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Moves into `dir` for the rest of the test. */
export function inDir(dir: string): void {
  const before = process.cwd();
  process.chdir(dir);
  cleanups.push(() => process.chdir(before));
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Writes files relative to `root`, making folders as needed. */
export function write(root: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

/** A git repository with one commit holding `files`, on branch main. */
export function repoWith(files: Record<string, string>, dir = tempDir()): string {
  git(dir, 'init', '--quiet', '-b', 'main');
  write(dir, files);
  git(dir, 'add', '-A');
  git(dir, 'commit', '--quiet', '-m', 'start');
  return dir;
}

export interface Reply {
  status?: number;
  json?: unknown;
  text?: string;
}

export interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

type Route = Reply | ((call: Call) => Reply);

/**
 * Replaces the global fetch with one that answers from `routes`, keyed by
 * "METHOD /path" (the query string is ignored; a route function can read it).
 * Anything not in the table gets GitHub's own 404 answer.
 */
export function fakeFetch(routes: Record<string, Route>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init.method ?? 'GET',
      url,
      headers: { ...((init.headers ?? {}) as Record<string, string>) },
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const route = routes[`${call.method} ${url.pathname}`];
    const reply = typeof route === 'function' ? route(call) : (route ?? { status: 404, json: { message: 'Not Found' } });
    const status = reply.status ?? 200;
    if (status === 204) return new Response(null, { status });
    return new Response(reply.text ?? JSON.stringify(reply.json ?? null), { status, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetch);
  return { fetch, calls, called: (method: string, pathname: string) => calls.filter((c) => c.method === method && c.url.pathname === pathname) };
}

export const issue = (over: Partial<Issue> = {}): Issue => ({
  number: 7,
  title: 'Add a thing',
  body: 'Add the thing, with a test that proves it works.',
  state: 'open',
  user: { login: 'mitthoma' },
  labels: [{ name: 'nightshift' }],
  ...over,
});

export const record = (over: Partial<RunRecord> = {}): RunRecord => ({
  schema: 1,
  repo: 'mitthoma/pq-tracker',
  issue: { number: 7, title: 'Add a thing' },
  trigger: 'manual',
  startedAt: '2026-12-05T20:00:00.000Z',
  finishedAt: '2026-12-05T20:09:00.000Z',
  runUrl: 'https://github.com/mitthoma/pq-tracker/actions/runs/1',
  agent: { tool: 'claude-code', version: '2.1.300', model: 'sonnet', turns: 31, costUsd: 1.2345, failed: false, deniedToolCalls: 2 },
  checks: [{ name: 'npm test', ok: true, seconds: 4 }],
  ledger: {
    filesChanged: 3,
    linesAdded: 120,
    linesRemoved: 8,
    testLinesAdded: 40,
    dependenciesAdded: [],
    duplicateBlocksBefore: 2,
    duplicateBlocksAfter: 5,
    escapeHatchesAdded: 1,
    todosAdded: 0,
    largestFileLines: 210,
  },
  outcome: 'pr_opened',
  blockedPaths: [],
  pullRequest: 12,
  ...over,
});

export const logged = (status: LoggedRun['status'], over: Partial<RunRecord> = {}): LoggedRun => ({ ...record(over), status, humanCommits: 0 });

export const readText = (file: string) => fs.readFileSync(file, 'utf8');
export const readJsonFile = <T>(file: string): T => JSON.parse(readText(file)) as T;
