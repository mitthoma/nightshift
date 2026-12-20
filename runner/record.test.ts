import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { RunRecord } from './types.ts';
import { readJsonFile, readText, tempDir, write } from './test/helpers.ts';

// record.ts asks the installed Claude Code for its version. The tests decide what it answers.
const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:child_process')>()), execFileSync }));

const { decideOutcome, main, readAgentResult } = await import('./record.ts');

const pass = { name: 'npm test', ok: true, seconds: 1 };
const fail = { name: 'npm run lint', ok: false, seconds: 2 };

describe('decideOutcome', () => {
  test('a failed agent is a failed run, even with changes that were blocked', () => {
    expect(decideOutcome({ agentFailed: true, changed: ['.github/x'], blockedPaths: ['.github/x'], checks: [fail] })).toBe('agent_failed');
  });

  test('no change wins over failed checks, because there is nothing to open', () => {
    expect(decideOutcome({ agentFailed: false, changed: [], blockedPaths: [], checks: [fail] })).toBe('no_change');
  });

  test('a blocked path wins over failed checks', () => {
    expect(decideOutcome({ agentFailed: false, changed: ['a', 'b'], blockedPaths: ['b'], checks: [fail] })).toBe('blocked_paths');
  });

  test('one failed check among passing ones is enough for a draft', () => {
    expect(decideOutcome({ agentFailed: false, changed: ['a'], blockedPaths: [], checks: [pass, fail, pass] })).toBe('pr_opened_checks_failed');
  });

  test('a change with no checks configured opens a normal pull request', () => {
    expect(decideOutcome({ agentFailed: false, changed: ['a'], blockedPaths: [], checks: [] })).toBe('pr_opened');
  });
});

describe('readAgentResult', () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir();
  });
  const file = (content: string) => {
    const f = path.join(dir, 'agent.json');
    fs.writeFileSync(f, content);
    return f;
  };

  test('reads the single result object', () => {
    expect(readAgentResult(file('{"num_turns":3,"result":"done"}'))).toEqual({ num_turns: 3, result: 'done' });
  });

  test('from a list of messages, takes the last result', () => {
    const messages = [{ type: 'system' }, { type: 'result', result: 'first' }, { type: 'assistant' }, { type: 'result', result: 'last' }, null];
    expect(readAgentResult(file(JSON.stringify(messages)))).toEqual({ type: 'result', result: 'last' });
  });

  test('a list with no result in it is no result', () => {
    expect(readAgentResult(file('[{"type":"assistant"}]'))).toBeNull();
    expect(readAgentResult(file('[]'))).toBeNull();
  });

  test('a missing, empty or broken file is no result', () => {
    expect(readAgentResult(path.join(dir, 'missing.json'))).toBeNull();
    expect(readAgentResult(file(''))).toBeNull();
    expect(readAgentResult(file('{"num_turns":'))).toBeNull();
  });
});

