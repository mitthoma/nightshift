// Everything a person reads: the pull request text, the comment on the issue,
// and the scoreboard in the README. Pure functions, so they can be tested.

import { RECORD_CLOSE, RECORD_OPEN } from './lib.ts';
import type { LoggedRun, RunRecord } from './types.ts';

const money = (n: number | null) => (n === null ? 'not reported' : `$${n.toFixed(2)}`);
const minutes = (r: RunRecord) => Math.max(1, Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 60000));

const OUTCOME_TEXT: Record<RunRecord['outcome'], string> = {
  pr_opened: 'Changed files, all checks passed.',
  pr_opened_checks_failed: 'Changed files, but a check failed. Opened as a draft so the failure is on the record.',
  no_change: 'Finished without changing a file.',
  blocked_paths: 'Touched a path it is not allowed to. Nothing was pushed.',
  agent_failed: 'The agent crashed, timed out or ran out of budget.',
};

function checksTable(record: RunRecord): string {
  if (record.checks.length === 0) return '_No checks ran._';
  return ['| Check | Result | Time |', '|---|---|---|', ...record.checks.map((c) => `| \`${c.name}\` | ${c.ok ? 'passed' : '**failed**'} | ${c.seconds}s |`)].join('\n');
}

function ledgerTable(record: RunRecord): string {
  const l = record.ledger;
  if (!l) return '_Not measured._';
  const dup = l.duplicateBlocksAfter - l.duplicateBlocksBefore;
  return [
    '| Measure | Value |',
    '|---|---|',
    `| Files changed | ${l.filesChanged} |`,
    `| Lines added / removed | ${l.linesAdded} / ${l.linesRemoved} |`,
    `| Of those, test lines added | ${l.testLinesAdded} |`,
    `| New dependencies | ${l.dependenciesAdded.length ? l.dependenciesAdded.map((d) => `\`${d}\``).join(', ') : 'none'} |`,
    `| Repeated code blocks | ${l.duplicateBlocksBefore} before, ${l.duplicateBlocksAfter} after (${dup > 0 ? '+' : ''}${dup}) |`,
    `| Type or lint escape hatches added | ${l.escapeHatchesAdded} |`,
    `| TODO or FIXME added | ${l.todosAdded} |`,
    `| Largest file touched | ${l.largestFileLines} lines |`,
  ].join('\n');
}

export function pullRequestBody(record: RunRecord, report: string): string {
  return `Closes #${record.issue.number}

This change was written by a coding agent, started by [nightshift](https://github.com/mitthoma/nightshift). Nobody has reviewed it yet. Treat the agent's report below as a claim, not a finding.

**Result:** ${OUTCOME_TEXT[record.outcome]}

## Checks, run after the agent finished

${checksTable(record)}

## Debt ledger

${ledgerTable(record)}

## The run

| | |
|---|---|
| Started by | ${record.trigger === 'schedule' ? 'the nightly schedule' : 'a person, by hand'} |
| Agent | Claude Code ${record.agent.version}, model \`${record.agent.model}\` |
| Turns | ${record.agent.turns ?? 'not reported'} |
| Cost | ${money(record.agent.costUsd)} (the tool's own estimate) |
| Time | ${minutes(record)} min |
| Tool calls refused by the sandbox | ${record.agent.deniedToolCalls} |
| Log | ${record.runUrl} |

## The agent's report

${report}
`;
}

export function issueComment(record: RunRecord, report: string, pullRequestUrl: string | null): string {
  const lines = [`**nightshift run:** ${OUTCOME_TEXT[record.outcome]}`];
  if (pullRequestUrl) lines.push(`Pull request: ${pullRequestUrl}`);
  if (record.blockedPaths.length) lines.push(`Blocked paths: ${record.blockedPaths.map((p) => `\`${p}\``).join(', ')}`);
  lines.push(`Cost ${money(record.agent.costUsd)}, ${record.agent.turns ?? '?'} turns, ${minutes(record)} min. [Log](${record.runUrl})`);
  if (!pullRequestUrl) lines.push('', '<details><summary>The agent\'s report</summary>', '', report, '', '</details>');
  // The record itself, for collect.ts. Hidden from readers, readable by a script.
  lines.push('', RECORD_OPEN, JSON.stringify(record), RECORD_CLOSE);
  return lines.join('\n');
}

/** Pulls the run record back out of a comment. Null if the comment holds none. */
export function recordFromComment(body: string): RunRecord | null {
  const start = body.indexOf(RECORD_OPEN);
  const end = body.indexOf(RECORD_CLOSE);
  if (start === -1 || end === -1 || end < start) return null;
  try {
    const record = JSON.parse(body.slice(start + RECORD_OPEN.length, end));
    return record?.schema === 1 ? record : null;
  } catch {
    return null;
  }
}

const STATUS_TEXT: Record<LoggedRun['status'], string> = {
  open: 'waiting for review',
  merged_as_is: 'merged as-is',
  merged_after_fixes: 'merged after fixes',
  rejected: 'rejected',
  no_pull_request: 'no pull request',
};

export function scoreboard(runs: LoggedRun[]): string {
  const count = (s: LoggedRun['status']) => runs.filter((r) => r.status === s).length;
  const cost = runs.reduce((n, r) => n + (r.agent.costUsd ?? 0), 0);
  const decided = count('merged_as_is') + count('merged_after_fixes') + count('rejected') + count('no_pull_request');
  const summary = [
    '| Runs | Merged as-is | Merged after fixes | Rejected | No pull request | Waiting for review | Total cost |',
    '|---|---|---|---|---|---|---|',
    `| ${runs.length} | ${count('merged_as_is')} | ${count('merged_after_fixes')} | ${count('rejected')} | ${count('no_pull_request')} | ${count('open')} | $${cost.toFixed(2)} |`,
  ];
  const rate = decided === 0 ? 'No run has been decided yet.' : `Merged as-is: ${count('merged_as_is')} of ${decided} decided runs.`;
  const recent = [...runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 20);
  const rows = recent.map((r) => {
    const where = r.pullRequest ? `[#${r.pullRequest}](https://github.com/${r.repo}/pull/${r.pullRequest})` : `[#${r.issue.number}](https://github.com/${r.repo}/issues/${r.issue.number})`;
    const net = r.ledger ? `+${r.ledger.linesAdded} / -${r.ledger.linesRemoved}` : '';
    return `| ${r.startedAt.slice(0, 10)} | ${r.repo.split('/')[1]} ${where} | ${r.issue.title.replace(/\|/g, '\\|')} | ${STATUS_TEXT[r.status]} | ${net} | ${money(r.agent.costUsd)} | ${r.trigger} |`;
  });
  return [
    ...summary,
    '',
    rate,
    '',
    '| Date | Where | Task | Result | Lines | Cost | Started |',
    '|---|---|---|---|---|---|---|',
    ...(rows.length ? rows : ['| | | No runs yet | | | | |']),
  ].join('\n');
}
