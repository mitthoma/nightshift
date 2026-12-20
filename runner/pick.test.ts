import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { LABEL } from './lib.ts';
import { idleSummary, main, monthSpend, refusal, spentThisMonth } from './pick.ts';
import { fakeFetch, inDir, issue, readJsonFile, readText, tempDir } from './test/helpers.ts';

describe('refusal', () => {
  test('the label is "nightshift"', () => {
    expect(LABEL).toBe('nightshift');
  });

  test('labels may come as plain strings as well as objects', () => {
    expect(refusal(issue({ labels: ['bug', 'nightshift'] }), 'mitthoma')).toBeNull();
    expect(refusal(issue({ labels: ['bug'] }), 'mitthoma')).toBe('it does not have the "nightshift" label');
    expect(refusal(issue({ labels: [] }), 'mitthoma')).toMatch(/label/);
  });

  test('the label has to match exactly', () => {
    expect(refusal(issue({ labels: [{ name: 'Nightshift' }] }), 'mitthoma')).toMatch(/label/);
    expect(refusal(issue({ labels: [{ name: 'nightshift-later' }] }), 'mitthoma')).toMatch(/label/);
  });

  test('the owner check ignores case on both sides', () => {
    expect(refusal(issue({ user: { login: 'mitthoma' } }), 'MITTHOMA')).toBeNull();
  });

  test('a login that only contains the owner name is someone else', () => {
    expect(refusal(issue({ user: { login: 'mitthoma-bot' } }), 'mitthoma')).toBe('it was written by mitthoma-bot, not by the repository owner');
    expect(refusal(issue({ user: { login: 'xmitthoma' } }), 'mitthoma')).toMatch(/not by the repository owner/);
  });

  test('the description needs at least 20 characters once trimmed', () => {
    expect(refusal(issue({ body: 'x'.repeat(20) }), 'mitthoma')).toBeNull();
    expect(refusal(issue({ body: `   ${'x'.repeat(19)}   \n` }), 'mitthoma')).toBe('it has no description to work from');
    expect(refusal(issue({ body: null }), 'mitthoma')).toBe('it has no description to work from');
    expect(refusal(issue({ body: '' }), 'mitthoma')).toBe('it has no description to work from');
  });

  test('the first problem found is the one given, starting with pull requests', () => {
    const everythingWrong = issue({ pull_request: {}, state: 'closed', labels: [], user: { login: 'stranger' }, body: null });
    expect(refusal(everythingWrong, 'mitthoma')).toBe('it is a pull request, not an issue');
    expect(refusal(issue({ state: 'closed', labels: [], user: { login: 'stranger' } }), 'mitthoma')).toBe('it is closed');
    expect(refusal(issue({ labels: [], user: { login: 'stranger' } }), 'mitthoma')).toMatch(/label/);
    // The author is checked before the description, so a stranger's empty issue says who wrote it.
    expect(refusal(issue({ user: { login: 'stranger' }, body: null }), 'mitthoma')).toMatch(/stranger/);
  });
});

describe('idleSummary', () => {
  test('lists every refused issue in the order given', () => {
    const text = idleSummary('a/b', [
      { number: 3, why: 'it is closed' },
      { number: 1, why: 'it has no description to work from' },
    ]);
    expect(text).toBe(
      'Nothing ran: 2 issues are labeled `nightshift` in a/b, and none may be worked on.\n\n- #3: it is closed.\n- #1: it has no description to work from.\n',
    );
  });
});

describe('spentThisMonth', () => {
  const run = (startedAt: string, costUsd: number | null) => ({ startedAt, agent: { costUsd } });

  test('nothing logged is nothing spent', () => {
    expect(spentThisMonth([], new Date('2026-12-05T00:00:00Z'))).toBe(0);
  });

  test('months are calendar months in UTC', () => {
    const runs = [run('2026-12-01T00:00:00Z', 1), run('2026-11-30T23:59:59Z', 10), run('2027-01-01T00:00:00Z', 100)];
    expect(spentThisMonth(runs, new Date('2026-12-31T23:59:59Z'))).toBe(1);
    // Late evening on Dec 31 in US time is already January in UTC.
    expect(spentThisMonth(runs, new Date('2026-12-31T20:00:00-06:00'))).toBe(100);
  });

  test('the same month in another year does not count', () => {
    expect(spentThisMonth([run('2025-12-10T00:00:00Z', 5)], new Date('2026-12-10T00:00:00Z'))).toBe(0);
  });

  test('a run with no reported cost counts as zero', () => {
    expect(spentThisMonth([run('2026-12-02T00:00:00Z', null), run('2026-12-03T00:00:00Z', 0.25)], new Date('2026-12-04T00:00:00Z'))).toBe(0.25);
  });
});

