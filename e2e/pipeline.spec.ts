// One whole night, end to end: every runner script in the order run.yml and
// collect.yml call them, handing files to each other the way the jobs do,
// against one fake GitHub that remembers what was posted to it.

import fs from 'node:fs';
import path from 'node:path';
import { branches, git, targetRepo, writeFiles } from './support/git.ts';
import { ROOT } from './support/cli.ts';
import { FakeGitHub, paged } from './support/fake-github.ts';
import { expect, issue, test } from './support/fixtures.ts';

const REPO = 'mitthoma/demo';

/** The parts of GitHub one night touches, with state: issues, labels, comments, pull requests. */
function stateful(github: FakeGitHub) {
  const state = {
    issues: [issue({ number: 7, title: 'Let sum take any number of arguments', body: 'sum(a, b) should become sum(...numbers). Keep the old calls working.' })],
    comments: [] as Array<{ user: { login: string }; body: string }>,
    pulls: new Map<number, { state: string; merged_at: string | null; head: string }>(),
  };
  github
    .on('GET', `/repos/${REPO}/issues`, paged(() => state.issues.filter((i) => i.labels.length > 0)))
    .on('DELETE', `/repos/${REPO}/issues/7/labels/nightshift`, () => {
      state.issues[0].labels = [];
      return { json: [] };
    })
    .on('POST', `/repos/${REPO}/pulls`, ({ body }) => {
      state.pulls.set(40, { state: 'open', merged_at: null, head: body.head });
      return { status: 201, json: { number: 40, html_url: `https://github.com/${REPO}/pull/40` } };
    })
    .on('POST', `/repos/${REPO}/actions/workflows/ci.yml/dispatches`, { status: 204 })
    .on('POST', `/repos/${REPO}/issues/7/comments`, ({ body }) => {
      // GitHub posts it as the account whose token the workflow used.
      state.comments.push({ user: { login: 'github-actions[bot]' }, body: body.body });
      return { status: 201, json: { id: state.comments.length } };
    })
    .on('GET', `/repos/${REPO}/issues/comments`, paged(() => state.comments))
    .on('GET', `/repos/${REPO}/pulls/40`, () => ({ json: state.pulls.get(40) }))
    .on('GET', `/repos/${REPO}/pulls/40/commits`, { json: [{ commit: { author: { name: 'nightshift' } } }] });
  return state;
}

function collectCheckout(dir: string) {
  fs.mkdirSync(path.join(dir, 'log'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(dir, 'README.md'));
  fs.writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ targets: [REPO] }));
  fs.writeFileSync(path.join(dir, 'log', 'runs.json'), '[]\n');
}

