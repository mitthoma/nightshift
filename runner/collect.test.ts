import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { classify, main, recordsFrom, replaceScoreboard, waiting } from './collect.ts';
import { issueComment } from './render.ts';
import type { LoggedRun } from './types.ts';
import { fakeFetch, inDir, issue, readJsonFile, readText, record, tempDir, write } from './test/helpers.ts';

const bot = { login: 'github-actions[bot]' };
const agentCommit = { commit: { author: { name: 'nightshift' } } };

describe('classify', () => {
  test('a commit with no author counts as a person stepping in', () => {
    expect(classify({ state: 'closed', merged_at: '2026-12-01' }, [agentCommit, { commit: { author: null } }])).toEqual({ status: 'merged_after_fixes', humanCommits: 1 });
  });

  test('human commits are counted on pull requests that were not merged too', () => {
    const human = { commit: { author: { name: 'Mitchell Thomas' } } };
    expect(classify({ state: 'open', merged_at: null }, [agentCommit, human, human])).toEqual({ status: 'open', humanCommits: 2 });
    expect(classify({ state: 'closed', merged_at: null }, [human])).toEqual({ status: 'rejected', humanCommits: 1 });
  });

  test('a merged pull request with no commits listed is as-is', () => {
    expect(classify({ state: 'closed', merged_at: 'x' }, [])).toEqual({ status: 'merged_as_is', humanCommits: 0 });
  });
});

describe('recordsFrom', () => {
  test('skips comments with no author, no body, or a record of another schema', () => {
    const real = issueComment(record(), 'r', null);
    const otherSchema = issueComment({ ...record(), schema: 2 as 1 }, 'r', null);
    const found = recordsFrom('mitthoma/pq-tracker', [
      { user: null, body: real },
      { user: bot, body: null },
      { user: bot, body: '' },
      { user: bot, body: otherSchema },
      { user: bot, body: real },
    ]);
    expect(found).toEqual([record()]);
  });

  test('a bot with a similar name is not the workflow account', () => {
    const real = issueComment(record(), 'r', null);
    expect(recordsFrom('mitthoma/pq-tracker', [{ user: { login: 'github-actions' }, body: real }])).toEqual([]);
    expect(recordsFrom('mitthoma/pq-tracker', [{ user: { login: 'GitHub-Actions[bot]' }, body: real }])).toEqual([]);
  });

  test('keeps the order the comments came in', () => {
    const a = record({ issue: { number: 1, title: 'A' } });
    const b = record({ issue: { number: 2, title: 'B' } });
    expect(recordsFrom('mitthoma/pq-tracker', [{ user: bot, body: issueComment(b, '', null) }, { user: bot, body: issueComment(a, '', null) }]).map((r) => r.issue.number)).toEqual([2, 1]);
  });
});

describe('waiting', () => {
  test('trusts the owner named in the repository, and nobody else', () => {
    expect(waiting('someone/repo', [issue({ user: { login: 'someone' } }), issue({ user: { login: 'mitthoma' } })])).toBe(1);
  });

  test('closed issues and pull requests in the list are not waiting', () => {
    expect(waiting('mitthoma/x', [issue({ state: 'closed' }), issue({ pull_request: {} }), issue()])).toBe(1);
  });
});

describe('replaceScoreboard', () => {
  test('throws when only one marker is there', () => {
    expect(() => replaceScoreboard('<!-- scoreboard:start -->\nold', 'NEW')).toThrow('README.md is missing the scoreboard markers.');
    expect(() => replaceScoreboard('old\n<!-- scoreboard:end -->', 'NEW')).toThrow('README.md is missing the scoreboard markers.');
  });

  test('keeps everything outside the markers byte for byte, and running it twice changes nothing', () => {
    const readme = '# Title\r\n\n<!-- scoreboard:start -->\n<!-- scoreboard:end -->\n\ntail  \n';
    const once = replaceScoreboard(readme, '| a |');
    expect(once).toBe('# Title\r\n\n<!-- scoreboard:start -->\n| a |\n<!-- scoreboard:end -->\n\ntail  \n');
    expect(replaceScoreboard(once, '| a |')).toBe(once);
  });
});

