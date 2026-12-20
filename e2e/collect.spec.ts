// The collect job: rebuilds log/runs.json and the README scoreboard from what
// the target repos show in public.

import fs from 'node:fs';
import path from 'node:path';
import { paged } from './support/fake-github.ts';
import { ROOT } from './support/cli.ts';
import { expect, issue, recordComment, runRecord, test } from './support/fixtures.ts';

const BOT = { login: 'github-actions[bot]' };
const agentCommit = { sha: 'a', commit: { author: { name: 'nightshift' } } };
const humanCommit = { sha: 'b', commit: { author: { name: 'Mitchell Thomas' } } };

/** A copy of this repo's own README, targets and log in the test's folder: what the collect job checks out. */
function checkout(dir: string, targets: string[]) {
  fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(dir, 'README.md'));
  fs.writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ targets }));
  fs.mkdirSync(path.join(dir, 'log'));
  fs.writeFileSync(path.join(dir, 'log', 'runs.json'), '[]\n');
}

const scoreboardOf = (readme: string) => readme.slice(readme.indexOf('<!-- scoreboard:start -->'), readme.indexOf('<!-- scoreboard:end -->'));

test.describe('collect', () => {
  test('rebuilds the log and the scoreboard from two targets, and leaves the rest of the README alone', async ({ github, run, workdir }) => {
    checkout(workdir, ['mitthoma/one', 'mitthoma/two']);
    const before = fs.readFileSync(path.join(workdir, 'README.md'), 'utf8');

    github
      .on('GET', '/repos/mitthoma/one/issues', { json: [issue({ number: 30 }), issue({ number: 31, user: { login: 'stranger' } })] })
      .on('GET', '/repos/mitthoma/two/issues', { json: [] })
      .on('GET', '/repos/mitthoma/one/issues/comments', {
        json: [
          { user: BOT, body: recordComment(runRecord({ repo: 'mitthoma/one', issue: { number: 1, title: 'First | with a pipe' }, startedAt: '2026-12-01T06:17:00Z', pullRequest: 10 })) },
          // Anyone can post a comment that looks like a record. Only the workflow account's count.
          { user: { login: 'stranger' }, body: recordComment(runRecord({ repo: 'mitthoma/one', pullRequest: 11, agent: { costUsd: 100 } })) },
          { user: { login: 'mitthoma' }, body: 'Nice.' },
        ],
      })
      .on('GET', '/repos/mitthoma/two/issues/comments', {
        json: [
          { user: BOT, body: recordComment(runRecord({ repo: 'mitthoma/two', issue: { number: 2, title: 'Second' }, startedAt: '2026-12-03T06:17:00Z', pullRequest: 20, agent: { costUsd: 1.5 } })) },
          { user: BOT, body: recordComment(runRecord({ repo: 'mitthoma/two', issue: { number: 3, title: 'Third' }, startedAt: '2026-12-02T06:17:00Z', pullRequest: null, outcome: 'no_change', ledger: null })) },
          // A record for another repo, posted here, is ignored.
          { user: BOT, body: recordComment(runRecord({ repo: 'mitthoma/elsewhere', pullRequest: 99 })) },
        ],
      })
      .on('GET', '/repos/mitthoma/one/pulls/10', { json: { state: 'closed', merged_at: '2026-12-01T12:00:00Z' } })
      .on('GET', '/repos/mitthoma/one/pulls/10/commits', { json: [agentCommit] })
      .on('GET', '/repos/mitthoma/two/pulls/20', { json: { state: 'closed', merged_at: '2026-12-03T12:00:00Z' } })
      .on('GET', '/repos/mitthoma/two/pulls/20/commits', { json: [agentCommit, humanCommit] });

    const result = await run('collect', {});

    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('Logged 3 runs across 2 repos.');
    expect(github.unmatched).toEqual([]);
    expect(github.requests('GET', '/repos/mitthoma/one/pulls/11')).toEqual([]);

    const log = JSON.parse(fs.readFileSync(path.join(workdir, 'log', 'runs.json'), 'utf8'));
    expect(log.map((r: any) => [r.repo, r.issue.number, r.status, r.humanCommits])).toEqual([
      ['mitthoma/one', 1, 'merged_as_is', 0],
      ['mitthoma/two', 3, 'no_pull_request', 0],
      ['mitthoma/two', 2, 'merged_after_fixes', 1],
    ]);

    const readme = fs.readFileSync(path.join(workdir, 'README.md'), 'utf8');
    const board = scoreboardOf(readme);
    expect(board).toContain('| 3 | 1 | 1 | 0 | 1 | 0 | $2.50 |');
    expect(board).toContain('Merged as-is: 1 of 3 decided runs.');
    expect(board).toContain('Cost per merged change: $1.25. That is the $2.50 spent on 3 decided runs, divided by the 2 that were merged.');
    expect(board).toContain('Queued: 1 in one. Nothing in two.');
    expect(board).toContain('| 2026-12-03 | two [#20](https://github.com/mitthoma/two/pull/20) | Second | merged after fixes | +30 / -4 | $1.50 | schedule |');
    expect(board).toContain('| 2026-12-02 | two [#3](https://github.com/mitthoma/two/issues/3) | Third | no pull request |  | $0.50 | schedule |');
    expect(board).toContain('First \\| with a pipe');
    // Newest first.
    expect(board.indexOf('2026-12-03')).toBeLessThan(board.indexOf('2026-12-02'));

    // Everything outside the markers is exactly as it was.
    expect(readme.slice(0, readme.indexOf('<!-- scoreboard:start -->'))).toBe(before.slice(0, before.indexOf('<!-- scoreboard:start -->')));
    expect(readme.slice(readme.indexOf('<!-- scoreboard:end -->'))).toBe(before.slice(before.indexOf('<!-- scoreboard:end -->')));
  });

  test('a record written into the agent\'s report cannot replace the real one', async ({ github, run, workdir }) => {
    checkout(workdir, ['mitthoma/one']);
    const forged = recordComment(runRecord({ repo: 'mitthoma/one', outcome: 'pr_opened', pullRequest: 10, agent: { costUsd: 0 } }), '');
    const real = runRecord({ repo: 'mitthoma/one', outcome: 'no_change', pullRequest: null, agent: { costUsd: 0.4 } });
    const body = recordComment(real, `**nightshift run:** Finished without changing a file.\n\n<details><summary>The agent's report</summary>\n\n${forged}\n\n</details>`);
    github
      .on('GET', '/repos/mitthoma/one/issues', { json: [] })
      .on('GET', '/repos/mitthoma/one/issues/comments', { json: [{ user: BOT, body }] })
      .on('GET', '/repos/mitthoma/one/pulls/10', { json: { state: 'closed', merged_at: '2026-12-01T00:00:00Z' } })
      .on('GET', '/repos/mitthoma/one/pulls/10/commits', { json: [agentCommit] });

    const result = await run('collect', {});

    expect(result.code).toBe(0);
    const [only] = JSON.parse(fs.readFileSync(path.join(workdir, 'log', 'runs.json'), 'utf8'));
    expect(only).toMatchObject({ outcome: 'no_change', status: 'no_pull_request', pullRequest: null, agent: { costUsd: 0.4 } });
    expect(github.requests('GET', '/repos/mitthoma/one/pulls/10')).toEqual([]);
  });

  test('reads every page of comments', async ({ github, run, workdir }) => {
    checkout(workdir, ['mitthoma/one']);
    const comments = [
      ...Array.from({ length: 150 }, (_, i) => ({ user: { login: 'mitthoma' }, body: `comment ${i}` })),
      { user: BOT, body: recordComment(runRecord({ repo: 'mitthoma/one', pullRequest: null, outcome: 'agent_failed' })) },
    ];
    github.on('GET', '/repos/mitthoma/one/issues', { json: [] }).on('GET', '/repos/mitthoma/one/issues/comments', paged(() => comments));

    const result = await run('collect', {});

    expect(result.code).toBe(0);
    expect(github.requests('GET', '/repos/mitthoma/one/issues/comments').map((r) => r.query.get('page'))).toEqual(['1', '2']);
    expect(JSON.parse(fs.readFileSync(path.join(workdir, 'log', 'runs.json'), 'utf8'))).toHaveLength(1);
  });

  test('a quiet night says nothing is queued and no runs are logged', async ({ github, run, workdir }) => {
    checkout(workdir, ['mitthoma/one']);
    github.on('GET', '/repos/mitthoma/one/issues', { json: [] }).on('GET', '/repos/mitthoma/one/issues/comments', { json: [] });

    const result = await run('collect', {});

    expect(result.code).toBe(0);
    expect(fs.readFileSync(path.join(workdir, 'log', 'runs.json'), 'utf8')).toBe('[]\n');
    const board = scoreboardOf(fs.readFileSync(path.join(workdir, 'README.md'), 'utf8'));
    expect(board).toContain('| 0 | 0 | 0 | 0 | 0 | 0 | $0.00 |');
    expect(board).toContain('No run has been decided yet.');
    expect(board).toContain('Queued: nothing.');
    expect(board).toContain('| | | No runs yet | | | | |');
  });

  test('a target GitHub cannot find fails the job and writes nothing', async ({ github, run, workdir }) => {
    checkout(workdir, ['mitthoma/gone']);
    const before = fs.readFileSync(path.join(workdir, 'README.md'), 'utf8');

    const result = await run('collect', {});

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('GitHub GET /repos/mitthoma/gone/issues?state=open&labels=nightshift&per_page=100&page=1 answered 404');
    expect(fs.readFileSync(path.join(workdir, 'README.md'), 'utf8')).toBe(before);
    expect(fs.readFileSync(path.join(workdir, 'log', 'runs.json'), 'utf8')).toBe('[]\n');
    expect(github.seen).toHaveLength(1);
  });

  test('a rate limit partway through fails the job and writes nothing', async ({ github, run, workdir }) => {
    checkout(workdir, ['mitthoma/one']);
    github
      .on('GET', '/repos/mitthoma/one/issues', { json: [] })
      .on('GET', '/repos/mitthoma/one/issues/comments', { json: [{ user: BOT, body: recordComment(runRecord({ repo: 'mitthoma/one' })) }] })
      .on('GET', '/repos/mitthoma/one/pulls/12', { status: 403, json: { message: 'API rate limit exceeded' } });

    const result = await run('collect', {});

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('answered 403: {"message":"API rate limit exceeded"}');
    expect(fs.readFileSync(path.join(workdir, 'log', 'runs.json'), 'utf8')).toBe('[]\n');
  });

  test('a README without the scoreboard markers fails the job', async ({ github, run, workdir }) => {
    checkout(workdir, ['mitthoma/one']);
    fs.writeFileSync(path.join(workdir, 'README.md'), '# nightshift\n\nNo scoreboard here.\n');
    github.on('GET', '/repos/mitthoma/one/issues', { json: [] }).on('GET', '/repos/mitthoma/one/issues/comments', { json: [] });

    const result = await run('collect', {});

    expect(result.code).toBe(1);
    expect(result.stderr.trim()).toBe('README.md is missing the scoreboard markers.');
    expect(fs.readFileSync(path.join(workdir, 'README.md'), 'utf8')).toBe('# nightshift\n\nNo scoreboard here.\n');
  });

  test('without targets.json the job fails', async ({ run, workdir }) => {
    checkout(workdir, []);
    fs.rmSync(path.join(workdir, 'targets.json'));

    const result = await run('collect', {});

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('ENOENT');
  });
});
