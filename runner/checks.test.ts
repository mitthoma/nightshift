import path from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { main, runChecks } from './checks.ts';
import { readJsonFile, tempDir } from './test/helpers.ts';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('runChecks', () => {
  test('runs each command in a shell and records whether it passed', () => {
    const results = runChecks(['true', 'false', 'exit 3', 'test 1 -eq 1 && echo fine']);
    expect(results.map(({ name, ok }) => ({ name, ok }))).toEqual([
      { name: 'true', ok: true },
      { name: 'false', ok: false },
      { name: 'exit 3', ok: false },
      { name: 'test 1 -eq 1 && echo fine', ok: true },
    ]);
    for (const r of results) {
      expect(Number.isInteger(r.seconds)).toBe(true);
      expect(r.seconds).toBeGreaterThanOrEqual(0);
    }
  });

  test('a command that does not exist is a failed check, not a crash', () => {
    expect(runChecks(['definitely-not-a-command-nightshift'])[0].ok).toBe(false);
  });

  test('a failed check does not stop the ones after it', () => {
    expect(runChecks(['false', 'true']).map((r) => r.ok)).toEqual([false, true]);
  });

  test('folds each command into a log group and says how it went', () => {
    runChecks(['true', 'false']);
    expect(vi.mocked(console.log).mock.calls.map((c) => c[0])).toEqual(['\n::group::true', '::endgroup::', 'passed: true', '\n::group::false', '::endgroup::', 'FAILED: false']);
  });

  test('no commands, no results', () => {
    expect(runChecks([])).toEqual([]);
  });

  test('the time is rounded to whole seconds', () => {
    const [r] = runChecks(['sleep 0.6']);
    expect(Number.isInteger(r.seconds)).toBe(true);
    expect(r.seconds).toBeGreaterThanOrEqual(1);
  });
});

describe('main', () => {
  test('reads the commands from CHECKS, one per line, and writes the results to CHECKS_FILE', () => {
    const file = path.join(tempDir(), 'checks.json');
    vi.stubEnv('CHECKS', '  true \n\nfalse\n');
    vi.stubEnv('CHECKS_FILE', file);
    const results = main();
    expect(readJsonFile(file)).toEqual(results);
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ['true', true],
      ['false', false],
    ]);
  });

  test('without CHECKS it refuses to run, rather than reporting that nothing failed', () => {
    delete process.env.CHECKS;
    vi.stubEnv('CHECKS_FILE', path.join(tempDir(), 'checks.json'));
    expect(() => main()).toThrow('Missing environment variable CHECKS');
  });
});
