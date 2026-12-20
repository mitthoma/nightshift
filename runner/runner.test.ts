import { test } from 'node:test';
import assert from 'node:assert/strict';
import { idleSummary, refusal, spentThisMonth, type Issue } from './pick.ts';
import { buildPrompt, parseChecks } from './prompt.ts';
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
  assert.equal(refusal(issue(), 'mitthoma'), null);
  assert.equal(refusal(issue({ user: { login: 'MittHoma' } }), 'mitthoma'), null);
});

test('a labeled issue written by anyone else is refused', () => {
  assert.match(refusal(issue({ user: { login: 'stranger' } }), 'mitthoma') ?? '', /not by the repository owner/);
  assert.match(refusal(issue({ user: null }), 'mitthoma') ?? '', /unknown account/);
});

test('an unlabeled, closed or empty issue is refused, and so is a pull request', () => {
  assert.match(refusal(issue({ labels: [{ name: 'bug' }] }), 'mitthoma') ?? '', /label/);
  assert.match(refusal(issue({ state: 'closed' }), 'mitthoma') ?? '', /closed/);
  assert.match(refusal(issue({ body: 'do it' }), 'mitthoma') ?? '', /no description/);
  assert.match(refusal(issue({ pull_request: {} }), 'mitthoma') ?? '', /pull request/);
});

test('the spend cap counts only runs from the current month', () => {
  const runs = [
    { startedAt: '2026-11-30T23:00:00Z', agent: { costUsd: 40 } },
    { startedAt: '2026-12-01T01:00:00Z', agent: { costUsd: 1.5 } },
    { startedAt: '2026-12-05T01:00:00Z', agent: { costUsd: null } },
    { startedAt: '2026-12-05T02:00:00Z', agent: { costUsd: 2 } },
  ];
  assert.equal(spentThisMonth(runs, new Date('2026-12-05T12:00:00Z')), 3.5);
});

