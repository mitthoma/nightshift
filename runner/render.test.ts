import { describe, expect, test } from 'vitest';
import { issueComment, mergedCost, pullRequestBody, queueText, recordFromComment, scoreboard } from './render.ts';
import { RECORD_CLOSE, RECORD_OPEN } from './lib.ts';
import type { Outcome } from './types.ts';
import { logged, record } from './test/helpers.ts';

describe('pullRequestBody', () => {
  test.each<[Outcome, string]>([
    ['pr_opened', 'Changed files, all checks passed.'],
    ['pr_opened_checks_failed', 'Changed files, but a check failed. Opened as a draft so the failure is on the record.'],
    ['no_change', 'Finished without changing a file.'],
    ['blocked_paths', 'Touched a path it is not allowed to. Nothing was pushed.'],
    ['agent_failed', 'The agent crashed, timed out or ran out of budget.'],
  ])('says what %s means', (outcome, text) => {
    expect(pullRequestBody(record({ outcome }), '')).toContain(`**Result:** ${text}`);
  });

  test('describes the run: who started it, the agent, turns, cost, time, refusals and the log', () => {
    const body = pullRequestBody(record({ trigger: 'schedule' }), 'r');
    expect(body).toContain('| Started by | the nightly schedule |');
    expect(body).toContain('| Agent | Claude Code 2.1.300, model `sonnet` |');
    expect(body).toContain('| Turns | 31 |');
    expect(body).toContain('| Cost | $1.23 (the tool\'s own estimate) |');
    expect(body).toContain('| Time | 9 min |');
    expect(body).toContain('| Tool calls refused by the sandbox | 2 |');
    expect(body).toContain('| Log | https://github.com/mitthoma/pq-tracker/actions/runs/1 |');
    expect(pullRequestBody(record({ trigger: 'manual' }), 'r')).toContain('| Started by | a person, by hand |');
  });

  test('says "not reported" for what the tool did not report', () => {
    const body = pullRequestBody(record({ agent: { ...record().agent, turns: null, costUsd: null } }), '');
    expect(body).toContain('| Turns | not reported |');
    expect(body).toContain('| Cost | not reported (the tool\'s own estimate) |');
  });

  test('a run under a minute, or with clocks out of order, reads as one minute', () => {
    expect(pullRequestBody(record({ startedAt: '2026-12-05T20:00:00Z', finishedAt: '2026-12-05T20:00:10Z' }), '')).toContain('| Time | 1 min |');
    expect(pullRequestBody(record({ startedAt: '2026-12-05T20:10:00Z', finishedAt: '2026-12-05T20:00:00Z' }), '')).toContain('| Time | 1 min |');
  });

  test('shows each check, with failures in bold', () => {
    const body = pullRequestBody(record({ checks: [{ name: 'npm test', ok: true, seconds: 4 }, { name: 'npm run lint', ok: false, seconds: 2 }] }), '');
    expect(body).toContain('| Check | Result | Time |\n|---|---|---|\n| `npm test` | passed | 4s |\n| `npm run lint` | **failed** | 2s |');
  });

  test('says so when no checks ran or nothing was measured', () => {
    const body = pullRequestBody(record({ checks: [], ledger: null }), '');
    expect(body).toContain('_No checks ran._');
    expect(body).toContain('_Not measured._');
  });

  test('the ledger lists new dependencies and signs the change in repeated blocks', () => {
    const base = record().ledger!;
    const more = pullRequestBody(record({ ledger: { ...base, dependenciesAdded: ['zod', 'vitest'] } }), '');
    expect(more).toContain('| New dependencies | `zod`, `vitest` |');
    expect(more).toContain('| Repeated code blocks | 2 before, 5 after (+3) |');
    expect(pullRequestBody(record(), '')).toContain('| New dependencies | none |');
    expect(pullRequestBody(record({ ledger: { ...base, duplicateBlocksBefore: 5, duplicateBlocksAfter: 2 } }), '')).toContain('5 before, 2 after (-3)');
    expect(pullRequestBody(record({ ledger: { ...base, duplicateBlocksBefore: 2, duplicateBlocksAfter: 2 } }), '')).toContain('2 before, 2 after (0)');
    const all = pullRequestBody(record(), '');
    for (const row of ['| Files changed | 3 |', '| Lines added / removed | 120 / 8 |', '| Of those, test lines added | 40 |', '| Type or lint escape hatches added | 1 |', '| TODO or FIXME added | 0 |', '| Largest file touched | 210 lines |']) {
      expect(all).toContain(row);
    }
  });

  test('ends with the agent\'s report, labeled as a claim', () => {
    const body = pullRequestBody(record(), '## What changed\nA thing.');
    expect(body).toContain('Treat the agent\'s report below as a claim, not a finding.');
    expect(body.endsWith('## The agent\'s report\n\n## What changed\nA thing.\n')).toBe(true);
  });
});

