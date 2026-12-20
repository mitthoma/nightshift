import { expect, test } from 'vitest';
import { idleSummary, refusal, spentThisMonth, type Issue } from './pick.ts';
import { buildPrompt } from './prompt.ts';
import { lines } from './lib.ts';
import { addedLines, countEscapeHatches, countTodos, dependenciesAdded, duplicateBlocks, parseNumstat } from './ledger.ts';
import { blocked } from './guard.ts';
import { decideOutcome } from './record.ts';
import { issueComment, mergedCost, pullRequestBody, queueText, recordFromComment, scoreboard } from './render.ts';
import { classify, recordsFrom, replaceScoreboard, waiting } from './collect.ts';
import { fallbackRecord } from './publish.ts';
import type { LoggedRun, RunRecord } from './types.ts';

const issue = (over: Partial<Issue> = {}): Issue => ({
  number: 7,
  title: 'Add a thing',
  body: 'Add the thing, with a test that proves it works.',
  state: 'open',
  user: { login: 'mitthoma' },
  labels: [{ name: 'nightshift' }],
  ...over,
});

const record = (over: Partial<RunRecord> = {}): RunRecord => ({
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
    filesChanged: 3, linesAdded: 120, linesRemoved: 8, testLinesAdded: 40, dependenciesAdded: [],
    duplicateBlocksBefore: 2, duplicateBlocksAfter: 5, escapeHatchesAdded: 1, todosAdded: 0, largestFileLines: 210,
  },
  outcome: 'pr_opened',
  blockedPaths: [],
  pullRequest: 12,
  ...over,
});

// --- who may give an agent instructions --------------------------------------

test('an open, labeled issue written by the owner may be worked on', () => {
  expect(refusal(issue(), 'mitthoma')).toBe(null);
  expect(refusal(issue({ user: { login: 'MittHoma' } }), 'mitthoma')).toBe(null);
});

test('a labeled issue written by anyone else is refused', () => {
  expect(refusal(issue({ user: { login: 'stranger' } }), 'mitthoma') ?? '').toMatch(/not by the repository owner/);
  expect(refusal(issue({ user: null }), 'mitthoma') ?? '').toMatch(/unknown account/);
});

test('an unlabeled, closed or empty issue is refused, and so is a pull request', () => {
  expect(refusal(issue({ labels: [{ name: 'bug' }] }), 'mitthoma') ?? '').toMatch(/label/);
  expect(refusal(issue({ state: 'closed' }), 'mitthoma') ?? '').toMatch(/closed/);
  expect(refusal(issue({ body: 'do it' }), 'mitthoma') ?? '').toMatch(/no description/);
  expect(refusal(issue({ pull_request: {} }), 'mitthoma') ?? '').toMatch(/pull request/);
});

test('the spend cap counts only runs from the current month', () => {
  const runs = [
    { startedAt: '2026-11-30T23:00:00Z', agent: { costUsd: 40 } },
    { startedAt: '2026-12-01T01:00:00Z', agent: { costUsd: 1.5 } },
    { startedAt: '2026-12-05T01:00:00Z', agent: { costUsd: null } },
    { startedAt: '2026-12-05T02:00:00Z', agent: { costUsd: 2 } },
  ];
  expect(spentThisMonth(runs, new Date('2026-12-05T12:00:00Z'))).toBe(3.5);
});