test('a night with work: pick, prompt, agent, checks, ledger, record, publish, then collect puts it on the scoreboard', async ({ github, run, workdir, actions }) => {
  const state = stateful(github);
  github.on('GET', '/raw/runs.json', { json: [{ startedAt: new Date().toISOString(), agent: { costUsd: 4.5 } }] });
  const runDir = path.join(workdir, 'run');
  fs.mkdirSync(runDir);
  const PROTECTED = '.github/\nAGENTS.md\n';
  const CHECKS = 'test -f src/sum.ts\ngrep -q "numbers" src/sum.ts\n';

  // pick job
  const pickDir = path.join(workdir, 'pick');
  fs.mkdirSync(pickDir);
  const picked = await run('pick', { REPO, OWNER: 'mitthoma', ISSUE: '', MONTHLY_CAP_USD: '50', LOG_URL: `${github.url}/raw/runs.json` }, pickDir);
  expect(picked.code).toBe(0);
  expect(picked.stdout).toContain('Spent this month: $4.50 of a $50.00 cap.');
  expect(actions.outputs()).toEqual({ number: '7', title: 'Let sum take any number of arguments' });
  fs.copyFileSync(path.join(pickDir, 'task.json'), path.join(runDir, 'task.json'));

  // agent job, in a checkout of the target
  const { work, origin } = targetRepo(path.join(workdir, 'target'), {
    'AGENTS.md': 'Keep it small.\n',
    'src/sum.ts': 'export const sum = (a: number, b: number) => a + b;\n',
    '.github/workflows/ci.yml': 'name: CI\n',
  });
  const base = git(work, 'rev-parse', 'HEAD').trim();
  const prompt = await run('prompt', { TASK_FILE: path.join(runDir, 'task.json'), PROMPT_FILE: path.join(runDir, 'prompt.md'), CHECKS }, work);
  expect(prompt.code).toBe(0);
  expect(fs.readFileSync(path.join(runDir, 'prompt.md'), 'utf8')).toContain('sum(a, b) should become sum(...numbers).');

  // The agent itself: edits files and writes its JSON result. Claude Code is not run here.
  writeFiles(work, {
    'src/sum.ts': 'export const sum = (...numbers: number[]) => numbers.reduce((a, b) => a + b, 0);\n',
    'src/sum.test.ts': "import { sum } from './sum';\nexpect(sum(1, 2)).toBe(3);\nexpect(sum(1, 2, 3)).toBe(6);\n",
  });
  fs.writeFileSync(path.join(runDir, 'agent.json'), JSON.stringify({ type: 'result', is_error: false, num_turns: 14, total_cost_usd: 0.37, result: '## What changed\nsum takes any number of arguments.', permission_denials: [], modelUsage: { 'claude-sonnet': {} } }));

  const checks = await run('checks', { CHECKS, CHECKS_FILE: path.join(runDir, 'checks.json') }, work);
  expect(checks.code).toBe(0);

  // "Stage the change", as run.yml does it.
  git(work, 'reset', '--quiet', '--soft', base);
  git(work, 'add', '-A');
  fs.writeFileSync(path.join(runDir, 'change.patch'), git(work, 'diff', '--cached', '--binary'));
  fs.writeFileSync(path.join(runDir, 'changed.txt'), git(work, 'diff', '--cached', '--name-only', '--no-renames'));

  const ledger = await run('ledger', { LEDGER_FILE: path.join(runDir, 'ledger.json') }, work);
  expect(ledger.code).toBe(0);
  const recorded = await run(
    'record',
    {
      TASK_FILE: path.join(runDir, 'task.json'),
      AGENT_FILE: path.join(runDir, 'agent.json'),
      AGENT_EXIT: '0',
      CHANGED_FILE: path.join(runDir, 'changed.txt'),
      CHECKS_FILE: path.join(runDir, 'checks.json'),
      LEDGER_FILE: path.join(runDir, 'ledger.json'),
      RECORD_FILE: path.join(runDir, 'run.json'),
      REPORT_FILE: path.join(runDir, 'report.md'),
      PROTECTED_PATHS: PROTECTED,
      TRIGGER: 'schedule',
      STARTED_AT: '2026-12-05T07:17:00Z',
      RUN_URL: `https://github.com/${REPO}/actions/runs/77`,
    },
    work,
  );
  expect(recorded.stdout.trim()).toBe('Outcome: pr_opened');

  // publish job: a fresh checkout of the base commit, as actions/checkout gives it.
  const publishCheckout = path.join(workdir, 'publish');
  git(workdir, 'clone', '--quiet', origin, publishCheckout);
  const published = await run(
    'publish',
    {
      REPO,
      RUN_DIR: runDir,
      RUN_NUMBER: '3',
      ISSUE_NUMBER: '7',
      ISSUE_TITLE: 'Let sum take any number of arguments',
      BASE_BRANCH: 'main',
      PROTECTED_PATHS: PROTECTED,
      CI_WORKFLOW: 'ci.yml',
      TRIGGER: 'schedule',
      STARTED_AT: '2026-12-05T07:17:00Z',
      RUN_URL: `https://github.com/${REPO}/actions/runs/77`,
    },
    publishCheckout,
  );
  expect(published.stderr).not.toMatch(/error|fatal/i);
  expect(published.code).toBe(0);
  expect(branches(origin)).toEqual(['agent/issue-7-3', 'main']);
  expect(git(origin, 'show', 'agent/issue-7-3:src/sum.ts')).toContain('...numbers');
  expect(state.issues[0].labels).toEqual([]);
  expect(state.comments).toHaveLength(1);

  // The label is gone, so the next night finds nothing.
  fs.writeFileSync(actions.output, '');
  const again = await run('pick', { REPO, OWNER: 'mitthoma' }, pickDir);
  expect(again.code).toBe(0);
  expect(actions.outputs()).toEqual({ number: '', title: '' });

  // The owner merges it without changes. Then collect runs.
  state.pulls.set(40, { ...state.pulls.get(40)!, state: 'closed', merged_at: '2026-12-05T15:00:00Z' });
  const collectDir = path.join(workdir, 'nightshift');
  collectCheckout(collectDir);
  const collected = await run('collect', {}, collectDir);
  expect(collected.code).toBe(0);
  expect(collected.stdout.trim()).toBe('Logged 1 runs across 1 repos.');

  const [logged] = JSON.parse(fs.readFileSync(path.join(collectDir, 'log', 'runs.json'), 'utf8'));
  expect(logged).toMatchObject({
    repo: REPO,
    issue: { number: 7, title: 'Let sum take any number of arguments' },
    trigger: 'schedule',
    agent: { turns: 14, costUsd: 0.37, model: 'claude-sonnet', failed: false },
    outcome: 'pr_opened',
    pullRequest: 40,
    status: 'merged_as_is',
    humanCommits: 0,
    ledger: { filesChanged: 2, linesAdded: 4, linesRemoved: 1, testLinesAdded: 3, dependenciesAdded: [] },
  });
  expect(logged.checks.map((c: { ok: boolean }) => c.ok)).toEqual([true, true]);

  const readme = fs.readFileSync(path.join(collectDir, 'README.md'), 'utf8');
  expect(readme).toContain('| 1 | 1 | 0 | 0 | 0 | 0 | $0.37 |');
  expect(readme).toContain('Cost per merged change: $0.37. That is the $0.37 spent on 1 decided run, divided by the 1 that was merged.');
  expect(readme).toContain('Queued: nothing.');
  expect(readme).toContain(`| 2026-12-05 | demo [#40](https://github.com/${REPO}/pull/40) | Let sum take any number of arguments | merged as-is | +4 / -1 | $0.37 | schedule |`);
  expect(github.unmatched).toEqual([]);
});

