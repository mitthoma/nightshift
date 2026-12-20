import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { COMMIT_EMAIL, RECORD_OPEN } from './lib.ts';
import { fallbackRecord, main, touchedPaths } from './publish.ts';
import { recordFromComment } from './render.ts';
import type { RunRecord } from './types.ts';
import { fakeFetch, git, inDir, readJsonFile, readText, record, repoWith, tempDir, write } from './test/helpers.ts';

const START = {
  'README.md': '# demo\n',
  'AGENTS.md': 'Rules for agents.\n',
  'src/a.ts': 'export const a = 1;\n',
  '.github/workflows/ci.yml': 'name: CI\n',
};

/** The patch a set of edits makes against HEAD. The working tree is put back afterwards. */
function patchFor(work: string, edit: () => void): string {
  edit();
  git(work, 'add', '-A');
  const patch = git(work, 'diff', '--cached', '--binary');
  git(work, 'reset', '--quiet', '--hard');
  git(work, 'clean', '-fdq');
  return patch;
}

describe('touchedPaths', () => {
  let work: string;
  let patchFile: string;
  beforeEach(() => {
    work = repoWith(START);
    inDir(work);
    patchFile = path.join(tempDir(), 'change.patch');
  });

  const touched = (edit: () => void) => {
    fs.writeFileSync(patchFile, patchFor(work, edit));
    return touchedPaths(patchFile).sort();
  };

  test('lists files changed, added and deleted', () => {
    expect(
      touched(() => {
        write(work, { 'src/a.ts': 'export const a = 2;\n', 'src/b.ts': 'new\n' });
        fs.rmSync(path.join(work, 'README.md'));
      }),
    ).toEqual(['README.md', 'src/a.ts', 'src/b.ts']);
  });

  test('lists both names of a renamed file', () => {
    expect(touched(() => git(work, 'mv', 'AGENTS.md', 'agents-old.md'))).toEqual(['AGENTS.md', 'agents-old.md']);
    expect(touched(() => git(work, 'mv', 'src/a.ts', '.github/workflows/a.yml'))).toEqual(['.github/workflows/a.yml', 'src/a.ts']);
  });

  test('lists binary files', () => {
    expect(touched(() => fs.writeFileSync(path.join(work, 'logo.png'), Buffer.from([0, 1, 2, 255, 0])))).toEqual(['logo.png']);
  });

  test('handles names with spaces and unusual characters', () => {
    expect(touched(() => write(work, { 'docs/a file "quoted" é.md': 'x\n' }))).toEqual(['docs/a file "quoted" é.md']);
  });

  test('leaves the working tree and the real index alone', () => {
    touched(() => write(work, { 'src/a.ts': 'changed\n' }));
    touchedPaths(patchFile);
    expect(git(work, 'status', '--porcelain')).toBe('');
    expect(readText(path.join(work, 'src/a.ts'))).toBe(START['src/a.ts']);
  });

  test('a patch that does not apply is an error', () => {
    fs.writeFileSync(patchFile, 'diff --git a/nope.ts b/nope.ts\n--- a/nope.ts\n+++ b/nope.ts\n@@ -1 +1 @@\n-old\n+new\n');
    expect(() => touchedPaths(patchFile)).toThrow();
  });
});

describe('fallbackRecord', () => {
  test('records a run that left nothing behind as a failed run with nothing measured', () => {
    const r = fallbackRecord({ repo: 'a/b', number: 3, title: 'T', trigger: 'workflow_dispatch', startedAt: 's', runUrl: 'u' });
    expect(r).toMatchObject({
      schema: 1,
      repo: 'a/b',
      issue: { number: 3, title: 'T' },
      trigger: 'manual',
      startedAt: 's',
      runUrl: 'u',
      agent: { tool: 'claude-code', version: 'unknown', model: 'unknown', turns: null, costUsd: null, failed: true, deniedToolCalls: 0 },
      checks: [],
      ledger: null,
      outcome: 'agent_failed',
      blockedPaths: [],
      pullRequest: null,
    });
    expect(Date.parse(r.finishedAt)).not.toBeNaN();
  });
});

