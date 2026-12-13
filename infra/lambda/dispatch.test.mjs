import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, dispatch } from './dispatch.mjs';

const ok = { token: 'tkn', allowedOwner: 'mitthoma' };
const event = { repo: 'mitthoma/pq-tracker', workflow: 'scan.yml' };

test('builds the same request the Run workflow button sends', () => {
  const { url, init } = buildRequest(event, ok);
  assert.equal(url, 'https://api.github.com/repos/mitthoma/pq-tracker/actions/workflows/scan.yml/dispatches');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.authorization, 'Bearer tkn');
  assert.deepEqual(JSON.parse(init.body), { ref: 'main', inputs: {} });
});

test('passes inputs and a branch through', () => {
  const { init } = buildRequest({ ...event, ref: 'trial', inputs: { issue: '23' } }, ok);
  assert.deepEqual(JSON.parse(init.body), { ref: 'trial', inputs: { issue: '23' } });
});

test('refuses a repository that belongs to anyone else', () => {
  assert.throws(() => buildRequest({ ...event, repo: 'someone-else/pq-tracker' }, ok), /only starts workflows for mitthoma/);
});

test('refuses names that could change the address', () => {
  for (const repo of ['mitthoma', 'mitthoma/a/b', 'mitthoma/..', '../mitthoma/x', 'mitthoma/x?y=1', '', undefined]) {
    assert.throws(() => buildRequest({ ...event, repo }, ok), /Not a repository name|only starts/, String(repo));
  }
  for (const workflow of ['scan', '../scan.yml', 'a/b.yml', 'scan.yml?x', '', undefined]) {
    assert.throws(() => buildRequest({ ...event, workflow }, ok), /Not a workflow file name/, String(workflow));
  }
  assert.throws(() => buildRequest({ ...event, ref: 'main/../x' }, ok), /Not a branch name/);
});

test('says so when the token was never set', () => {
  assert.throws(() => buildRequest(event, { ...ok, token: '' }), /token is empty/);
});

test('a 204 from GitHub means the run was queued', async () => {
  const calls = [];
  const fetch = async (url, init) => { calls.push([url, init]); return { status: 204, text: async () => '' }; };
  assert.deepEqual(await dispatch(event, { ...ok, fetch }), { started: 'mitthoma/pq-tracker scan.yml', ref: 'main' });
  assert.equal(calls.length, 1);
});

test('anything else fails loudly, without the token in the message', async () => {
  const fetch = async () => ({ status: 403, text: async () => 'Resource not accessible by personal access token' });
  await assert.rejects(dispatch(event, { ...ok, fetch }), (err) => {
    assert.match(err.message, /GitHub answered 403 for mitthoma\/pq-tracker scan\.yml: Resource not accessible/);
    assert.doesNotMatch(err.message, /tkn/);
    return true;
  });
});
