// The only step that can write to the target repo. It has a GitHub token and
// no agent credential, and it never runs code the agent wrote: it applies the
// patch, checks which paths it touches, pushes a branch and opens a pull
// request for a person to review.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { COMMIT_EMAIL, COMMIT_NAME, env, github, lines, readJson, writeJson } from './lib.ts';
import { blocked } from './guard.ts';
import { LABEL } from './pick.ts';
import { issueComment, pullRequestBody } from './render.ts';
import type { RunRecord } from './types.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

/**
 * Every path a patch touches, both sides of a rename included. Asks git, not
 * the agent job: the patch is applied to a scratch index, never to the
 * working tree. `git apply --numstat` is not enough here, because it lists
 * only the new name of a renamed file, so moving a protected file away would
 * not count as touching it.
 */
export function touchedPaths(patchFile: string): string[] {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nightshift-index-'));
  const withIndex = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index') };
  const run = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', env: withIndex, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    run('read-tree', 'HEAD');
    run('apply', '--cached', path.resolve(patchFile));
    return run('diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD').split('\0').filter(Boolean);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** A record for the case where the agent job died before it could write one. */
export function fallbackRecord(input: { repo: string; number: number; title: string; trigger: string; startedAt: string; runUrl: string }): RunRecord {
  return {
    schema: 1,
    repo: input.repo,
    issue: { number: input.number, title: input.title },
    trigger: input.trigger === 'schedule' ? 'schedule' : 'manual',
    startedAt: input.startedAt,
    finishedAt: new Date().toISOString(),
    runUrl: input.runUrl,
    agent: { tool: 'claude-code', version: 'unknown', model: 'unknown', turns: null, costUsd: null, failed: true, deniedToolCalls: 0 },
    checks: [],
    ledger: null,
    outcome: 'agent_failed',
    blockedPaths: [],
    pullRequest: null,
  };
}

export async function main() {
  const repo = env('REPO');
  const dir = env('RUN_DIR');
  const number = Number(env('ISSUE_NUMBER'));
  const recordFile = path.join(dir, 'run.json');
  const patchFile = path.join(dir, 'change.patch');
  const reportFile = path.join(dir, 'report.md');

  const record: RunRecord = fs.existsSync(recordFile)
    ? readJson<RunRecord>(recordFile)
    : fallbackRecord({ repo, number, title: env('ISSUE_TITLE'), trigger: env('TRIGGER'), startedAt: env('STARTED_AT', new Date().toISOString()), runUrl: env('RUN_URL') });
  const report = fs.existsSync(reportFile) ? fs.readFileSync(reportFile, 'utf8') : '_The agent did not produce a report._';

  let pullRequestUrl: string | null = null;
  const hasPatch = fs.existsSync(patchFile) && fs.statSync(patchFile).size > 0;

  if (hasPatch && (record.outcome === 'pr_opened' || record.outcome === 'pr_opened_checks_failed' || record.outcome === 'blocked_paths')) {
    // Do not take the agent job's word for which paths changed. Ask git.
    const violations = blocked(touchedPaths(patchFile), lines(env('PROTECTED_PATHS', '')));

    if (violations.length > 0) {
      record.outcome = 'blocked_paths';
      record.blockedPaths = violations;
      console.log(`Refusing to push. Protected paths were changed: ${violations.join(', ')}`);
    } else {
      const branch = `agent/issue-${number}-${env('RUN_NUMBER')}`;
      git('checkout', '-b', branch);
      git('apply', '--index', patchFile);
      git(
        '-c', `user.name=${COMMIT_NAME}`, '-c', `user.email=${COMMIT_EMAIL}`,
        'commit', '--quiet', '-m',
        `${record.issue.title} (#${number})\n\nWritten by a coding agent run by nightshift. Not yet reviewed by a person.\nRun: ${record.runUrl}`,
      );
      git('push', '--quiet', 'origin', branch);

      const pr = await github<{ number: number; html_url: string }>(`/repos/${repo}/pulls`, {
        method: 'POST',
        body: {
          title: record.issue.title,
          head: branch,
          base: env('BASE_BRANCH'),
          body: pullRequestBody(record, report),
          draft: record.outcome === 'pr_opened_checks_failed',
        },
      });
      record.pullRequest = pr.number;
      pullRequestUrl = pr.html_url;
      console.log(`Opened ${pr.html_url}`);

      // A pull request opened with the workflow's own token does not start
      // other workflows. Start the target's CI on the branch by hand so the
      // change gets a second, independent set of checks.
      const ci = process.env.CI_WORKFLOW;
      if (ci) {
        await github(`/repos/${repo}/actions/workflows/${ci}/dispatches`, { method: 'POST', body: { ref: branch } }).catch((err) =>
          console.log(`Could not start ${ci} on ${branch}: ${err.message}`),
        );
      }
    }
  }

  // The record goes on the issue, written by the workflow's own account.
  // collect.ts trusts run records from that account and from nobody else.
  await github(`/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: { body: issueComment(record, report, pullRequestUrl) } });

  // The label means "queued". One attempt per labeling: a person has to put
  // it back for an agent to try again, so a failing task cannot loop.
  await github(`/repos/${repo}/issues/${number}/labels/${LABEL}`, { method: 'DELETE' }).catch(() => {});

  writeJson(recordFile, record);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### #${number}: ${record.outcome}\n\n${pullRequestUrl ?? 'No pull request.'}\n`);
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
