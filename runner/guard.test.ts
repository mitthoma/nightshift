import { describe, expect, test } from 'vitest';
import { blocked } from './guard.ts';

describe('blocked', () => {
  test('no rules block nothing', () => {
    expect(blocked(['.github/workflows/ci.yml', 'AGENTS.md'], [])).toEqual([]);
    expect(blocked(['AGENTS.md'], ['', '   ', '\t'])).toEqual([]);
  });

  test('no changes, nothing blocked', () => {
    expect(blocked([], ['.github/'])).toEqual([]);
  });

  test('rules are trimmed, so a rule list read from a multi-line input works', () => {
    expect(blocked(['AGENTS.md', '.github/x.yml'], ' AGENTS.md \n  .github/ '.split('\n'))).toEqual(['AGENTS.md', '.github/x.yml']);
  });

  test('a folder rule does not catch a folder that only starts with the same letters', () => {
    expect(blocked(['.githubx/a.yml', '.github', '.github/a.yml'], ['.github/'])).toEqual(['.github/a.yml']);
  });

  test('a file rule matches that path only, not a folder of the same name or a file elsewhere', () => {
    expect(blocked(['AGENTS.md', 'AGENTS.md.bak', 'docs/AGENTS.md', 'AGENTS.md/x'], ['AGENTS.md'])).toEqual(['AGENTS.md']);
  });

  test('matching is case-sensitive, as git paths are', () => {
    expect(blocked(['agents.md', '.GitHub/x'], ['AGENTS.md', '.github/'])).toEqual([]);
  });

  test('keeps the order of the changed paths and reports each once', () => {
    expect(blocked(['z/AGENTS.md', 'AGENTS.md', '.github/b', '.github/a'], ['.github/', 'AGENTS.md', '.github/'])).toEqual(['AGENTS.md', '.github/b', '.github/a']);
  });
});