test('a night with nothing to pick says why, in the job summary', () => {
  expect(idleSummary('mitthoma/grounded', [])).toBe('Nothing ran: no open issue in mitthoma/grounded is labeled `nightshift`. Label an issue you wrote to queue it.\n');
  const refused = idleSummary('mitthoma/grounded', [{ number: 4, why: 'it was written by stranger, not by the repository owner' }]);
  expect(refused).toMatch(/^Nothing ran: 1 issue is labeled `nightshift` in mitthoma\/grounded, and none may be worked on\./);
  expect(refused).toMatch(/- #4: it was written by stranger, not by the repository owner\./);
  expect(idleSummary('a/b', [{ number: 1, why: 'x' }, { number: 2, why: 'y' }])).toMatch(/2 issues are labeled/);
});

// --- the prompt ---------------------------------------------------------------

test('the prompt carries the issue, the checks and the no-commit rule', () => {
  const prompt = buildPrompt({ repo: 'a/b', number: 7, title: 'Add a thing', body: 'Details here.' }, lines('npm test\n\n npm run build \n'));
  expect(prompt).toMatch(/issue #7/);
  expect(prompt).toMatch(/<issue>\n# Add a thing\n\nDetails here\.\n<\/issue>/);
  expect(prompt).toMatch(/- npm test\n- npm run build/);
  expect(prompt).toMatch(/Do not commit/);
});

// --- the ledger ---------------------------------------------------------------

test('numstat lines are parsed, including binary files and paths with tabs', () => {
  expect(parseNumstat('10\t2\tsrc/a.ts\n-\t-\tlogo.png\n1\t0\todd\tname.ts\n')).toStrictEqual([
    { path: 'src/a.ts', added: 10, removed: 2 },
    { path: 'logo.png', added: 0, removed: 0 },
    { path: 'odd\tname.ts', added: 1, removed: 0 },
  ]);
});

test('only added lines are taken from a diff', () => {
  expect(addedLines('+++ b/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+  // TODO later\n context')).toStrictEqual(['new', '  // TODO later']);
});

test('escape hatches and todos are counted', () => {
  const lines = ['const x = y as any;', '// @ts-ignore', '/* eslint-disable */', 'function f(a: any) {}', 'const company = 1;', '// TODO fix', 'const todos = [];'];
  expect(countEscapeHatches(lines)).toBe(4);
  expect(countTodos(lines)).toBe(1);
});

test('new dependencies are listed, across both lists', () => {
  const before = JSON.stringify({ dependencies: { next: '1' }, devDependencies: { eslint: '8' } });
  const after = JSON.stringify({ dependencies: { next: '2', zod: '3' }, devDependencies: { eslint: '8', vitest: '1' } });
  expect(dependenciesAdded(before, after)).toStrictEqual(['vitest', 'zod']);
  expect(dependenciesAdded(null, after)).toStrictEqual(['eslint', 'next', 'vitest', 'zod']);
});

test('a block repeated in another file counts once, and unique code counts zero', () => {
  const block = ['const a = 1;', 'const b = 2;', 'const c = a + b;', 'console.log(c);', 'save(c);', 'done();'].join('\n');
  expect(duplicateBlocks(new Map([['a.ts', block]]))).toBe(0);
  expect(duplicateBlocks(new Map([['a.ts', block], ['b.ts', `import x from 'x';\n\n${block}\n}`]]))).toBe(1);
});

// --- the guard ----------------------------------------------------------------

test('protected paths are caught by folder prefix or exact name, and nothing else is', () => {
  const rules = ['.github/', 'AGENTS.md', 'data/latest.json', ''];
  expect(blocked(['.github/workflows/ci.yml', 'src/a.ts', 'AGENTS.md', 'data/latest.json', 'data/sites.json', 'docs/AGENTS.md'], rules)).toStrictEqual([
    '.github/workflows/ci.yml',
    'AGENTS.md',
    'data/latest.json',
  ]);
});

// --- outcomes -----------------------------------------------------------------

test('the outcome follows the worst thing that happened', () => {
  const ok = [{ name: 'npm test', ok: true, seconds: 1 }];
  const bad = [{ name: 'npm test', ok: false, seconds: 1 }];
  expect(decideOutcome({ agentFailed: true, changed: ['a'], blockedPaths: [], checks: ok })).toBe('agent_failed');
  expect(decideOutcome({ agentFailed: false, changed: [], blockedPaths: [], checks: ok })).toBe('no_change');
  expect(decideOutcome({ agentFailed: false, changed: ['a'], blockedPaths: ['a'], checks: ok })).toBe('blocked_paths');
  expect(decideOutcome({ agentFailed: false, changed: ['a'], blockedPaths: [], checks: bad })).toBe('pr_opened_checks_failed');
  expect(decideOutcome({ agentFailed: false, changed: ['a'], blockedPaths: [], checks: ok })).toBe('pr_opened');
});

test('a run with no record becomes a failed run, not a missing one', () => {
  const r = fallbackRecord({ repo: 'a/b', number: 3, title: 'T', trigger: 'schedule', startedAt: '2026-12-05T00:00:00Z', runUrl: 'u' });
  expect(r.outcome).toBe('agent_failed');
  expect(r.trigger).toBe('schedule');
  expect(r.agent.costUsd).toBe(null);
});

// --- what people read ---------------------------------------------------------

test('the pull request text closes the issue and shows cost, checks and ledger', () => {
  const body = pullRequestBody(record(), '## What changed\nA thing.');
  expect(body).toMatch(/^Closes #7/);
  expect(body).toMatch(/\$1\.23/);
  expect(body).toMatch(/`npm test` \| passed/);
  expect(body).toMatch(/2 before, 5 after \(\+3\)/);
  expect(body).toMatch(/Nobody has reviewed it yet/);
});

test('a run record survives the trip through an issue comment', () => {
  const comment = issueComment(record(), 'report', 'https://github.com/x/y/pull/12');
  expect(recordFromComment(comment)).toStrictEqual(record());
  expect(recordFromComment('just a normal comment')).toBe(null);
  expect(recordFromComment('<!-- nightshift:run {broken nightshift:run -->')).toBe(null);
});

test('run records are only trusted from the workflow account, and only for their own repo', () => {
  const real = issueComment(record(), 'r', null);
  const comments = [
    { user: { login: 'github-actions[bot]' }, body: real },
    { user: { login: 'stranger' }, body: real },
    { user: { login: 'github-actions[bot]' }, body: issueComment(record({ repo: 'someone/else' }), 'r', null) },
    { user: { login: 'github-actions[bot]' }, body: 'no record here' },
  ];
  expect(recordsFrom('mitthoma/pq-tracker', comments).length).toBe(1);
});

test('a merged pull request with only the agent commit is "as-is"; a human commit makes it "after fixes"', () => {
  const agent = { commit: { author: { name: 'nightshift' } } };
  const human = { commit: { author: { name: 'Mitchell Thomas' } } };
  expect(classify({ state: 'closed', merged_at: 'x' }, [agent])).toStrictEqual({ status: 'merged_as_is', humanCommits: 0 });
  expect(classify({ state: 'closed', merged_at: 'x' }, [agent, human])).toStrictEqual({ status: 'merged_after_fixes', humanCommits: 1 });
  expect(classify({ state: 'closed', merged_at: null }, [agent])).toStrictEqual({ status: 'rejected', humanCommits: 0 });
  expect(classify({ state: 'open', merged_at: null }, [agent])).toStrictEqual({ status: 'open', humanCommits: 0 });
  expect(classify(null, [])).toStrictEqual({ status: 'no_pull_request', humanCommits: 0 });
});

test('the scoreboard counts each result and totals the cost', () => {
  const logged = (status: LoggedRun['status'], cost: number | null): LoggedRun => ({ ...record({ agent: { ...record().agent, costUsd: cost } }), status, humanCommits: 0 });
  const table = scoreboard([logged('merged_as_is', 1), logged('merged_after_fixes', 2.5), logged('rejected', null), logged('open', 0.5)]);
  expect(table).toMatch(/\| 4 \| 1 \| 1 \| 1 \| 0 \| 1 \| \$4\.00 \|/);
  expect(table).toMatch(/Merged as-is: 1 of 3 decided runs\./);
  expect(scoreboard([])).toMatch(/No run has been decided yet\./);
});

test('cost per merged change charges every decided run to the ones that landed', () => {
  const logged = (status: LoggedRun['status'], cost: number | null): LoggedRun => ({ ...record({ agent: { ...record().agent, costUsd: cost } }), status, humanCommits: 0 });

  // Two merged, one rejected, one that opened nothing. The one still waiting is left out until it is decided.
  const runs = [logged('merged_as_is', 1), logged('merged_after_fixes', 2.5), logged('rejected', 0.75), logged('no_pull_request', 0.25), logged('open', 9)];
  expect(mergedCost(runs)).toStrictEqual({ decided: 4, merged: 2, spent: 4.5, perMerged: 2.25, unreported: 0 });
  expect(scoreboard(runs)).toMatch(/Cost per merged change: \$2\.25\. That is the \$4\.50 spent on 4 decided runs, divided by the 2 that were merged\./);

  // Money spent and nothing merged is said plainly, not divided by zero.
  const none = [logged('rejected', 0.4), logged('no_pull_request', 0.1)];
  expect(mergedCost(none).perMerged).toBe(null);
  expect(scoreboard(none)).toMatch(/Cost per merged change: none yet\. \$0\.50 spent on 2 decided runs and nothing merged\./);

  // A run with no reported cost is counted as a run, and the gap is stated.
  const gap = [logged('merged_as_is', 1), logged('merged_as_is', null)];
  expect(mergedCost(gap)).toStrictEqual({ decided: 2, merged: 2, spent: 1, perMerged: 0.5, unreported: 1 });
  expect(scoreboard(gap)).toMatch(/1 of those runs did not report a cost and counts as \$0\./);

  // Nothing decided: no line at all.
  expect(scoreboard([logged('open', 1)])).not.toMatch(/Cost per merged change/);
  expect(scoreboard([])).not.toMatch(/Cost per merged change/);
});

test('the scoreboard says what is queued, counting only issues an agent would take', () => {
  const labeled = [issue(), issue({ number: 8, user: { login: 'stranger' } }), issue({ number: 9, body: 'short' })];
  expect(waiting('mitthoma/pq-tracker', labeled)).toBe(1);
  expect(waiting('mitthoma/pq-tracker', [])).toBe(0);

  const idle = queueText([{ repo: 'mitthoma/pq-tracker', waiting: 0 }, { repo: 'mitthoma/grounded', waiting: 0 }], 'nightshift');
  expect(idle).toMatch(/^Queued: nothing\. No target has an open issue labeled `nightshift`/);
  expect(queueText([{ repo: 'mitthoma/pq-tracker', waiting: 2 }, { repo: 'mitthoma/grounded', waiting: 0 }, { repo: 'mitthoma/platform', waiting: 0 }], 'nightshift')).toBe('Queued: 2 in pq-tracker. Nothing in grounded, platform.');
  expect(queueText([], 'nightshift')).toBe('');
  expect(scoreboard([], idle)).toMatch(/\n\nQueued: nothing\./);
  expect(scoreboard([])).not.toMatch(/Queued/);
});

test('the scoreboard is swapped in between its markers and nowhere else', () => {
  const readme = 'intro\n<!-- scoreboard:start -->\nold\n<!-- scoreboard:end -->\noutro';
  expect(replaceScoreboard(readme, 'NEW')).toBe('intro\n<!-- scoreboard:start -->\nNEW\n<!-- scoreboard:end -->\noutro');
  expect(() => replaceScoreboard('no markers', 'NEW')).toThrow();
});

test('agent commits are signed with the Actions bot address, never one that names a GitHub account', async () => {
  const { COMMIT_EMAIL, COMMIT_NAME } = await import('./lib.ts');
  expect(COMMIT_NAME).toBe('nightshift');
  // "<id>+<login>@users.noreply.github.com" belongs to that one account.
  // "<word>@users.noreply.github.com" belongs to whoever has that username.
  expect(COMMIT_EMAIL).toMatch(/^\d+\+github-actions\[bot\]@users\.noreply\.github\.com$/);
});