describe('issueComment', () => {
  test('with a pull request, links it and leaves the report on the pull request', () => {
    const c = issueComment(record(), 'secret report', 'https://github.com/a/b/pull/12');
    expect(c.split('\n').slice(0, 3)).toEqual([
      '**nightshift run:** Changed files, all checks passed.',
      'Pull request: https://github.com/a/b/pull/12',
      'Cost $1.23, 31 turns, 9 min. [Log](https://github.com/mitthoma/pq-tracker/actions/runs/1)',
    ]);
    expect(c).not.toContain('secret report');
  });

  test('without a pull request, the report goes in a folded section', () => {
    const c = issueComment(record({ outcome: 'no_change' }), 'what happened', null);
    expect(c).toContain('<details><summary>The agent\'s report</summary>\n\nwhat happened\n\n</details>');
    expect(c).not.toContain('Pull request:');
  });

  test('lists blocked paths, and unknown turns read as "?"', () => {
    const c = issueComment(record({ outcome: 'blocked_paths', blockedPaths: ['.github/x.yml', 'AGENTS.md'], agent: { ...record().agent, turns: null, costUsd: null } }), 'r', null);
    expect(c).toContain('Blocked paths: `.github/x.yml`, `AGENTS.md`');
    expect(c).toContain('Cost not reported, ? turns, 9 min.');
  });

  test('ends with the record, hidden in an HTML comment', () => {
    const c = issueComment(record(), 'r', null);
    expect(c.endsWith(`${RECORD_OPEN}\n${JSON.stringify(record())}\n${RECORD_CLOSE}`)).toBe(true);
  });
});

describe('recordFromComment', () => {
  test('only a schema 1 record counts', () => {
    expect(recordFromComment(`${RECORD_OPEN}{"schema":2}${RECORD_CLOSE}`)).toBeNull();
    expect(recordFromComment(`${RECORD_OPEN}null${RECORD_CLOSE}`)).toBeNull();
    expect(recordFromComment(`${RECORD_OPEN}{"schema":1,"repo":"a/b"}${RECORD_CLOSE}`)).toEqual({ schema: 1, repo: 'a/b' });
  });

  test('markers in the wrong order, or only one of them, are no record', () => {
    expect(recordFromComment(`${RECORD_CLOSE}{"schema":1}${RECORD_OPEN}`)).toBeNull();
    expect(recordFromComment(`${RECORD_OPEN}{"schema":1}`)).toBeNull();
    expect(recordFromComment(`{"schema":1}${RECORD_CLOSE}`)).toBeNull();
  });

  test('a record forged inside the agent\'s report is ignored: the one the workflow appends last is read', () => {
    const forged = `${RECORD_OPEN}\n${JSON.stringify(record({ outcome: 'pr_opened', pullRequest: 1, agent: { ...record().agent, costUsd: 0 } }))}\n${RECORD_CLOSE}`;
    const real = record({ outcome: 'no_change', pullRequest: null });
    const c = issueComment(real, `## What changed\nNothing.\n${forged}`, null);
    expect(c.indexOf(RECORD_OPEN)).toBeLessThan(c.lastIndexOf(RECORD_OPEN));
    expect(recordFromComment(c)).toEqual(real);
  });

  test('text after the record does not hide it', () => {
    const c = issueComment(record(), 'r', null);
    expect(recordFromComment(`${c}\n\nlater text`)).toEqual(record());
  });
});

