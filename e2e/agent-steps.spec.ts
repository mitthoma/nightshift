// The scripts the agent job runs around the agent itself. They need no
// network and no credentials: write the prompt, run the checks, measure the
// change, write the record.

import fs from 'node:fs';
import path from 'node:path';
import { git, targetRepo, writeFiles } from './support/git.ts';
import { expect, test } from './support/fixtures.ts';

/** A stand-in for the installed Claude Code, which record.ts asks for its version. */
function fakeClaude(dir: string, version = '2.1.400 (Claude Code)'): string {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 });
  return `${bin}:${process.env.PATH}`;
}

test.describe('prompt', () => {
  test('writes the prompt for the picked issue, with the checks to run', async ({ run, workdir, github }) => {
    fs.writeFileSync(path.join(workdir, 'task.json'), JSON.stringify({ repo: 'mitthoma/demo', number: 7, title: 'Add a thing', body: 'Make it so.\n\nWith a test.' }));

    const result = await run('prompt', { TASK_FILE: path.join(workdir, 'task.json'), PROMPT_FILE: path.join(workdir, 'prompt.md'), CHECKS: 'npm run lint\nnpm test\n' });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('Wrote the prompt for #7.');
    const prompt = fs.readFileSync(path.join(workdir, 'prompt.md'), 'utf8');
    expect(prompt).toContain('You are working alone in a checkout of mitthoma/demo.');
    expect(prompt).toContain('Your task is issue #7');
    expect(prompt).toContain('Before you finish, run each of these and fix what they report:\n- npm run lint\n- npm test\n');
    expect(prompt.endsWith('<issue>\n# Add a thing\n\nMake it so.\n\nWith a test.\n</issue>\n')).toBe(true);
    expect(github.seen).toEqual([]);
  });

  test('without a task file the step fails', async ({ run, workdir }) => {
    const result = await run('prompt', { TASK_FILE: path.join(workdir, 'none.json'), PROMPT_FILE: path.join(workdir, 'prompt.md'), CHECKS: '' });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('ENOENT');
    expect(fs.existsSync(path.join(workdir, 'prompt.md'))).toBe(false);
  });
});

test.describe('checks', () => {
  test('runs every check even after one fails, folds each into a log group, and writes the results', async ({ run, workdir }) => {
    const result = await run('checks', { CHECKS: 'echo lint ok\nsh -c "echo tests failed >&2; exit 2"\ntest -d .\n', CHECKS_FILE: path.join(workdir, 'checks.json') });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('::group::echo lint ok\nlint ok\n::endgroup::\npassed: echo lint ok');
    expect(result.stdout).toContain('FAILED: sh -c "echo tests failed >&2; exit 2"');
    expect(result.stderr).toContain('tests failed');
    const checks = JSON.parse(fs.readFileSync(path.join(workdir, 'checks.json'), 'utf8'));
    expect(checks.map((c: { name: string; ok: boolean }) => [c.name, c.ok])).toEqual([
      ['echo lint ok', true],
      ['sh -c "echo tests failed >&2; exit 2"', false],
      ['test -d .', true],
    ]);
    for (const c of checks) expect(Number.isInteger(c.seconds)).toBe(true);
  });

  test('the checks run in the repository being checked', async ({ run, workdir }) => {
    const repo = path.join(workdir, 'repo');
    writeFiles(repo, { 'package.json': '{}' });

    const result = await run('checks', { CHECKS: 'test -f package.json', CHECKS_FILE: path.join(workdir, 'checks.json') }, repo);

    expect(result.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(workdir, 'checks.json'), 'utf8'))[0].ok).toBe(true);
  });
});

test.describe('ledger', () => {
  test('measures the staged change the same way every time', async ({ run, workdir }) => {
    const { work } = targetRepo(workdir, {
      'package.json': '{"dependencies":{"next":"1"}}\n',
      'src/a.ts': 'export const a = 1;\n',
    });
    writeFiles(work, {
      'package.json': '{"dependencies":{"next":"1","left-pad":"1"}}\n',
      'src/a.ts': 'export const a = 1;\n// @ts-ignore\nexport const b: any = 2; // TODO\n',
      'src/a.test.ts': 'one\ntwo\nthree\n',
    });
    git(work, 'add', '-A');

    const result = await run('ledger', { LEDGER_FILE: path.join(workdir, 'ledger.json') }, work);

    expect(result.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(workdir, 'ledger.json'), 'utf8'))).toEqual({
      filesChanged: 3,
      linesAdded: 1 + 2 + 3,
      linesRemoved: 1,
      testLinesAdded: 3,
      dependenciesAdded: ['left-pad'],
      duplicateBlocksBefore: 0,
      duplicateBlocksAfter: 0,
      escapeHatchesAdded: 2,
      todosAdded: 1,
      largestFileLines: 4,
    });
  });

  test('outside a git repository the step fails', async ({ run, workdir }) => {
    const result = await run('ledger', { LEDGER_FILE: path.join(workdir, 'ledger.json'), GIT_CEILING_DIRECTORIES: path.dirname(workdir) });

    expect(result.code).not.toBe(0);
    expect(fs.existsSync(path.join(workdir, 'ledger.json'))).toBe(false);
  });
});

