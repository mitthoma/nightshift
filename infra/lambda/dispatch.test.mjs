import { beforeEach, describe, expect, test, vi } from 'vitest';
import { buildRequest, dispatch } from './dispatch.mjs';

// The Lambda runtime provides the AWS SDK. Here it is a fake that hands out whatever secret the test sets.
const sdk = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: class {
    send(command) {
      return sdk.send(command);
    }
  },
  GetSecretValueCommand: class {
    constructor(input) {
      this.input = input;
    }
  },
}));

const ok = { token: 'tkn', allowedOwner: 'mitthoma' };
const event = { repo: 'mitthoma/pq-tracker', workflow: 'scan.yml' };

test('builds the same request the Run workflow button sends', () => {
  const { url, init } = buildRequest(event, ok);
  expect(url).toBe('https://api.github.com/repos/mitthoma/pq-tracker/actions/workflows/scan.yml/dispatches');
  expect(init.method).toBe('POST');
  expect(init.headers.authorization).toBe('Bearer tkn');
  expect(JSON.parse(init.body)).toStrictEqual({ ref: 'main', inputs: {} });
});

test('passes inputs and a branch through', () => {
  const { init } = buildRequest({ ...event, ref: 'trial', inputs: { issue: '23' } }, ok);
  expect(JSON.parse(init.body)).toStrictEqual({ ref: 'trial', inputs: { issue: '23' } });
});

test('refuses a repository that belongs to anyone else', () => {
  expect(() => buildRequest({ ...event, repo: 'someone-else/pq-tracker' }, ok)).toThrow(/only starts workflows for mitthoma/);
});

test('refuses names that could change the address', () => {
  for (const repo of ['mitthoma', 'mitthoma/a/b', 'mitthoma/..', '../mitthoma/x', 'mitthoma/x?y=1', '', undefined]) {
    expect(() => buildRequest({ ...event, repo }, ok), String(repo)).toThrow(/Not a repository name|only starts/);
  }
  for (const workflow of ['scan', '../scan.yml', 'a/b.yml', 'scan.yml?x', '', undefined]) {
    expect(() => buildRequest({ ...event, workflow }, ok), String(workflow)).toThrow(/Not a workflow file name/);
  }
  expect(() => buildRequest({ ...event, ref: 'main/../x' }, ok)).toThrow(/Not a branch name/);
});

test('says so when the token was never set', () => {
  expect(() => buildRequest(event, { ...ok, token: '' })).toThrow(/token is empty/);
});

test('a 204 from GitHub means the run was queued', async () => {
  const calls = [];
  const fetch = async (url, init) => { calls.push([url, init]); return { status: 204, text: async () => '' }; };
  expect(await dispatch(event, { ...ok, fetch })).toStrictEqual({ started: 'mitthoma/pq-tracker scan.yml', ref: 'main' });
  expect(calls.length).toBe(1);
});

test('anything else fails loudly, without the token in the message', async () => {
  const fetch = async () => ({ status: 403, text: async () => 'Resource not accessible by personal access token' });
  const err = await dispatch(event, { ...ok, fetch }).catch((e) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err.message).toMatch(/GitHub answered 403 for mitthoma\/pq-tracker scan\.yml: Resource not accessible/);
  expect(err.message).not.toMatch(/tkn/);
});

test('defaults to main and no inputs, and accepts .yaml as well as .yml', () => {
  const { url, init } = buildRequest({ repo: 'mitthoma/pq-tracker', workflow: 'nightly.yaml' }, ok);
  expect(url).toBe('https://api.github.com/repos/mitthoma/pq-tracker/actions/workflows/nightly.yaml/dispatches');
  expect(JSON.parse(init.body)).toStrictEqual({ ref: 'main', inputs: {} });
  expect(init.headers).toStrictEqual({
    accept: 'application/vnd.github+json',
    authorization: 'Bearer tkn',
    'content-type': 'application/json',
    'user-agent': 'nightshift-starter',
    'x-github-api-version': '2022-11-28',
  });
});