describe('monthSpend', () => {
  const now = new Date('2026-12-10T00:00:00Z');

  test('reads the log at the address given and totals this month', async () => {
    const { calls } = fakeFetch({ 'GET /log/runs.json': { json: [{ startedAt: '2026-12-01T00:00:00Z', agent: { costUsd: 1.5 } }, { startedAt: '2026-11-01T00:00:00Z', agent: { costUsd: 9 } }] } });
    await expect(monthSpend('https://raw.example.com/log/runs.json', now)).resolves.toBe(1.5);
    expect(calls.map((c) => c.url.href)).toEqual(['https://raw.example.com/log/runs.json']);
  });

  test('an unreadable log is an error, never zero spent', async () => {
    fakeFetch({ 'GET /log/runs.json': { status: 500, text: 'oops' } });
    await expect(monthSpend('https://raw.example.com/log/runs.json', now)).rejects.toThrow('Could not read the run log to check the spend cap: Error: the log answered 500');
  });
});

describe('main', () => {
  let dir: string;
  let outputFile: string;
  let summaryFile: string;
  const outputs = () => Object.fromEntries(readText(outputFile).trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));

  beforeEach(() => {
    dir = tempDir();
    inDir(dir);
    outputFile = path.join(dir, 'output');
    summaryFile = path.join(dir, 'summary.md');
    fs.writeFileSync(outputFile, '');
    vi.stubEnv('GITHUB_OUTPUT', outputFile);
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    vi.stubEnv('REPO', 'mitthoma/demo');
    vi.stubEnv('OWNER', 'mitthoma');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  test('picks the oldest issue the owner wrote and labeled, and writes the task for the agent job', async () => {
    const gh = fakeFetch({
      'GET /repos/mitthoma/demo/issues': {
        json: [issue({ number: 3, user: { login: 'stranger' } }), issue({ number: 5, title: 'Second' }), issue({ number: 9, title: 'Third' })],
      },
    });
    await main();
    expect(gh.calls).toHaveLength(1);
    expect(gh.calls[0].url.search).toBe('?state=open&labels=nightshift&sort=created&direction=asc&per_page=100&page=1');
    expect(readJsonFile(path.join(dir, 'task.json'))).toEqual({ repo: 'mitthoma/demo', number: 5, title: 'Second', body: issue().body });
    expect(outputs()).toEqual({ number: '5', title: 'Second' });
    expect(readText(summaryFile)).toBe('Picked #5: Second\n');
  });

  test('with nothing labeled, nothing runs and the summary says so', async () => {
    fakeFetch({ 'GET /repos/mitthoma/demo/issues': { json: [] } });
    await main();
    expect(fs.existsSync(path.join(dir, 'task.json'))).toBe(false);
    expect(outputs()).toEqual({ number: '', title: '' });
    expect(readText(summaryFile)).toBe(idleSummary('mitthoma/demo', []));
  });

  test('with only refused issues, the summary lists each one and why', async () => {
    fakeFetch({
      'GET /repos/mitthoma/demo/issues': { json: [issue({ number: 4, user: { login: 'stranger' } }), issue({ number: 6, body: 'too short' })] },
    });
    await main();
    expect(outputs()).toEqual({ number: '', title: '' });
    expect(readText(summaryFile)).toBe(
      'Nothing ran: 2 issues are labeled `nightshift` in mitthoma/demo, and none may be worked on.\n\n' +
        '- #4: it was written by stranger, not by the repository owner.\n- #6: it has no description to work from.\n',
    );
  });

  test('an issue asked for by number is fetched directly', async () => {
    vi.stubEnv('ISSUE', ' 12 ');
    const gh = fakeFetch({ 'GET /repos/mitthoma/demo/issues/12': { json: issue({ number: 12, title: 'By hand' }) } });
    await main();
    expect(gh.calls.map((c) => c.url.pathname)).toEqual(['/repos/mitthoma/demo/issues/12']);
    expect(outputs()).toEqual({ number: '12', title: 'By hand' });
  });

  test('an issue asked for by number that may not be worked on is an error, not a quiet night', async () => {
    vi.stubEnv('ISSUE', '12');
    fakeFetch({ 'GET /repos/mitthoma/demo/issues/12': { json: issue({ number: 12, user: { login: 'stranger' } }) } });
    await expect(main()).rejects.toThrow('Issue #12 cannot be worked on: it was written by stranger, not by the repository owner.');
    expect(fs.existsSync(path.join(dir, 'task.json'))).toBe(false);
  });

  test('a GitHub error stops the job', async () => {
    fakeFetch({ 'GET /repos/mitthoma/demo/issues': { status: 403, text: 'rate limited' } });
    await expect(main()).rejects.toThrow(/answered 403: rate limited/);
  });

  describe('the spend cap', () => {
    const thisMonth = new Date().toISOString().slice(0, 7);
    const log = (costs: number[]) => costs.map((c, i) => ({ startedAt: `${thisMonth}-0${(i % 9) + 1}T00:00:00Z`, agent: { costUsd: c } }));

    beforeEach(() => {
      vi.stubEnv('MONTHLY_CAP_USD', '10');
      vi.stubEnv('LOG_URL', 'https://raw.example.com/log/runs.json');
    });

    test('once the month has spent the cap, nothing runs and GitHub is never asked', async () => {
      const gh = fakeFetch({ 'GET /log/runs.json': { json: log([6, 4]) } });
      await main();
      expect(gh.calls.map((c) => c.url.href)).toEqual(['https://raw.example.com/log/runs.json']);
      expect(outputs()).toEqual({ number: '', title: '' });
      expect(readText(summaryFile)).toBe('Nothing ran: $10.00 has been spent this month, which reaches the $10.00 cap.\n');
    });

    test('below the cap, the night goes on', async () => {
      const gh = fakeFetch({ 'GET /log/runs.json': { json: log([6, 3.99]) }, 'GET /repos/mitthoma/demo/issues': { json: [issue()] } });
      await main();
      expect(gh.calls).toHaveLength(2);
      expect(outputs()).toEqual({ number: '7', title: 'Add a thing' });
    });

    test('an error page from the log is not read as an empty log', async () => {
      fakeFetch({ 'GET /log/runs.json': { status: 404, text: '404: Not Found' } });
      await expect(main()).rejects.toThrow('Could not read the run log to check the spend cap: Error: the log answered 404');
    });

    test('a log that is not JSON stops the run instead of lifting the cap', async () => {
      fakeFetch({ 'GET /log/runs.json': { text: '<html>maintenance</html>' } });
      await expect(main()).rejects.toThrow(/^Could not read the run log to check the spend cap/);
    });

    test('a log that is JSON but not a list of runs stops the run too', async () => {
      fakeFetch({ 'GET /log/runs.json': { json: { runs: [] } } });
      await expect(main()).rejects.toThrow(/^Could not read the run log to check the spend cap/);
    });

    test('a network failure reading the log stops the run', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
      await expect(main()).rejects.toThrow('Could not read the run log to check the spend cap: TypeError: fetch failed');
    });

    test('a cap of zero means no cap, and the log is not read', async () => {
      vi.stubEnv('MONTHLY_CAP_USD', '0');
      const gh = fakeFetch({ 'GET /repos/mitthoma/demo/issues': { json: [] } });
      await main();
      expect(gh.calls.map((c) => c.url.pathname)).toEqual(['/repos/mitthoma/demo/issues']);
    });

    test('without a log address there is nothing to check against', async () => {
      vi.stubEnv('LOG_URL', '');
      const gh = fakeFetch({ 'GET /repos/mitthoma/demo/issues': { json: [] } });
      await main();
      expect(gh.calls).toHaveLength(1);
    });
  });
});