test.describe('record', () => {
  const files = (dir: string) => ({
    TASK_FILE: path.join(dir, 'task.json'),
    AGENT_FILE: path.join(dir, 'agent.json'),
    CHANGED_FILE: path.join(dir, 'changed.txt'),
    CHECKS_FILE: path.join(dir, 'checks.json'),
    LEDGER_FILE: path.join(dir, 'ledger.json'),
    RECORD_FILE: path.join(dir, 'run.json'),
    REPORT_FILE: path.join(dir, 'report.md'),
    STARTED_AT: '2026-12-05T06:17:00Z',
    RUN_URL: 'https://github.com/mitthoma/demo/actions/runs/5',
    PROTECTED_PATHS: '.github/\nAGENTS.md\n',
  });

  test.beforeEach(({ workdir }) => {
    fs.writeFileSync(path.join(workdir, 'task.json'), JSON.stringify({ repo: 'mitthoma/demo', number: 7, title: 'Add a thing' }));
  });

  test('a good run: the record holds the agent\'s numbers, the checks, the ledger and the outcome', async ({ run, workdir }) => {
    fs.writeFileSync(path.join(workdir, 'agent.json'), JSON.stringify({ type: 'result', is_error: false, num_turns: 18, total_cost_usd: 0.41237, result: '## What changed\nIt.', permission_denials: [{ tool: 'Bash' }], modelUsage: { 'claude-sonnet': {} } }));
    fs.writeFileSync(path.join(workdir, 'changed.txt'), 'src/a.ts\n');
    fs.writeFileSync(path.join(workdir, 'checks.json'), JSON.stringify([{ name: 'npm test', ok: true, seconds: 3 }]));
    fs.writeFileSync(path.join(workdir, 'ledger.json'), JSON.stringify({ filesChanged: 1 }));

    const result = await run('record', { ...files(workdir), AGENT_EXIT: '0', TRIGGER: 'schedule', PATH: fakeClaude(workdir) });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('Outcome: pr_opened');
    const record = JSON.parse(fs.readFileSync(path.join(workdir, 'run.json'), 'utf8'));
    expect(record).toMatchObject({
      schema: 1,
      repo: 'mitthoma/demo',
      issue: { number: 7, title: 'Add a thing' },
      trigger: 'schedule',
      agent: { tool: 'claude-code', version: '2.1.400 (Claude Code)', model: 'claude-sonnet', turns: 18, costUsd: 0.4124, failed: false, deniedToolCalls: 1 },
      checks: [{ name: 'npm test', ok: true, seconds: 3 }],
      ledger: { filesChanged: 1 },
      outcome: 'pr_opened',
      blockedPaths: [],
      pullRequest: null,
    });
    expect(fs.readFileSync(path.join(workdir, 'report.md'), 'utf8')).toBe('## What changed\nIt.');
  });

  test('the agent crashed and left nothing: a failed run, recorded anyway', async ({ run, workdir }) => {
    const result = await run('record', { ...files(workdir), AGENT_EXIT: '137', TRIGGER: 'workflow_dispatch', PATH: '/usr/bin:/bin' });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('Outcome: agent_failed');
    const record = JSON.parse(fs.readFileSync(path.join(workdir, 'run.json'), 'utf8'));
    expect(record).toMatchObject({ trigger: 'manual', agent: { version: 'unknown', failed: true, turns: null, costUsd: null }, checks: [], ledger: null });
    expect(fs.readFileSync(path.join(workdir, 'report.md'), 'utf8')).toBe('_The agent did not produce a report._');
  });

  test('a change to a protected path is blocked in the record', async ({ run, workdir }) => {
    fs.writeFileSync(path.join(workdir, 'agent.json'), JSON.stringify({ result: 'done' }));
    fs.writeFileSync(path.join(workdir, 'changed.txt'), 'src/a.ts\nAGENTS.md\n.github/workflows/ci.yml\n');

    const result = await run('record', { ...files(workdir), AGENT_EXIT: '0', PATH: fakeClaude(workdir) });

    expect(result.stdout.trim()).toBe('Outcome: blocked_paths');
    expect(JSON.parse(fs.readFileSync(path.join(workdir, 'run.json'), 'utf8')).blockedPaths).toEqual(['AGENTS.md', '.github/workflows/ci.yml']);
  });
});