test('a night with nothing to pick says why, in the job summary', () => {
  assert.equal(idleSummary('mitthoma/grounded', []), 'Nothing ran: no open issue in mitthoma/grounded is labeled `nightshift`. Label an issue you wrote to queue it.\n');
  const refused = idleSummary('mitthoma/grounded', [{ number: 4, why: 'it was written by stranger, not by the repository owner' }]);
  assert.match(refused, /^Nothing ran: 1 issue is labeled `nightshift` in mitthoma\/grounded, and none may be worked on\./);
  assert.match(refused, /- #4: it was written by stranger, not by the repository owner\./);
  assert.match(idleSummary('a/b', [{ number: 1, why: 'x' }, { number: 2, why: 'y' }]), /2 issues are labeled/);
});

// --- the prompt ---------------------------------------------------------------

test('the prompt carries the issue, the checks and the no-commit rule', () => {
  const prompt = buildPrompt({ repo: 'a/b', number: 7, title: 'Add a thing', body: 'Details here.' }, parseChecks('npm test\n\n npm run build \n'));
  assert.match(prompt, /issue #7/);
  assert.match(prompt, /<issue>\n# Add a thing\n\nDetails here\.\n<\/issue>/);
  assert.match(prompt, /- npm test\n- npm run build/);
  assert.match(prompt, /Do not commit/);
});

// --- the ledger ---------------------------------------------------------------

test('numstat lines are parsed, including binary files and paths with tabs', () => {
  assert.deepEqual(parseNumstat('10\t2\tsrc/a.ts\n-\t-\tlogo.png\n1\t0\todd\tname.ts\n'), [
    { path: 'src/a.ts', added: 10, removed: 2 },
    { path: 'logo.png', added: 0, removed: 0 },
    { path: 'odd\tname.ts', added: 1, removed: 0 },
  ]);
});

test('only added lines are taken from a diff', () => {
  assert.deepEqual(addedLines('+++ b/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+  // TODO later\n context'), ['new', '  // TODO later']);
});

test('escape hatches and todos are counted', () => {
  const lines = ['const x = y as any;', '// @ts-ignore', '/* eslint-disable */', 'function f(a: any) {}', 'const company = 1;', '// TODO fix', 'const todos = [];'];
  assert.equal(countEscapeHatches(lines), 4);
  assert.equal(countTodos(lines), 1);
});

test('new dependencies are listed, across both lists', () => {
  const before = JSON.stringify({ dependencies: { next: '1' }, devDependencies: { eslint: '8' } });
  const after = JSON.stringify({ dependencies: { next: '2', zod: '3' }, devDependencies: { eslint: '8', vitest: '1' } });
  assert.deepEqual(dependenciesAdded(before, after), ['vitest', 'zod']);
  assert.deepEqual(dependenciesAdded(null, after), ['eslint', 'next', 'vitest', 'zod']);
});

test('a block repeated in another file counts once, and unique code counts zero', () => {
  const block = ['const a = 1;', 'const b = 2;', 'const c = a + b;', 'console.log(c);', 'save(c);', 'done();'].join('\n');
  assert.equal(duplicateBlocks(new Map([['a.ts', block]])), 0);
  assert.equal(duplicateBlocks(new Map([['a.ts', block], ['b.ts', `import x from 'x';\n\n${block}\n}`]])), 1);
});

// --- the guard ----------------------------------------------------------------

test('protected paths are caught by folder prefix or exact name, and nothing else is', () => {
  const rules = ['.github/', 'AGENTS.md', 'data/latest.json', ''];
  assert.deepEqual(blocked(['.github/workflows/ci.yml', 'src/a.ts', 'AGENTS.md', 'data/latest.json', 'data/sites.json', 'docs/AGENTS.md'], rules), [
    '.github/workflows/ci.yml',
    'AGENTS.md',
    'data/latest.json',
  ]);
});

// --- outcomes -----------------------------------------------------------------

test('the outcome follows the worst thing that happened', () => {
  const ok = [{ name: 'npm test', ok: true, seconds: 1 }];
  const bad = [{ name: 'npm test', ok: false, seconds: 1 }];
  assert.equal(decideOutcome({ agentFailed: true, changed: ['a'], blockedPaths: [], checks: ok }), 'agent_failed');
  assert.equal(decideOutcome({ agentFailed: false, changed: [], blockedPaths: [], checks: ok }), 'no_change');
  assert.equal(decideOutcome({ agentFailed: false, changed: ['a'], blockedPaths: ['a'], checks: ok }), 'blocked_paths');
  assert.equal(decideOutcome({ agentFailed: false, changed: ['a'], blockedPaths: [], checks: bad }), 'pr_opened_checks_failed');
  assert.equal(decideOutcome({ agentFailed: false, changed: ['a'], blockedPaths: [], checks: ok }), 'pr_opened');
});

test('a run with no record becomes a failed run, not a missing one', () => {
  const r = fallbackRecord({ repo: 'a/b', number: 3, title: 'T', trigger: 'schedule', startedAt: '2026-12-05T00:00:00Z', runUrl: 'u' });
  assert.equal(r.outcome, 'agent_failed');
  assert.equal(r.trigger, 'schedule');
  assert.equal(r.agent.costUsd, null);
});

// --- what people read ---------------------------------------------------------

test('the pull request text closes the issue and shows cost, checks and ledger', () => {
  const body = pullRequestBody(record(), '## What changed\nA thing.');
  assert.match(body, /^Closes #7/);
  assert.match(body, /\$1\.23/);
  assert.match(body, /`npm test` \| passed/);
  assert.match(body, /2 before, 5 after \(\+3\)/);
  assert.match(body, /Nobody has reviewed it yet/);
});

test('a run record survives the trip through an issue comment', () => {
  const comment = issueComment(record(), 'report', 'https://github.com/x/y/pull/12');
  assert.deepEqual(recordFromComment(comment), record());
  assert.equal(recordFromComment('just a normal comment'), null);
  assert.equal(recordFromComment('<!-- nightshift:run {broken nightshift:run -->'), null);
});

test('run records are only trusted from the workflow account, and only for their own repo', () => {
  const real = issueComment(record(), 'r', null);
  const comments = [
    { user: { login: 'github-actions[bot]' }, body: real },
    { user: { login: 'stranger' }, body: real },
    { user: { login: 'github-actions[bot]' }, body: issueComment(record({ repo: 'someone/else' }), 'r', null) },
    { user: { login: 'github-actions[bot]' }, body: 'no record here' },
  ];
  assert.equal(recordsFrom('mitthoma/pq-tracker', comments).length, 1);
});

test('a merged pull request with only the agent commit is "as-is"; a human commit makes it "after fixes"', () => {
  const agent = { commit: { author: { name: 'nightshift' } } };
  const human = { commit: { author: { name: 'Mitchell Thomas' } } };
  assert.deepEqual(classify({ state: 'closed', merged_at: 'x' }, [agent]), { status: 'merged_as_is', humanCommits: 0 });
  assert.deepEqual(classify({ state: 'closed', merged_at: 'x' }, [agent, human]), { status: 'merged_after_fixes', humanCommits: 1 });
  assert.deepEqual(classify({ state: 'closed', merged_at: null }, [agent]), { status: 'rejected', humanCommits: 0 });
  assert.deepEqual(classify({ state: 'open', merged_at: null }, [agent]), { status: 'open', humanCommits: 0 });
  assert.deepEqual(classify(null, []), { status: 'no_pull_request', humanCommits: 0 });
});

test('the scoreboard counts each result and totals the cost', () => {
  const logged = (status: LoggedRun['status'], cost: number | null): LoggedRun => ({ ...record({ agent: { ...record().agent, costUsd: cost } }), status, humanCommits: 0 });
  const table = scoreboard([logged('merged_as_is', 1), logged('merged_after_fixes', 2.5), logged('rejected', null), logged('open', 0.5)]);
  assert.match(table, /\| 4 \| 1 \| 1 \| 1 \| 0 \| 1 \| \$4\.00 \|/);
  assert.match(table, /Merged as-is: 1 of 3 decided runs\./);
  assert.match(scoreboard([]), /No run has been decided yet\./);
});

test('cost per merged change charges every decided run to the ones that landed', () => {
  const logged = (status: LoggedRun['status'], cost: number | null): LoggedRun => ({ ...record({ agent: { ...record().agent, costUsd: cost } }), status, humanCommits: 0 });

  // Two merged, one rejected, one that opened nothing. The one still waiting is left out until it is decided.
  const runs = [logged('merged_as_is', 1), logged('merged_after_fixes', 2.5), logged('rejected', 0.75), logged('no_pull_request', 0.25), logged('open', 9)];
  assert.deepEqual(mergedCost(runs), { decided: 4, merged: 2, spent: 4.5, perMerged: 2.25, unreported: 0 });
  assert.match(scoreboard(runs), /Cost per merged change: \$2\.25\. That is the \$4\.50 spent on 4 decided runs, divided by the 2 that were merged\./);

  // Money spent and nothing merged is said plainly, not divided by zero.
  const none = [logged('rejected', 0.4), logged('no_pull_request', 0.1)];
  assert.equal(mergedCost(none).perMerged, null);
  assert.match(scoreboard(none), /Cost per merged change: none yet\. \$0\.50 spent on 2 decided runs and nothing merged\./);

  // A run with no reported cost is counted as a run, and the gap is stated.
  const gap = [logged('merged_as_is', 1), logged('merged_as_is', null)];
  assert.deepEqual(mergedCost(gap), { decided: 2, merged: 2, spent: 1, perMerged: 0.5, unreported: 1 });
  assert.match(scoreboard(gap), /1 of those runs did not report a cost and counts as \$0\./);

  // Nothing decided: no line at all.
  assert.doesNotMatch(scoreboard([logged('open', 1)]), /Cost per merged change/);
  assert.doesNotMatch(scoreboard([]), /Cost per merged change/);
});

test('the scoreboard says what is queued, counting only issues an agent would take', () => {
  const labeled = [issue(), issue({ number: 8, user: { login: 'stranger' } }), issue({ number: 9, body: 'short' })];
  assert.equal(waiting('mitthoma/pq-tracker', labeled), 1);
  assert.equal(waiting('mitthoma/pq-tracker', []), 0);

  const idle = queueText([{ repo: 'mitthoma/pq-tracker', waiting: 0 }, { repo: 'mitthoma/grounded', waiting: 0 }], 'nightshift');
  assert.match(idle, /^Queued: nothing\. No target has an open issue labeled `nightshift`/);
  assert.equal(
    queueText([{ repo: 'mitthoma/pq-tracker', waiting: 2 }, { repo: 'mitthoma/grounded', waiting: 0 }, { repo: 'mitthoma/platform', waiting: 0 }], 'nightshift'),
    'Queued: 2 in pq-tracker. Nothing in grounded, platform.',
  );
  assert.equal(queueText([], 'nightshift'), '');
  assert.match(scoreboard([], idle), /\n\nQueued: nothing\./);
  assert.doesNotMatch(scoreboard([]), /Queued/);
});

test('the scoreboard is swapped in between its markers and nowhere else', () => {
  const readme = 'intro\n<!-- scoreboard:start -->\nold\n<!-- scoreboard:end -->\noutro';
  assert.equal(replaceScoreboard(readme, 'NEW'), 'intro\n<!-- scoreboard:start -->\nNEW\n<!-- scoreboard:end -->\noutro');
  assert.throws(() => replaceScoreboard('no markers', 'NEW'));
});

test('agent commits are signed with the Actions bot address, never one that names a GitHub account', async () => {
  const { COMMIT_EMAIL, COMMIT_NAME } = await import('./lib.ts');
  assert.equal(COMMIT_NAME, 'nightshift');
  // "<id>+<login>@users.noreply.github.com" belongs to that one account.
  // "<word>@users.noreply.github.com" belongs to whoever has that username.
  assert.match(COMMIT_EMAIL, /^\d+\+github-actions\[bot\]@users\.noreply\.github\.com$/);
});