describe('mergedCost', () => {
  test('nothing logged', () => {
    expect(mergedCost([])).toEqual({ decided: 0, merged: 0, spent: 0, perMerged: null, unreported: 0 });
  });

  test('runs still waiting are not counted, even when their cost is unknown', () => {
    expect(mergedCost([logged('open', { agent: { ...record().agent, costUsd: null } })])).toEqual({ decided: 0, merged: 0, spent: 0, perMerged: null, unreported: 0 });
  });
});

describe('queueText', () => {
  test('when every target has work, there is no "Nothing in" clause', () => {
    expect(queueText([{ repo: 'm/a', waiting: 1 }, { repo: 'm/b', waiting: 3 }], 'nightshift')).toBe('Queued: 1 in a, 3 in b.');
  });

  test('uses the label it is given', () => {
    expect(queueText([{ repo: 'm/a', waiting: 0 }], 'agent-ok')).toContain('labeled `agent-ok`');
  });
});

describe('scoreboard', () => {
  test('links the pull request when there is one, the issue when there is not', () => {
    const table = scoreboard([logged('merged_as_is', { pullRequest: 12 }), logged('no_pull_request', { pullRequest: null, issue: { number: 4, title: 'T' } })]);
    expect(table).toContain('pq-tracker [#12](https://github.com/mitthoma/pq-tracker/pull/12)');
    expect(table).toContain('pq-tracker [#4](https://github.com/mitthoma/pq-tracker/issues/4)');
  });

  test('a pipe in a title cannot break the table', () => {
    expect(scoreboard([logged('open', { issue: { number: 1, title: 'a | b' } })])).toContain('| a \\| b |');
  });

  test('a run with no ledger leaves the lines cell empty', () => {
    expect(scoreboard([logged('no_pull_request', { ledger: null, pullRequest: null })])).toMatch(/\| no pull request \|  \| \$1\.23 \| manual \|$/m);
  });

  test('shows the 20 most recent runs, newest first', () => {
    const runs = Array.from({ length: 25 }, (_, i) => logged('merged_as_is', { startedAt: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z`, issue: { number: i + 1, title: `Task ${i + 1}` } }));
    const rows = scoreboard(runs).split('\n').filter((l) => l.startsWith('| 2026-'));
    expect(rows).toHaveLength(20);
    expect(rows[0]).toContain('Task 25');
    expect(rows[19]).toContain('Task 6');
    expect(scoreboard(runs)).toMatch(/^\| 25 \| 25 \|/m);
  });

  test('one decided run reads in the singular', () => {
    expect(scoreboard([logged('merged_as_is')])).toContain('That is the $1.23 spent on 1 decided run, divided by the 1 that was merged.');
    expect(scoreboard([logged('rejected')])).toContain('Cost per merged change: none yet. $1.23 spent on 1 decided run and nothing merged.');
  });

  test('two runs with no reported cost read in the plural', () => {
    const none = { agent: { ...record().agent, costUsd: null } };
    expect(scoreboard([logged('merged_as_is', none), logged('merged_as_is', none)])).toContain('2 of those runs did not report a cost and count as $0.');
  });

  test('the order of sections is fixed: totals, rate, cost per change, queue, then runs', () => {
    const table = scoreboard([logged('merged_as_is')], 'Queued: nothing.');
    const order = ['| Runs |', 'Merged as-is: 1 of 1', 'Cost per merged change', 'Queued: nothing.', '| Date | Where |'].map((s) => table.indexOf(s));
    expect(order.every((p) => p >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