describe('main', () => {
  let dir: string;
  const at = (name: string) => path.join(dir, name);

  beforeEach(() => {
    dir = tempDir();
    write(dir, { 'task.json': JSON.stringify({ repo: 'mitthoma/demo', number: 7, title: 'Add a thing' }) });
    for (const [k, v] of Object.entries({
      TASK_FILE: at('task.json'),
      AGENT_FILE: at('agent.json'),
      AGENT_EXIT: '0',
      CHANGED_FILE: at('changed.txt'),
      CHECKS_FILE: at('checks.json'),
      LEDGER_FILE: at('ledger.json'),
      RECORD_FILE: at('run.json'),
      REPORT_FILE: at('report.md'),
      PROTECTED_PATHS: '.github/\nAGENTS.md\n',
      TRIGGER: 'schedule',
      STARTED_AT: '2026-12-05T20:00:00Z',
      RUN_URL: 'https://github.com/mitthoma/demo/actions/runs/9',
      MODEL: '',
    })) vi.stubEnv(k, v);
    execFileSync.mockReset();
    execFileSync.mockReturnValue('2.1.400 (Claude Code)\n');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  const agent = (result: object) => fs.writeFileSync(at('agent.json'), JSON.stringify(result));
  const ledger = { filesChanged: 1, linesAdded: 2, linesRemoved: 0, testLinesAdded: 1, dependenciesAdded: [], duplicateBlocksBefore: 0, duplicateBlocksAfter: 0, escapeHatchesAdded: 0, todosAdded: 0, largestFileLines: 9 };

  test('assembles the record from what the agent job left behind', () => {
    agent({ num_turns: 12, total_cost_usd: 0.123456, result: '  ## What changed\nStuff.\n\n', permission_denials: [{}, {}], modelUsage: { 'claude-x': {} } });
    write(dir, { 'changed.txt': 'src/a.ts\nsrc/a.test.ts\n', 'checks.json': JSON.stringify([pass]), 'ledger.json': JSON.stringify(ledger) });

    const returned = main();
    const written = readJsonFile<RunRecord>(at('run.json'));
    expect(written).toEqual(returned);
    expect(written).toMatchObject({
      schema: 1,
      repo: 'mitthoma/demo',
      issue: { number: 7, title: 'Add a thing' },
      trigger: 'schedule',
      startedAt: '2026-12-05T20:00:00Z',
      runUrl: 'https://github.com/mitthoma/demo/actions/runs/9',
      agent: { tool: 'claude-code', version: '2.1.400 (Claude Code)', model: 'claude-x', turns: 12, costUsd: 0.1235, failed: false, deniedToolCalls: 2 },
      checks: [pass],
      ledger,
      outcome: 'pr_opened',
      blockedPaths: [],
      pullRequest: null,
    });
    expect(Date.parse(written.finishedAt)).not.toBeNaN();
    expect(readText(at('report.md'))).toBe('## What changed\nStuff.');
    expect(execFileSync).toHaveBeenCalledWith('claude', ['--version'], { encoding: 'utf8' });
    expect(console.log).toHaveBeenCalledWith('Outcome: pr_opened');
  });

  test('a model asked for by name is recorded over the one the tool reports', () => {
    vi.stubEnv('MODEL', 'opus');
    agent({ modelUsage: { 'claude-x': {} } });
    expect(main().agent.model).toBe('opus');
  });

  test('with no model named or reported, the model is "default"', () => {
    agent({});
    expect(main().agent.model).toBe('default');
  });

  test('anything but a schedule counts as started by hand', () => {
    agent({});
    vi.stubEnv('TRIGGER', 'workflow_dispatch');
    expect(main().trigger).toBe('manual');
    delete process.env.TRIGGER;
    expect(main().trigger).toBe('manual');
  });

  test('a non-zero exit is a failed agent, whatever the result says', () => {
    agent({ is_error: false, result: 'all good' });
    write(dir, { 'changed.txt': 'src/a.ts\n' });
    vi.stubEnv('AGENT_EXIT', '1');
    const r = main();
    expect(r.agent.failed).toBe(true);
    expect(r.outcome).toBe('agent_failed');
  });

  test('an exit code that was never recorded counts as a failure', () => {
    agent({});
    delete process.env.AGENT_EXIT;
    expect(main().agent.failed).toBe(true);
  });

  test('is_error from the tool is a failed agent', () => {
    agent({ is_error: true });
    expect(main().outcome).toBe('agent_failed');
  });

  test('no agent output at all: failed, with no cost, no turns, and a report that says so', () => {
    const r = main();
    expect(r.agent).toMatchObject({ failed: true, turns: null, costUsd: null, deniedToolCalls: 0, model: 'default' });
    expect(r.checks).toEqual([]);
    expect(r.ledger).toBeNull();
    expect(readText(at('report.md'))).toBe('_The agent did not produce a report._');
  });

  test('a report of only whitespace is no report', () => {
    agent({ result: ' \n ' });
    main();
    expect(readText(at('report.md'))).toBe('_The agent did not produce a report._');
  });

  test('a cost that is not a number is recorded as unknown', () => {
    agent({ total_cost_usd: '0.5' });
    expect(main().agent.costUsd).toBeNull();
  });

  test('changes to protected paths are listed and block the run', () => {
    agent({});
    write(dir, { 'changed.txt': 'src/a.ts\n.github/workflows/ci.yml\nAGENTS.md\n\n', 'checks.json': JSON.stringify([pass]) });
    const r = main();
    expect(r.blockedPaths).toEqual(['.github/workflows/ci.yml', 'AGENTS.md']);
    expect(r.outcome).toBe('blocked_paths');
  });

  test('with no protected paths set, nothing is blocked', () => {
    agent({});
    delete process.env.PROTECTED_PATHS;
    write(dir, { 'changed.txt': '.github/workflows/ci.yml\n' });
    expect(main().blockedPaths).toEqual([]);
  });

  test('a failed check makes it a draft', () => {
    agent({});
    write(dir, { 'changed.txt': 'src/a.ts\n', 'checks.json': JSON.stringify([pass, fail]) });
    expect(main().outcome).toBe('pr_opened_checks_failed');
  });

  test('an empty change list is no change', () => {
    agent({});
    write(dir, { 'changed.txt': '\n' });
    expect(main().outcome).toBe('no_change');
  });

  test('when Claude Code cannot say its version, the record is still written', () => {
    execFileSync.mockImplementation(() => {
      throw new Error('spawn claude ENOENT');
    });
    agent({});
    expect(main().agent.version).toBe('unknown');
    expect(fs.existsSync(at('run.json'))).toBe(true);
  });

  test('a missing task file is an error', () => {
    vi.stubEnv('TASK_FILE', at('nope.json'));
    expect(() => main()).toThrow(/ENOENT/);
  });
});
