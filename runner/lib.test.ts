import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { COMMIT_EMAIL, COMMIT_NAME, RECORD_CLOSE, RECORD_OPEN, apiBase, env, github, githubAll, lines, readJson, setOutput, summary, triggerOf, writeJson } from './lib.ts';
import { fakeFetch, readText, tempDir } from './test/helpers.ts';

describe('env', () => {
  test('returns the variable when it is set', () => {
    vi.stubEnv('NIGHTSHIFT_TEST_VALUE', 'hello');
    expect(env('NIGHTSHIFT_TEST_VALUE')).toBe('hello');
  });

  test('an empty value is still a value, not a reason to use the fallback', () => {
    vi.stubEnv('NIGHTSHIFT_TEST_VALUE', '');
    expect(env('NIGHTSHIFT_TEST_VALUE', 'fallback')).toBe('');
  });

  test('uses the fallback when the variable is missing', () => {
    delete process.env.NIGHTSHIFT_TEST_MISSING;
    expect(env('NIGHTSHIFT_TEST_MISSING', 'fallback')).toBe('fallback');
  });

  test('throws, naming the variable, when it is missing and has no fallback', () => {
    delete process.env.NIGHTSHIFT_TEST_MISSING;
    expect(() => env('NIGHTSHIFT_TEST_MISSING')).toThrow('Missing environment variable NIGHTSHIFT_TEST_MISSING');
  });
});

describe('apiBase', () => {
  test('is api.github.com unless something says otherwise', () => {
    expect(apiBase()).toBe('https://api.github.com');
  });

  test('follows GITHUB_API_URL, which Actions sets on every runner', () => {
    vi.stubEnv('GITHUB_API_URL', 'http://127.0.0.1:4000/');
    expect(apiBase()).toBe('http://127.0.0.1:4000');
    vi.stubEnv('GITHUB_API_URL', 'https://ghe.example.com/api/v3//');
    expect(apiBase()).toBe('https://ghe.example.com/api/v3');
  });
});

describe('github', () => {
  test('sends a GET with the API version, a user agent and the token from GH_TOKEN', async () => {
    vi.stubEnv('GH_TOKEN', 'from-env');
    const gh = fakeFetch({ 'GET /repos/a/b': { json: { full_name: 'a/b' } } });
    expect(await github('/repos/a/b')).toEqual({ full_name: 'a/b' });
    const [call] = gh.calls;
    expect(call.method).toBe('GET');
    expect(call.url.href).toBe('https://api.github.com/repos/a/b');
    expect(call.headers).toEqual({
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'nightshift',
      Authorization: 'Bearer from-env',
    });
    expect(call.body).toBeUndefined();
  });

  test('sends no Authorization header when there is no token', async () => {
    const gh = fakeFetch({ 'GET /x': { json: [] } });
    await github('/x');
    expect(gh.calls[0].headers).not.toHaveProperty('Authorization');
  });

  test('a token passed in wins over GH_TOKEN', async () => {
    vi.stubEnv('GH_TOKEN', 'from-env');
    const gh = fakeFetch({ 'GET /x': { json: [] } });
    await github('/x', { token: 'passed-in' });
    expect(gh.calls[0].headers.Authorization).toBe('Bearer passed-in');
  });

  test('sends a body as JSON, with its content type', async () => {
    const gh = fakeFetch({ 'POST /repos/a/b/issues/1/comments': { status: 201, json: { id: 5 } } });
    expect(await github('/repos/a/b/issues/1/comments', { method: 'POST', body: { body: 'hi' } })).toEqual({ id: 5 });
    expect(gh.calls[0].method).toBe('POST');
    expect(gh.calls[0].headers['Content-Type']).toBe('application/json');
    expect(gh.calls[0].body).toEqual({ body: 'hi' });
  });

  test('a 204 answer has no body and comes back as undefined', async () => {
    fakeFetch({ 'DELETE /x': { status: 204 } });
    expect(await github('/x', { method: 'DELETE' })).toBeUndefined();
  });

  test('any answer outside 2xx throws with the method, path, status and the start of the body', async () => {
    fakeFetch({ 'GET /x': { status: 500, text: 'boom'.repeat(200) } });
    const err = await github('/x').catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/^GitHub GET \/x answered 500: (boom)+$/);
    // Only the first 300 characters of the body are kept.
    expect((err as Error).message.length).toBe('GitHub GET /x answered 500: '.length + 300);
  });

  test('a POST that fails names the method', async () => {
    fakeFetch({ 'POST /x': { status: 422, json: { message: 'Validation Failed' } } });
    await expect(github('/x', { method: 'POST', body: {} })).rejects.toThrow('GitHub POST /x answered 422: {"message":"Validation Failed"}');
  });

  test('goes to GITHUB_API_URL when it is set', async () => {
    vi.stubEnv('GITHUB_API_URL', 'http://127.0.0.1:9/');
    const gh = fakeFetch({ 'GET /repos/a/b': { json: {} } });
    await github('/repos/a/b');
    expect(gh.calls[0].url.href).toBe('http://127.0.0.1:9/repos/a/b');
  });
});