describe('main', () => {
  let root: string;
  let origin: string;
  let work: string;
  let runDir: string;
  let summaryFile: string;
  const REPO = 'mitthoma/demo';
  const routes = () => ({
    [`POST /repos/${REPO}/pulls`]: { status: 201, json: { number: 12, html_url: `https://github.com/${REPO}/pull/12` } },
    [`POST /repos/${REPO}/actions/workflows/ci.yml/dispatches`]: { status: 204 },
    [`POST /repos/${REPO}/issues/7/comments`]: { status: 201, json: { id: 1 } },
    [`DELETE /repos/${REPO}/issues/7/labels/nightshift`]: { json: [] },
  });

  beforeEach(() => {
    root = tempDir();
    origin = path.join(root, 'origin.git');
    fs.mkdirSync(origin);
    git(origin, 'init', '--quiet', '--bare', '-b', 'main');
    work = path.join(root, 'work');
    fs.mkdirSync(work);
    repoWith(START, work);
    git(work, 'remote', 'add', 'origin', origin);
    git(work, 'push', '--quiet', 'origin', 'main');
    runDir = path.join(root, 'run');
    fs.mkdirSync(runDir);
    summaryFile = path.join(root, 'summary.md');
    inDir(work);
    for (const [k, v] of Object.entries({
      REPO,
      RUN_DIR: runDir,
      ISSUE_NUMBER: '7',
      ISSUE_TITLE: 'Add a thing',
      TRIGGER: 'schedule',
      STARTED_AT: '2026-12-05T20:00:00Z',
      RUN_URL: `https://github.com/${REPO}/actions/runs/1`,
      RUN_NUMBER: '42',
      BASE_BRANCH: 'main',
      PROTECTED_PATHS: '.github/\nAGENTS.md',
      CI_WORKFLOW: 'ci.yml',
      GITHUB_STEP_SUMMARY: summaryFile,
    })) vi.stubEnv(k, v);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  const leave = (rec: RunRecord | null, patch: string | null, report: string | null = '## What changed\nA thing.') => {
    if (rec) fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify(rec));
    if (patch !== null) fs.writeFileSync(path.join(runDir, 'change.patch'), patch);
    if (report !== null) fs.writeFileSync(path.join(runDir, 'report.md'), report);
  };
  const editA = () => write(work, { 'src/a.ts': 'export const a = 2;\n', 'src/a.test.ts': 'test\n' });
  const branches = () => git(origin, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean).sort();
  const commentBody = (gh: ReturnType<typeof fakeFetch>) => (gh.called('POST', `/repos/${REPO}/issues/7/comments`)[0].body as { body: string }).body;

  test('applies the patch, pushes a branch signed as nightshift, opens the pull request and records it', async () => {
    leave(record({ repo: REPO, outcome: 'pr_opened', pullRequest: null }), patchFor(work, editA));
    const gh = fakeFetch(routes());

    await main();

    expect(branches()).toEqual(['agent/issue-7-42', 'main']);
    expect(git(origin, 'log', '-1', '--format=%an|%ae|%s', 'agent/issue-7-42').trim()).toBe(`nightshift|${COMMIT_EMAIL}|Add a thing (#7)`);
    expect(git(origin, 'log', '-1', '--format=%b', 'agent/issue-7-42')).toContain(`Run: https://github.com/mitthoma/pq-tracker/actions/runs/1`);
    expect(git(origin, 'show', 'agent/issue-7-42:src/a.ts')).toBe('export const a = 2;\n');
    expect(git(origin, 'show', 'agent/issue-7-42:src/a.test.ts')).toBe('test\n');

    const [pr] = gh.called('POST', `/repos/${REPO}/pulls`);
    expect(pr.body).toMatchObject({ title: 'Add a thing', head: 'agent/issue-7-42', base: 'main', draft: false });
    expect((pr.body as { body: string }).body).toMatch(/^Closes #7/);
    expect((pr.body as { body: string }).body).toContain('## What changed\nA thing.');

    expect(gh.called('POST', `/repos/${REPO}/actions/workflows/ci.yml/dispatches`)[0].body).toEqual({ ref: 'agent/issue-7-42' });

    const comment = commentBody(gh);
    expect(comment).toContain(`Pull request: https://github.com/${REPO}/pull/12`);
    expect(recordFromComment(comment)?.pullRequest).toBe(12);
    expect(gh.called('DELETE', `/repos/${REPO}/issues/7/labels/nightshift`)).toHaveLength(1);

    // The order matters: the pull request exists before the issue says where it is.
    expect(gh.calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      `POST /repos/${REPO}/pulls`,
      `POST /repos/${REPO}/actions/workflows/ci.yml/dispatches`,
      `POST /repos/${REPO}/issues/7/comments`,
      `DELETE /repos/${REPO}/issues/7/labels/nightshift`,
    ]);

    expect(readJsonFile<RunRecord>(path.join(runDir, 'run.json')).pullRequest).toBe(12);
    expect(readText(summaryFile)).toBe(`### #7: pr_opened\n\nhttps://github.com/${REPO}/pull/12\n`);
  });

  test('a run whose checks failed opens a draft', async () => {
    leave(record({ repo: REPO, outcome: 'pr_opened_checks_failed', pullRequest: null }), patchFor(work, editA));
    const gh = fakeFetch(routes());
    await main();
    expect(gh.called('POST', `/repos/${REPO}/pulls`)[0].body).toMatchObject({ draft: true });
  });

  test('does not take the agent job\'s word: a patch that touches a protected folder is refused', async () => {
    const patch = patchFor(work, () => write(work, { 'src/a.ts': 'x\n', '.github/workflows/ci.yml': 'name: owned\n' }));
    leave(record({ repo: REPO, outcome: 'pr_opened', pullRequest: null }), patch);
    const gh = fakeFetch(routes());

    await main();

    expect(branches()).toEqual(['main']);
    expect(gh.called('POST', `/repos/${REPO}/pulls`)).toHaveLength(0);
    expect(gh.called('POST', `/repos/${REPO}/actions/workflows/ci.yml/dispatches`)).toHaveLength(0);
    const comment = commentBody(gh);
    expect(comment).toContain('Blocked paths: `.github/workflows/ci.yml`');
    expect(recordFromComment(comment)).toMatchObject({ outcome: 'blocked_paths', blockedPaths: ['.github/workflows/ci.yml'], pullRequest: null });
    expect(git(work, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
    expect(console.log).toHaveBeenCalledWith('Refusing to push. Protected paths were changed: .github/workflows/ci.yml');
    expect(readText(summaryFile)).toBe('### #7: blocked_paths\n\nNo pull request.\n');
  });

  test('moving a protected file away counts as touching it', async () => {
    const patch = patchFor(work, () => git(work, 'mv', 'AGENTS.md', 'docs.md'));
    leave(record({ repo: REPO, outcome: 'pr_opened', pullRequest: null }), patch);
    const gh = fakeFetch(routes());

    await main();

    expect(branches()).toEqual(['main']);
    expect(gh.called('POST', `/repos/${REPO}/pulls`)).toHaveLength(0);
    expect(recordFromComment(commentBody(gh))).toMatchObject({ outcome: 'blocked_paths', blockedPaths: ['AGENTS.md'] });
  });

  test('with nothing changed, the issue gets the record and nothing is pushed', async () => {
    leave(record({ repo: REPO, outcome: 'no_change', pullRequest: null, ledger: null }), '');
    const gh = fakeFetch(routes());
    await main();
    expect(branches()).toEqual(['main']);
    expect(gh.calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([`POST /repos/${REPO}/issues/7/comments`, `DELETE /repos/${REPO}/issues/7/labels/nightshift`]);
    const comment = commentBody(gh);
    expect(comment).toContain('<details><summary>The agent\'s report</summary>');
    expect(comment).toContain(RECORD_OPEN);
  });

  test('a failed agent with a patch is still not published', async () => {
    leave(record({ repo: REPO, outcome: 'agent_failed', pullRequest: null }), patchFor(work, editA));
    const gh = fakeFetch(routes());
    await main();
    expect(branches()).toEqual(['main']);
    expect(gh.called('POST', `/repos/${REPO}/pulls`)).toHaveLength(0);
  });

  test('when the agent job left no record, a failed run is recorded from what the workflow knows', async () => {
    leave(null, null, null);
    const gh = fakeFetch(routes());
    await main();
    const recorded = recordFromComment(commentBody(gh));
    expect(recorded).toMatchObject({ repo: REPO, issue: { number: 7, title: 'Add a thing' }, trigger: 'schedule', outcome: 'agent_failed', startedAt: '2026-12-05T20:00:00Z' });
    expect(commentBody(gh)).toContain('_The agent did not produce a report._');
    expect(readJsonFile<RunRecord>(path.join(runDir, 'run.json')).outcome).toBe('agent_failed');
  });

  test('a run that never noted its start time uses the time of publishing', async () => {
    leave(null, null, null);
    delete process.env.STARTED_AT;
    const gh = fakeFetch(routes());
    await main();
    expect(Date.parse(recordFromComment(commentBody(gh))!.startedAt)).not.toBeNaN();
  });

  test('a CI workflow that cannot be started is noted, and the run is still recorded', async () => {
    leave(record({ repo: REPO, outcome: 'pr_opened', pullRequest: null }), patchFor(work, editA));
    const gh = fakeFetch({ ...routes(), [`POST /repos/${REPO}/actions/workflows/ci.yml/dispatches`]: { status: 404, text: 'Not Found' } });
    await main();
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/^Could not start ci\.yml on agent\/issue-7-42: GitHub POST .* answered 404/));
    expect(gh.called('POST', `/repos/${REPO}/issues/7/comments`)).toHaveLength(1);
  });

  test('with no CI workflow named, none is started', async () => {
    vi.stubEnv('CI_WORKFLOW', '');
    leave(record({ repo: REPO, outcome: 'pr_opened', pullRequest: null }), patchFor(work, editA));
    const gh = fakeFetch(routes());
    await main();
    expect(gh.calls.some((c) => c.url.pathname.includes('/dispatches'))).toBe(false);
  });

  test('a label that is already gone is not an error', async () => {
    leave(record({ repo: REPO, outcome: 'no_change', pullRequest: null }), null);
    fakeFetch({ ...routes(), [`DELETE /repos/${REPO}/issues/7/labels/nightshift`]: { status: 404, text: 'Label does not exist' } });
    await expect(main()).resolves.toBeUndefined();
  });

  test('failing to post the record is an error, so the run does not vanish quietly', async () => {
    leave(record({ repo: REPO, outcome: 'no_change', pullRequest: null }), null);
    fakeFetch({ ...routes(), [`POST /repos/${REPO}/issues/7/comments`]: { status: 403, text: 'Resource not accessible by integration' } });
    await expect(main()).rejects.toThrow(/answered 403/);
  });

  test('a pull request GitHub refuses is an error', async () => {
    leave(record({ repo: REPO, outcome: 'pr_opened', pullRequest: null }), patchFor(work, editA));
    fakeFetch({ ...routes(), [`POST /repos/${REPO}/pulls`]: { status: 422, text: 'A pull request already exists' } });
    await expect(main()).rejects.toThrow(/answered 422: A pull request already exists/);
  });

  test('without a job summary file, nothing is written there', async () => {
    vi.stubEnv('GITHUB_STEP_SUMMARY', '');
    leave(record({ repo: REPO, outcome: 'no_change', pullRequest: null }), null);
    fakeFetch(routes());
    await main();
    expect(fs.existsSync(summaryFile)).toBe(false);
  });
});
