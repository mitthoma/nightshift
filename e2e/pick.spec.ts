// The pick job: decides whether anything may run tonight, and on what.

import fs from 'node:fs';
import path from 'node:path';
import { paged } from './support/fake-github.ts';
import { expect, issue, test } from './support/fixtures.ts';

const ISSUES = '/repos/mitthoma/demo/issues';
const env = { REPO: 'mitthoma/demo', OWNER: 'mitthoma' };

test.describe('pick', () => {
  test('nothing labeled: exits cleanly, picks nothing, and the summary says why', async ({ github, run, actions, workdir }) => {
    github.on('GET', ISSUES, { json: [] });

    const result = await run('pick', env);

    expect(result.code).toBe(0);
    expect(actions.outputs()).toEqual({ number: '', title: '' });
    expect(actions.summaryText()).toBe('Nothing ran: no open issue in mitthoma/demo is labeled `nightshift`. Label an issue you wrote to queue it.\n');
    expect(fs.existsSync(path.join(workdir, 'task.json'))).toBe(false);

    const [request] = github.requests('GET', ISSUES);
    expect(Object.fromEntries(request.query)).toEqual({ state: 'open', labels: 'nightshift', sort: 'created', direction: 'asc', per_page: '100', page: '1' });
    expect(request.headers.authorization).toBe('Bearer e2e-token');
    expect(request.headers['user-agent']).toBe('nightshift');
    expect(request.headers['x-github-api-version']).toBe('2022-11-28');
    expect(github.unmatched).toEqual([]);
  });

  test('one issue the owner wrote among refused ones: picks it and hands the task to the agent job', async ({ github, run, actions, workdir }) => {
    github.on('GET', ISSUES, {
      json: [issue({ number: 3, user: { login: 'stranger' } }), issue({ number: 4, body: 'short' }), issue({ number: 5, title: 'The real one' }), issue({ number: 6 })],
    });

    const result = await run('pick', env);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Skipping #3: it was written by stranger, not by the repository owner.');
    expect(result.stdout).toContain('Skipping #4: it has no description to work from.');
    expect(result.stdout).toContain('Picked #5: The real one');
    expect(actions.outputs()).toEqual({ number: '5', title: 'The real one' });
    expect(actions.summaryText()).toBe('Picked #5: The real one\n');
    expect(JSON.parse(fs.readFileSync(path.join(workdir, 'task.json'), 'utf8'))).toEqual({
      repo: 'mitthoma/demo',
      number: 5,
      title: 'The real one',
      body: 'Add the thing, with a test that proves it works.',
    });
  });

  test('only refused issues: nothing runs, and each refusal is in the summary', async ({ github, run, actions }) => {
    github.on('GET', ISSUES, { json: [issue({ number: 3, user: { login: 'stranger' } }), issue({ number: 9, pull_request: { url: 'x' } })] });

    const result = await run('pick', env);

    expect(result.code).toBe(0);
    expect(actions.outputs()).toEqual({ number: '', title: '' });
    expect(actions.summaryText()).toBe(
      'Nothing ran: 2 issues are labeled `nightshift` in mitthoma/demo, and none may be worked on.\n\n' +
        '- #3: it was written by stranger, not by the repository owner.\n' +
        '- #9: it is a pull request, not an issue.\n',
    );
  });

  test('finds an eligible issue on the second page', async ({ github, run, actions }) => {
    const all = [...Array.from({ length: 100 }, (_, i) => issue({ number: i + 1, user: { login: 'stranger' } })), issue({ number: 101, title: 'Page two' })];
    github.on('GET', ISSUES, paged(() => all));

    const result = await run('pick', env);

    expect(result.code).toBe(0);
    expect(actions.outputs()).toEqual({ number: '101', title: 'Page two' });
    expect(github.requests('GET', ISSUES).map((r) => r.query.get('page'))).toEqual(['1', '2']);
  });

  test('an issue started by number is fetched and used', async ({ github, run, actions }) => {
    github.on('GET', `${ISSUES}/12`, { json: issue({ number: 12, title: 'By hand' }) });

    const result = await run('pick', { ...env, ISSUE: '12' });

    expect(result.code).toBe(0);
    expect(actions.outputs()).toEqual({ number: '12', title: 'By hand' });
    expect(github.log()).toEqual([`GET ${ISSUES}/12`]);
  });

  test('an issue started by number that is refused fails the job with the reason', async ({ github, run, workdir }) => {
    github.on('GET', `${ISSUES}/12`, { json: issue({ number: 12, state: 'closed' }) });

    const result = await run('pick', { ...env, ISSUE: '12' });

    expect(result.code).toBe(1);
    expect(result.stderr.trim()).toBe('Issue #12 cannot be worked on: it is closed.');
    expect(fs.existsSync(path.join(workdir, 'task.json'))).toBe(false);
  });

  test('an issue number that does not exist fails with GitHub\'s answer', async ({ run }) => {
    const result = await run('pick', { ...env, ISSUE: '404' });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('GitHub GET /repos/mitthoma/demo/issues/404 answered 404: {"message":"Not Found"');
  });

  test('bad credentials fail the job and say so', async ({ github, run, actions }) => {
    github.on('GET', ISSUES, { status: 401, json: { message: 'Bad credentials' } });

    const result = await run('pick', env);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('answered 401: {"message":"Bad credentials"}');
    expect(actions.outputs()).toEqual({});
  });

  test('an HTML error page from GitHub fails the job, quoting only the start of it', async ({ github, run }) => {
    const page = `<!DOCTYPE html><html><head><title>Unicorn!</title></head><body>${'x'.repeat(1000)}</body></html>`;
    github.on('GET', ISSUES, { status: 503, text: page, contentType: 'text/html' });

    const result = await run('pick', env);

    expect(result.code).toBe(1);
    expect(result.stderr.trim()).toBe(`GitHub GET ${ISSUES}?state=open&labels=nightshift&sort=created&direction=asc&per_page=100&page=1 answered 503: ${page.slice(0, 300)}`);
  });

  test('a missing setting fails before anything is asked', async ({ github, run }) => {
    const result = await run('pick', { OWNER: 'mitthoma' });

    expect(result.code).toBe(1);
    expect(result.stderr.trim()).toBe('Missing environment variable REPO');
    expect(github.seen).toEqual([]);
  });

  test.describe('the monthly spend cap', () => {
    const month = new Date().toISOString().slice(0, 7);
    const spent = (...costs: number[]) => costs.map((costUsd, i) => ({ startedAt: `${month}-0${i + 1}T06:00:00Z`, agent: { costUsd } }));

    test('reached: nothing runs, GitHub is never asked, and the summary gives the numbers', async ({ github, run, actions }) => {
      github.on('GET', '/raw/log/runs.json', { json: [...spent(30, 20.5), { startedAt: '2000-01-01T00:00:00Z', agent: { costUsd: 999 } }] });

      const result = await run('pick', { ...env, MONTHLY_CAP_USD: '50', LOG_URL: `${github.url}/raw/log/runs.json` });

      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Spent this month: $50.50 of a $50.00 cap.');
      expect(result.stdout).toContain('The monthly cap is reached. Nothing will run.');
      expect(actions.outputs()).toEqual({ number: '', title: '' });
      expect(actions.summaryText()).toBe('Nothing ran: $50.50 has been spent this month, which reaches the $50.00 cap.\n');
      expect(github.log()).toEqual(['GET /raw/log/runs.json']);
    });

    test('not reached: the night goes on', async ({ github, run, actions }) => {
      github.on('GET', '/raw/log/runs.json', { json: spent(10, null as unknown as number) });
      github.on('GET', ISSUES, { json: [issue()] });

      const result = await run('pick', { ...env, MONTHLY_CAP_USD: '50', LOG_URL: `${github.url}/raw/log/runs.json` });

      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Spent this month: $10.00 of a $50.00 cap.');
      expect(actions.outputs()).toEqual({ number: '7', title: 'Add a thing' });
    });

    test('the log answers with an error page: the job fails instead of counting the month from zero', async ({ github, run, actions }) => {
      github.on('GET', '/raw/log/runs.json', { status: 503, text: '<html><body>Service Unavailable</body></html>', contentType: 'text/html' });

      const result = await run('pick', { ...env, MONTHLY_CAP_USD: '50', LOG_URL: `${github.url}/raw/log/runs.json` });

      expect(result.code).toBe(1);
      expect(result.stderr.trim()).toBe('Could not read the run log to check the spend cap: Error: the log answered 503');
      expect(github.requests('GET', ISSUES)).toEqual([]);
      expect(actions.outputs()).toEqual({});
    });

    test('the log is a 200 page that is not JSON: the job fails too', async ({ github, run }) => {
      github.on('GET', '/raw/log/runs.json', { text: '<html>captive portal</html>', contentType: 'text/html' });

      const result = await run('pick', { ...env, MONTHLY_CAP_USD: '50', LOG_URL: `${github.url}/raw/log/runs.json` });

      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(/^Could not read the run log to check the spend cap: SyntaxError/);
    });

    test('the log cannot be reached at all: the job fails', async ({ run }) => {
      const result = await run('pick', { ...env, MONTHLY_CAP_USD: '50', LOG_URL: 'http://127.0.0.1:1/log/runs.json' });

      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(/^Could not read the run log to check the spend cap: TypeError: fetch failed/);
    });
  });
});