describe('githubAll', () => {
  const pages = (sizes: number[]) => (call: { url: URL }) => {
    const page = Number(call.url.searchParams.get('page'));
    return { json: Array.from({ length: sizes[page - 1] ?? 0 }, (_, i) => ({ page, i })) };
  };

  test('stops at the first page with fewer than 100 items', async () => {
    const gh = fakeFetch({ 'GET /items': pages([100, 100, 3]) });
    const all = await githubAll<{ page: number }>('/items');
    expect(all).toHaveLength(203);
    expect(gh.calls.map((c) => c.url.search)).toEqual(['?per_page=100&page=1', '?per_page=100&page=2', '?per_page=100&page=3']);
  });

  test('an empty list is one request', async () => {
    const gh = fakeFetch({ 'GET /items': { json: [] } });
    expect(await githubAll('/items')).toEqual([]);
    expect(gh.calls).toHaveLength(1);
  });

  test('a page of exactly 100 asks for the next one, which may be empty', async () => {
    const gh = fakeFetch({ 'GET /items': pages([100]) });
    expect(await githubAll('/items')).toHaveLength(100);
    expect(gh.calls).toHaveLength(2);
  });

  test('adds the paging with & when the path already has a query', async () => {
    const gh = fakeFetch({ 'GET /items': { json: [] } });
    await githubAll('/items?state=open&labels=nightshift');
    expect(gh.calls[0].url.search).toBe('?state=open&labels=nightshift&per_page=100&page=1');
  });

  test('never reads more than 20 pages', async () => {
    const gh = fakeFetch({ 'GET /items': pages(Array(30).fill(100)) });
    expect(await githubAll('/items')).toHaveLength(2000);
    expect(gh.calls).toHaveLength(20);
  });

  test('passes the token on every page', async () => {
    const gh = fakeFetch({ 'GET /items': pages([100, 1]) });
    await githubAll('/items', 'tok');
    expect(gh.calls.map((c) => c.headers.Authorization)).toEqual(['Bearer tok', 'Bearer tok']);
  });

  test('an error on a later page is not swallowed', async () => {
    fakeFetch({ 'GET /items': (call) => (call.url.searchParams.get('page') === '1' ? { json: Array(100).fill({}) } : { status: 502, text: 'bad gateway' }) });
    await expect(githubAll('/items')).rejects.toThrow(/answered 502: bad gateway/);
  });
});

describe('lines', () => {
  test('one entry per line, trimmed, with blank and Windows line endings dropped', () => {
    expect(lines('npm run lint\r\n  npm test  \r\n\r\n\nnpm run build')).toEqual(['npm run lint', 'npm test', 'npm run build']);
  });

  test('an empty string is no entries', () => {
    expect(lines('')).toEqual([]);
    expect(lines(' \n \n')).toEqual([]);
  });
});

describe('triggerOf', () => {
  test('only the schedule event counts as scheduled; every other event is a run started by hand', () => {
    expect(triggerOf('schedule')).toBe('schedule');
    expect(triggerOf('workflow_dispatch')).toBe('manual');
    expect(triggerOf('workflow_call')).toBe('manual');
    expect(triggerOf('')).toBe('manual');
  });
});

describe('files', () => {
  test('writeJson writes two-space JSON with a trailing newline, and readJson reads it back', () => {
    const file = path.join(tempDir(), 'x.json');
    writeJson(file, { a: [1, { b: null }] });
    expect(readText(file)).toBe('{\n  "a": [\n    1,\n    {\n      "b": null\n    }\n  ]\n}\n');
    expect(readJson(file)).toEqual({ a: [1, { b: null }] });
  });

  test('readJson throws on a file that is not JSON', () => {
    const file = path.join(tempDir(), 'x.json');
    fs.writeFileSync(file, '<html>');
    expect(() => readJson(file)).toThrow(SyntaxError);
  });
});

describe('setOutput', () => {
  test('appends key=value lines to the file Actions reads, with line breaks flattened', () => {
    const file = path.join(tempDir(), 'output');
    fs.writeFileSync(file, 'earlier=1\n');
    vi.stubEnv('GITHUB_OUTPUT', file);
    setOutput({ number: 7, title: 'Two\nlines\r\nhere' });
    expect(readText(file)).toBe('earlier=1\nnumber=7\ntitle=Two lines here\n');
  });

  test('prints the lines when not running in Actions', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    setOutput({ number: '', title: '' });
    expect(log).toHaveBeenCalledWith('number=\ntitle=');
  });
});

describe('summary', () => {
  test('appends markdown to the job summary', () => {
    const file = path.join(tempDir(), 'summary.md');
    vi.stubEnv('GITHUB_STEP_SUMMARY', file);
    summary('one\n');
    summary('two\n');
    expect(readText(file)).toBe('one\ntwo\n');
  });

  test('does nothing outside Actions', () => {
    expect(() => summary('ignored')).not.toThrow();
  });
});

test('the run record markers make an HTML comment, so readers never see the record', () => {
  expect(RECORD_OPEN.startsWith('<!--')).toBe(true);
  expect(RECORD_CLOSE.endsWith('-->')).toBe(true);
  expect(COMMIT_NAME).toBe('nightshift');
  expect(COMMIT_EMAIL).not.toMatch(/^nightshift@/);
});
