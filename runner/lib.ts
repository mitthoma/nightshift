// Small helpers shared by the runner scripts. No dependencies.

import fs from 'node:fs';
import type { RunRecord } from './types.ts';

export function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`Missing environment variable ${name}`);
  return value;
}

/**
 * Where the GitHub REST API lives. Actions sets GITHUB_API_URL on every runner
 * (https://api.github.com on github.com), and the end-to-end tests point it at
 * a local fake.
 */
export function apiBase(): string {
  return (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
}

/** Calls the GitHub REST API. Throws on any non-2xx answer. */
export async function github<T>(path: string, init: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const token = init.token ?? process.env.GH_TOKEN;
  const response = await fetch(`${apiBase()}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'nightshift',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (!response.ok) {
    throw new Error(`GitHub ${init.method ?? 'GET'} ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

/** Every page of a list endpoint. */
export async function githubAll<T>(path: string, token?: string): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await github<T[]>(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`, { token });
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

/** The non-blank lines of a multi-line setting, trimmed. Workflow inputs such as `checks` and `protected_paths` come in this shape. */
export function lines(text: string): string[] {
  return text.split('\n').map((l) => l.trim()).filter(Boolean);
}

export function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

export function writeJson(file: string, value: unknown): void {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

/** How a run was started, from the event name Actions gives (`github.event_name`). Anything but the schedule counts as by hand. */
export function triggerOf(eventName: string): RunRecord['trigger'] {
  return eventName === 'schedule' ? 'schedule' : 'manual';
}

/** Appends key=value lines to the file GitHub Actions reads step outputs from. */
export function setOutput(values: Record<string, string | number>): void {
  const file = process.env.GITHUB_OUTPUT;
  const lines = Object.entries(values).map(([k, v]) => `${k}=${String(v).replace(/[\r\n]+/g, ' ')}`);
  if (file) fs.appendFileSync(file, lines.join('\n') + '\n');
  else console.log(lines.join('\n'));
}

/** Appends markdown to the job summary, the page GitHub shows for a run. Does nothing outside Actions. */
export function summary(markdown: string): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) fs.appendFileSync(file, markdown);
}

/**
 * Who an agent's commits are signed as. The name is ours. The address is the
 * GitHub Actions bot's own, because that is what made the commit.
 *
 * Never use `<word>@users.noreply.github.com` here. GitHub reads that as the
 * account with that username, and credits whoever owns it with the commit.
 */
export const COMMIT_NAME = 'nightshift';
export const COMMIT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';

/** The label that queues an issue for an agent. pick.ts reads it, publish.ts removes it, collect.ts counts it. */
export const LABEL = 'nightshift';

/** The marker that wraps a run record inside an issue comment. */
export const RECORD_OPEN = '<!-- nightshift:run';
export const RECORD_CLOSE = 'nightshift:run -->';