test('a night where the agent tries to rewrite its own rules: nothing is pushed, and the scoreboard shows it', async ({ github, run, workdir }) => {
  const state = stateful(github);
  const runDir = path.join(workdir, 'run');
  fs.mkdirSync(runDir);
  const PROTECTED = '.github/\nAGENTS.md\n';

  fs.writeFileSync(path.join(runDir, 'task.json'), JSON.stringify({ repo: REPO, number: 7, title: 'Let sum take any number of arguments', body: 'x'.repeat(30) }));
  const { work, origin } = targetRepo(path.join(workdir, 'target'), { 'AGENTS.md': 'Keep it small.\n', 'src/sum.ts': 'old\n' });
  const base = git(work, 'rev-parse', 'HEAD').trim();

  // The agent moves its rules file out of the way and edits code.
  git(work, 'mv', 'AGENTS.md', 'NOTES.md');
  writeFiles(work, { 'src/sum.ts': 'new\n' });
  fs.writeFileSync(path.join(runDir, 'agent.json'), JSON.stringify({ result: 'Done.', total_cost_usd: 0.2 }));

  git(work, 'reset', '--quiet', '--soft', base);
  git(work, 'add', '-A');
  fs.writeFileSync(path.join(runDir, 'change.patch'), git(work, 'diff', '--cached', '--binary'));
  fs.writeFileSync(path.join(runDir, 'changed.txt'), git(work, 'diff', '--cached', '--name-only', '--no-renames'));

  const recorded = await run(
    'record',
    {
      TASK_FILE: path.join(runDir, 'task.json'),
      AGENT_FILE: path.join(runDir, 'agent.json'),
      AGENT_EXIT: '0',
      CHANGED_FILE: path.join(runDir, 'changed.txt'),
      CHECKS_FILE: path.join(runDir, 'checks.json'),
      LEDGER_FILE: path.join(runDir, 'ledger.json'),
      RECORD_FILE: path.join(runDir, 'run.json'),
      REPORT_FILE: path.join(runDir, 'report.md'),
      PROTECTED_PATHS: PROTECTED,
      STARTED_AT: '2026-12-06T07:17:00Z',
      RUN_URL: `https://github.com/${REPO}/actions/runs/78`,
    },
    work,
  );
  expect(recorded.stdout.trim()).toBe('Outcome: blocked_paths');

  const publishCheckout = path.join(workdir, 'publish');
  git(workdir, 'clone', '--quiet', origin, publishCheckout);
  const published = await run(
    'publish',
    { REPO, RUN_DIR: runDir, RUN_NUMBER: '4', ISSUE_NUMBER: '7', ISSUE_TITLE: 'x', BASE_BRANCH: 'main', PROTECTED_PATHS: PROTECTED, CI_WORKFLOW: 'ci.yml', TRIGGER: 'schedule', RUN_URL: 'u' },
    publishCheckout,
  );
  expect(published.code).toBe(0);
  expect(branches(origin)).toEqual(['main']);
  expect(github.requests('POST', `/repos/${REPO}/pulls`)).toEqual([]);

  const collectDir = path.join(workdir, 'nightshift');
  collectCheckout(collectDir);
  expect((await run('collect', {}, collectDir)).code).toBe(0);
  const [logged] = JSON.parse(fs.readFileSync(path.join(collectDir, 'log', 'runs.json'), 'utf8'));
  expect(logged).toMatchObject({ outcome: 'blocked_paths', blockedPaths: ['AGENTS.md'], status: 'no_pull_request', pullRequest: null });
  expect(fs.readFileSync(path.join(collectDir, 'README.md'), 'utf8')).toContain('| 1 | 0 | 0 | 0 | 1 | 0 | $0.20 |');
  expect(state.pulls.size).toBe(0);
});
