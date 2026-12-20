// The publish job: the only step that writes to the target repo. It applies
// the agent's patch, pushes a branch, opens the pull request and records the run.

import fs from 'node:fs';
import path from 'node:path';
import { branches, git, targetRepo, writeFiles } from './support/git.ts';
import { expect, runRecord, test } from './support/fixtures.ts';

const REPO = 'mitthoma/demo';
const START = {
  'README.md': '# demo\n',
  'AGENTS.md': 'Rules for agents.\n',
  'src/sum.ts': 'export const sum = (a: number, b: number) => a + b;\n',
  '.github/workflows/ci.yml': 'name: CI\n',
};

function setup(workdir: string) {
  const { work, origin } = targetRepo(workdir, START);
  const runDir = path.join(workdir, 'run');
  fs.mkdirSync(runDir);
  return { work, origin, runDir };
}

/** The patch an agent's edits make, as the agent job's "Stage the change" step writes it. */
function patchFrom(work: string, edit: () => void): string {
  edit();
  git(work, 'add', '-A');
  const patch = git(work, 'diff', '--cached', '--binary');
  git(work, 'reset', '--quiet', '--hard');
  git(work, 'clean', '-fdq');
  return patch;
}

function routes(github: import('./support/fake-github.ts').FakeGitHub) {
  return github
    .on('POST', `/repos/${REPO}/pulls`, { status: 201, json: { number: 31, html_url: `https://github.com/${REPO}/pull/31` } })
    .on('POST', `/repos/${REPO}/actions/workflows/ci.yml/dispatches`, { status: 204 })
    .on('POST', `/repos/${REPO}/issues/7/comments`, { status: 201, json: { id: 1 } })
    .on('DELETE', `/repos/${REPO}/issues/7/labels/nightshift`, { json: [] });
}

const publishEnv = (runDir: string) => ({
  REPO,
  RUN_DIR: runDir,
  RUN_NUMBER: '88',
  ISSUE_NUMBER: '7',
  ISSUE_TITLE: 'Add a thing',
  BASE_BRANCH: 'main',
  PROTECTED_PATHS: '.github/\nAGENTS.md\n',
  CI_WORKFLOW: 'ci.yml',
  TRIGGER: 'schedule',
  STARTED_AT: '2026-12-05T06:17:00Z',
  RUN_URL: `https://github.com/${REPO}/actions/runs/5`,
});

const recordIn = (comment: string) => JSON.parse(comment.slice(comment.lastIndexOf('<!-- nightshift:run') + '<!-- nightshift:run'.length, comment.lastIndexOf('nightshift:run -->')));