test('refuses an event with nothing in it', () => {
  expect(() => buildRequest(undefined, ok)).toThrow(/Not a repository name/);
  expect(() => buildRequest(null, ok)).toThrow(/Not a repository name/);
});

test('names with dots, dashes and underscores are fine, but not a leading dot', () => {
  expect(() => buildRequest({ repo: 'mitthoma/my.repo_name-2', workflow: 'a_b-c.yml', ref: 'release-1.2' }, ok)).not.toThrow();
  expect(() => buildRequest({ ...event, ref: '.hidden' }, ok)).toThrow(/Not a branch name/);
  expect(() => buildRequest({ ...event, workflow: '.yml' }, ok)).toThrow(/Not a workflow file name/);
});

test('a refused name is never sent', async () => {
  const fetch = vi.fn();
  await expect(dispatch({ ...event, repo: 'someone-else/x' }, { ...ok, fetch })).rejects.toThrow(/only starts workflows for mitthoma/);
  expect(fetch).not.toHaveBeenCalled();
});

test('a 200 is not a 204: GitHub queued nothing it said so about', async () => {
  const fetch = async () => ({ status: 200, text: async () => '{}' });
  await expect(dispatch(event, { ...ok, fetch })).rejects.toThrow('GitHub answered 200 for mitthoma/pq-tracker scan.yml: {}');
});

test('keeps only the start of a long error body', async () => {
  const fetch = async () => ({ status: 500, text: async () => 'x'.repeat(1000) });
  const err = await dispatch(event, { ...ok, fetch }).catch((e) => e);
  expect(err.message).toBe(`GitHub answered 500 for mitthoma/pq-tracker scan.yml: ${'x'.repeat(300)}`);
});

describe('handler', () => {
  let handler;
  const fetch = vi.fn();

  beforeEach(async () => {
    vi.resetModules();
    ({ handler } = await import('./dispatch.mjs'));
    sdk.send.mockReset();
    fetch.mockReset();
    fetch.mockResolvedValue({ status: 204, text: async () => '' });
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('TOKEN_SECRET_ARN', 'arn:aws:secretsmanager:us-east-1:1:secret:nightshift');
    vi.stubEnv('ALLOWED_OWNER', 'mitthoma');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  test('reads the token from Secrets Manager once, starts the workflow, and logs what it started', async () => {
    sdk.send.mockResolvedValue({ SecretString: '  ghtoken\n' });

    expect(await handler(event)).toStrictEqual({ started: 'mitthoma/pq-tracker scan.yml', ref: 'main' });
    expect(await handler({ ...event, workflow: 'nightshift.yml' })).toStrictEqual({ started: 'mitthoma/pq-tracker nightshift.yml', ref: 'main' });

    expect(sdk.send).toHaveBeenCalledTimes(1);
    expect(sdk.send.mock.calls[0][0].input).toStrictEqual({ SecretId: 'arn:aws:secretsmanager:us-east-1:1:secret:nightshift' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][1].headers.authorization).toBe('Bearer ghtoken');
    expect(console.log).toHaveBeenCalledWith('{"started":"mitthoma/pq-tracker scan.yml","ref":"main"}');
  });

  test('only starts workflows for the owner it was deployed for', async () => {
    sdk.send.mockResolvedValue({ SecretString: 'ghtoken' });
    await expect(handler({ ...event, repo: 'someone-else/repo' })).rejects.toThrow('Refusing someone-else/repo: this only starts workflows for mitthoma.');
    expect(fetch).not.toHaveBeenCalled();
  });

  test('a secret that was never filled in fails with a message that says what to do', async () => {
    sdk.send.mockResolvedValue({});
    await expect(handler(event)).rejects.toThrow('The GitHub token is empty. Set its value in Secrets Manager.');
    expect(fetch).not.toHaveBeenCalled();
  });

  test('an error from Secrets Manager is not swallowed', async () => {
    sdk.send.mockRejectedValue(new Error('AccessDeniedException'));
    await expect(handler(event)).rejects.toThrow('AccessDeniedException');
  });
});