describe('main', () => {
  const README = 'intro\n<!-- scoreboard:start -->\nold table\n<!-- scoreboard:end -->\noutro\n';
  let dir: string;

  beforeEach(() => {
    dir = tempDir();
    inDir(dir);
    write(dir, {
      'targets.json': JSON.stringify({ targets: ['mitthoma/one', 'mitthoma/two'] }),
      'README.md': README,
      'log/runs.json': '[]\n',
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  const comment = (over: Parameters<typeof record>[0]) => ({ user: bot, body: issueComment(record(over), 'report', null) });

  test('rebuilds the log and the scoreboard from what the targets show', async () => {
    const merged = record({ repo: 'mitthoma/one', startedAt: '2026-12-03T00:00:00.000Z', issue: { number: 1, title: 'Merged one' }, pullRequest: 10 });
    const fixed = record({ repo: 'mitthoma/two', startedAt: '2026-12-01T00:00:00.000Z', issue: { number: 2, title: 'Fixed one' }, pullRequest: 20 });
    const nothing = record({ repo: 'mitthoma/two', startedAt: '2026-12-02T00:00:00.000Z', issue: { number: 3, title: 'Did nothing' }, pullRequest: null, outcome: 'no_change' });

    const gh = fakeFetch({
      'GET /repos/mitthoma/one/issues': { json: [issue({ user: { login: 'mitthoma' } }), issue({ number: 8, user: { login: 'stranger' } })] },
      'GET /repos/mitthoma/two/issues': { json: [] },
      'GET /repos/mitthoma/one/issues/comments': {
        json: [
          { user: bot, body: issueComment(merged, 'r', 'https://github.com/mitthoma/one/pull/10') },
          { user: { login: 'stranger' }, body: issueComment(record({ repo: 'mitthoma/one', pullRequest: 99 }), 'fake', null) },
          { user: { login: 'mitthoma' }, body: 'Thanks!' },
        ],
      },
      'GET /repos/mitthoma/two/issues/comments': { json: [comment({ ...fixed }), comment({ ...nothing })] },
      'GET /repos/mitthoma/one/pulls/10': { json: { state: 'closed', merged_at: '2026-12-04T00:00:00Z' } },
      'GET /repos/mitthoma/one/pulls/10/commits': { json: [agentCommit] },
      'GET /repos/mitthoma/two/pulls/20': { json: { state: 'closed', merged_at: '2026-12-02T00:00:00Z' } },
      'GET /repos/mitthoma/two/pulls/20/commits': { json: [agentCommit, { commit: { author: { name: 'Mitchell Thomas' } } }] },
    });

    await main();

    const runs = readJsonFile<LoggedRun[]>(path.join(dir, 'log/runs.json'));
    expect(runs.map((r) => [r.repo, r.issue.title, r.status, r.humanCommits])).toEqual([
      ['mitthoma/two', 'Fixed one', 'merged_after_fixes', 1],
      ['mitthoma/two', 'Did nothing', 'no_pull_request', 0],
      ['mitthoma/one', 'Merged one', 'merged_as_is', 0],
    ]);
    // The stranger's fake record pointed at pull request 99. It was never looked up.
    expect(gh.called('GET', '/repos/mitthoma/one/pulls/99')).toHaveLength(0);
    // Labeled issues are asked for with the label, open only.
    expect(gh.called('GET', '/repos/mitthoma/one/issues')[0].url.searchParams.get('labels')).toBe('nightshift');
    expect(gh.called('GET', '/repos/mitthoma/one/issues')[0].url.searchParams.get('state')).toBe('open');

    const readme = readText(path.join(dir, 'README.md'));
    expect(readme.startsWith('intro\n<!-- scoreboard:start -->\n| Runs |')).toBe(true);
    expect(readme.endsWith('\n<!-- scoreboard:end -->\noutro\n')).toBe(true);
    expect(readme).not.toContain('old table');
    expect(readme).toMatch(/\| 3 \| 1 \| 1 \| 0 \| 1 \| 0 \| \$3\.70 \|/);
    expect(readme).toContain('Queued: 1 in one. Nothing in two.');
    expect(console.log).toHaveBeenCalledWith('Logged 3 runs across 2 repos.');
  });

  test('with no runs anywhere, the log is an empty list and the scoreboard says so', async () => {
    fakeFetch({
      'GET /repos/mitthoma/one/issues': { json: [] },
      'GET /repos/mitthoma/two/issues': { json: [] },
      'GET /repos/mitthoma/one/issues/comments': { json: [] },
      'GET /repos/mitthoma/two/issues/comments': { json: [] },
    });
    await main();
    expect(readText(path.join(dir, 'log/runs.json'))).toBe('[]\n');
    const readme = readText(path.join(dir, 'README.md'));
    expect(readme).toContain('No run has been decided yet.');
    expect(readme).toContain('Queued: nothing.');
    expect(readme).toContain('| | | No runs yet | | | | |');
  });

  test('a GitHub error stops the job before anything is written', async () => {
    fakeFetch({ 'GET /repos/mitthoma/one/issues': { status: 500, text: 'oops' } });
    await expect(main()).rejects.toThrow(/answered 500: oops/);
    expect(readText(path.join(dir, 'README.md'))).toBe(README);
    expect(readText(path.join(dir, 'log/runs.json'))).toBe('[]\n');
  });

  test('a README without the markers is an error, and the log is still written first', async () => {
    fs.writeFileSync(path.join(dir, 'README.md'), 'no markers here\n');
    fakeFetch({
      'GET /repos/mitthoma/one/issues': { json: [] },
      'GET /repos/mitthoma/two/issues': { json: [] },
      'GET /repos/mitthoma/one/issues/comments': { json: [] },
      'GET /repos/mitthoma/two/issues/comments': { json: [] },
    });
    await expect(main()).rejects.toThrow('README.md is missing the scoreboard markers.');
    expect(readText(path.join(dir, 'README.md'))).toBe('no markers here\n');
  });
});