test.describe('publish', () => {
  test('a clean change: pushes a branch signed as nightshift, opens the pull request, starts CI, records the run', async ({ github, run, workdir, actions }) => {
    const { work, origin, runDir } = setup(workdir);
    fs.writeFileSync(path.join(runDir, 'change.patch'), patchFrom(work, () => writeFiles(work, { 'src/sum.ts': 'export const sum = (...n: number[]) => n.reduce((a, b) => a + b, 0);\n', 'src/sum.test.ts': 'test\n' })));
    fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify(runRecord({ repo: REPO, pullRequest: null })));
    fs.writeFileSync(path.join(runDir, 'report.md'), '## What changed\nsum takes any number of arguments.');
    routes(github);

    const result = await run('publish', publishEnv(runDir), work);

    expect(result.stderr).not.toMatch(/error|fatal/i);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`Opened https://github.com/${REPO}/pull/31`);

    expect(branches(origin)).toEqual(['agent/issue-7-88', 'main']);
    expect(git(origin, 'log', '-1', '--format=%an <%ae>%n%s', 'agent/issue-7-88').trim()).toBe(
      'nightshift <41898282+github-actions[bot]@users.noreply.github.com>\nAdd a thing (#7)',
    );
    expect(git(origin, 'show', 'agent/issue-7-88:src/sum.test.ts')).toBe('test\n');
    expect(git(origin, 'rev-list', '--count', 'main..agent/issue-7-88').trim()).toBe('1');

    expect(github.log()).toEqual([
      `POST /repos/${REPO}/pulls`,
      `POST /repos/${REPO}/actions/workflows/ci.yml/dispatches`,
      `POST /repos/${REPO}/issues/7/comments`,
      `DELETE /repos/${REPO}/issues/7/labels/nightshift`,
    ]);
    const [pr] = github.requests('POST', `/repos/${REPO}/pulls`);
    expect(pr.headers.authorization).toBe('Bearer e2e-token');
    expect(pr.headers['content-type']).toBe('application/json');
    expect(pr.body).toMatchObject({ title: 'Add a thing', head: 'agent/issue-7-88', base: 'main', draft: false });
    expect(pr.body.body).toMatch(/^Closes #7\n/);
    expect(pr.body.body).toContain('sum takes any number of arguments.');
    expect(github.requests('POST', `/repos/${REPO}/actions/workflows/ci.yml/dispatches`)[0].body).toEqual({ ref: 'agent/issue-7-88' });

    const comment = github.requests('POST', `/repos/${REPO}/issues/7/comments`)[0].body.body as string;
    expect(comment).toContain(`Pull request: https://github.com/${REPO}/pull/31`);
    expect(recordIn(comment)).toMatchObject({ outcome: 'pr_opened', pullRequest: 31 });
    expect(JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8')).pullRequest).toBe(31);
    expect(actions.summaryText()).toBe(`### #7: pr_opened\n\nhttps://github.com/${REPO}/pull/31\n`);
  });

  test('failed checks: the pull request is a draft', async ({ github, run, workdir }) => {
    const { work, runDir } = setup(workdir);
    fs.writeFileSync(path.join(runDir, 'change.patch'), patchFrom(work, () => writeFiles(work, { 'src/sum.ts': 'broken\n' })));
    fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify(runRecord({ repo: REPO, outcome: 'pr_opened_checks_failed', pullRequest: null })));
    routes(github);

    const result = await run('publish', publishEnv(runDir), work);

    expect(result.code).toBe(0);
    expect(github.requests('POST', `/repos/${REPO}/pulls`)[0].body.draft).toBe(true);
  });

  for (const [name, edit, blocked] of [
    ['a workflow file', (work: string) => writeFiles(work, { '.github/workflows/ci.yml': 'name: owned\n' }), ['.github/workflows/ci.yml']],
    ['the rules file', (work: string) => writeFiles(work, { 'AGENTS.md': 'New rules.\n' }), ['AGENTS.md']],
    ['the rules file, by moving it away', (work: string) => git(work, 'mv', 'AGENTS.md', 'old-rules.md'), ['AGENTS.md']],
    ['a new file in .github/', (work: string) => writeFiles(work, { '.github/CODEOWNERS': '* @someone\n' }), ['.github/CODEOWNERS']],
  ] as const) {
    test(`a change to ${name} is refused: nothing is pushed and the issue says why`, async ({ github, run, workdir, actions }) => {
      const { work, origin, runDir } = setup(workdir);
      // The agent job's record says all is well. The publish job checks the patch itself.
      fs.writeFileSync(path.join(runDir, 'change.patch'), patchFrom(work, () => { writeFiles(work, { 'src/ok.ts': 'ok\n' }); edit(work); }));
      fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify(runRecord({ repo: REPO, pullRequest: null })));
      routes(github);

      const result = await run('publish', publishEnv(runDir), work);

      expect(result.code).toBe(0);
      expect(result.stdout).toContain(`Refusing to push. Protected paths were changed: ${blocked.join(', ')}`);
      expect(branches(origin)).toEqual(['main']);
      expect(github.log()).toEqual([`POST /repos/${REPO}/issues/7/comments`, `DELETE /repos/${REPO}/issues/7/labels/nightshift`]);
      const comment = github.requests('POST', `/repos/${REPO}/issues/7/comments`)[0].body.body as string;
      expect(comment).toContain(`Blocked paths: ${blocked.map((p) => `\`${p}\``).join(', ')}`);
      expect(recordIn(comment)).toMatchObject({ outcome: 'blocked_paths', blockedPaths: blocked, pullRequest: null });
      expect(actions.summaryText()).toBe('### #7: blocked_paths\n\nNo pull request.\n');
    });
  }

  test('the agent job died before writing a record: a failed run is still recorded on the issue', async ({ github, run, workdir }) => {
    const { work, origin, runDir } = setup(workdir);
    routes(github);

    const result = await run('publish', publishEnv(runDir), work);

    expect(result.code).toBe(0);
    expect(branches(origin)).toEqual(['main']);
    const comment = github.requests('POST', `/repos/${REPO}/issues/7/comments`)[0].body.body as string;
    expect(comment.split('\n')[0]).toBe('**nightshift run:** The agent crashed, timed out or ran out of budget.');
    expect(comment).toContain('_The agent did not produce a report._');
    expect(recordIn(comment)).toMatchObject({ repo: REPO, issue: { number: 7, title: 'Add a thing' }, outcome: 'agent_failed', trigger: 'schedule', agent: { failed: true, costUsd: null } });
  });

  test('the label is already gone: still a success', async ({ github, run, workdir }) => {
    const { work, runDir } = setup(workdir);
    fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify(runRecord({ repo: REPO, outcome: 'no_change', pullRequest: null })));
    routes(github).on('DELETE', `/repos/${REPO}/issues/7/labels/nightshift`, { status: 404, json: { message: 'Label does not exist' } });

    const result = await run('publish', publishEnv(runDir), work);

    expect(result.code).toBe(0);
  });

  test('CI cannot be started on the branch: noted in the log, and the run is still recorded', async ({ github, run, workdir }) => {
    const { work, runDir } = setup(workdir);
    fs.writeFileSync(path.join(runDir, 'change.patch'), patchFrom(work, () => writeFiles(work, { 'src/x.ts': 'x\n' })));
    fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify(runRecord({ repo: REPO, pullRequest: null })));
    routes(github).on('POST', `/repos/${REPO}/actions/workflows/ci.yml/dispatches`, { status: 422, json: { message: 'Workflow does not have workflow_dispatch trigger' } });

    const result = await run('publish', publishEnv(runDir), work);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Could not start ci.yml on agent/issue-7-88: GitHub POST');
    expect(github.requests('POST', `/repos/${REPO}/issues/7/comments`)).toHaveLength(1);
  });

  test('GitHub refuses the pull request: the job fails loudly', async ({ github, run, workdir }) => {
    const { work, runDir } = setup(workdir);
    fs.writeFileSync(path.join(runDir, 'change.patch'), patchFrom(work, () => writeFiles(work, { 'src/x.ts': 'x\n' })));
    fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify(runRecord({ repo: REPO, pullRequest: null })));
    routes(github).on('POST', `/repos/${REPO}/pulls`, { status: 422, json: { message: 'Validation Failed', errors: [{ message: 'A pull request already exists' }] } });

    const result = await run('publish', publishEnv(runDir), work);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`GitHub POST /repos/${REPO}/pulls answered 422`);
    expect(result.stderr).toContain('A pull request already exists');
  });

  test('a patch that no longer applies fails the job before anything is pushed', async ({ github, run, workdir }) => {
    const { work, origin, runDir } = setup(workdir);
    fs.writeFileSync(path.join(runDir, 'change.patch'), 'diff --git a/src/gone.ts b/src/gone.ts\n--- a/src/gone.ts\n+++ b/src/gone.ts\n@@ -1 +1 @@\n-old\n+new\n');
    fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify(runRecord({ repo: REPO, pullRequest: null })));
    routes(github);

    const result = await run('publish', publishEnv(runDir), work);

    expect(result.code).toBe(1);
    expect(branches(origin)).toEqual(['main']);
    expect(github.seen).toEqual([]);
  });
});
