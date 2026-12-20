// Assembles the record of one run from what the agent job left behind.
// Runs in the agent job, after the checks, with no credentials.

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { env, lines, readJson, writeJson } from './lib.ts';
import { blocked } from './guard.ts';
import type { Check, Ledger, Outcome, RunRecord } from './types.ts';

/** The fields of Claude Code's `--output-format json` result that we use. */
interface AgentResult {
  is_error?: boolean;
  num_turns?: number;
  total_cost_usd?: number;
  result?: string;
  permission_denials?: unknown[];
  modelUsage?: Record<string, unknown>;
}

export function decideOutcome(input: { agentFailed: boolean; changed: string[]; blockedPaths: string[]; checks: Check[] }): Outcome {
  if (input.agentFailed) return 'agent_failed';
  if (input.changed.length === 0) return 'no_change';
  if (input.blockedPaths.length > 0) return 'blocked_paths';
  return input.checks.every((c) => c.ok) ? 'pr_opened' : 'pr_opened_checks_failed';
}

/** Reads the agent's JSON result. A missing or broken file means the agent failed. */
export function readAgentResult(file: string): AgentResult | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    // With --output-format json the result is one object. Tolerate an array of
    // messages too, and take the last "result" entry.
    if (Array.isArray(parsed)) return parsed.filter((m) => m?.type === 'result').pop() ?? null;
    return parsed;
  } catch {
    return null;
  }
}

export function main(): RunRecord {
  const task = readJson<{ repo: string; number: number; title: string }>(env('TASK_FILE'));
  const result = readAgentResult(env('AGENT_FILE'));
  const exitCode = Number(env('AGENT_EXIT', '1'));
  const agentFailed = !result || result.is_error === true || exitCode !== 0;

  const changed = fs.existsSync(env('CHANGED_FILE'))
    ? fs.readFileSync(env('CHANGED_FILE'), 'utf8').split('\n').filter(Boolean)
    : [];
  const checks = fs.existsSync(env('CHECKS_FILE')) ? readJson<Check[]>(env('CHECKS_FILE')) : [];
  const ledger = fs.existsSync(env('LEDGER_FILE')) ? readJson<Ledger>(env('LEDGER_FILE')) : null;
  const blockedPaths = blocked(changed, lines(env('PROTECTED_PATHS', '')));

  let version = 'unknown';
  try {
    version = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim();
  } catch {
    // The record is still worth writing without it.
  }

  const record: RunRecord = {
    schema: 1,
    repo: task.repo,
    issue: { number: task.number, title: task.title },
    trigger: env('TRIGGER', 'workflow_dispatch') === 'schedule' ? 'schedule' : 'manual',
    startedAt: env('STARTED_AT'),
    finishedAt: new Date().toISOString(),
    runUrl: env('RUN_URL'),
    agent: {
      tool: 'claude-code',
      version,
      model: env('MODEL', '') || Object.keys(result?.modelUsage ?? {})[0] || 'default',
      turns: result?.num_turns ?? null,
      costUsd: typeof result?.total_cost_usd === 'number' ? Math.round(result.total_cost_usd * 10000) / 10000 : null,
      failed: agentFailed,
      deniedToolCalls: result?.permission_denials?.length ?? 0,
    },
    checks,
    ledger,
    outcome: decideOutcome({ agentFailed, changed, blockedPaths, checks }),
    blockedPaths,
    pullRequest: null,
  };

  writeJson(env('RECORD_FILE'), record);
  fs.writeFileSync(env('REPORT_FILE'), (result?.result ?? '').trim() || '_The agent did not produce a report._');
  console.log(`Outcome: ${record.outcome}`);
  return record;
}

if (import.meta.main) main();
