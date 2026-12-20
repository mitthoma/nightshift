import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { addedLines, countEscapeHatches, countTodos, dependenciesAdded, duplicateBlocks, main, measure, parseNumstat } from './ledger.ts';
import { git, inDir, readJsonFile, repoWith, write } from './test/helpers.ts';

describe('parseNumstat', () => {
  test('nothing in, nothing out', () => {
    expect(parseNumstat('')).toEqual([]);
    expect(parseNumstat('\n\n')).toEqual([]);
  });

  test('a rename keeps git\'s arrow form as the path', () => {
    expect(parseNumstat('3\t1\tsrc/{a.ts => b.ts}\n')).toEqual([{ path: 'src/{a.ts => b.ts}', added: 3, removed: 1 }]);
  });
});

describe('addedLines', () => {
  test('ignores the header, removed lines and context, and keeps an added blank line', () => {
    const diff = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,3 @@', '-gone', '+', '+kept', ' context'].join('\n');
    expect(addedLines(diff)).toEqual(['', 'kept']);
  });

  test('an empty diff adds nothing', () => {
    expect(addedLines('')).toEqual([]);
  });
});

describe('countEscapeHatches', () => {
  test.each<[string, number]>([
    ['// @ts-ignore', 1],
    ['// @ts-expect-error: wrong on purpose', 1],
    ['// @ts-nocheck', 1],
    ['// eslint-disable-next-line no-console', 1],
    ['/* eslint-disable */', 1],
    ['const x = value as any;', 1],
    ['function f(x: any) {}', 1],
    ['let y:any = 1;', 1],
    ['const anyway = 1;', 0],
    ['cast(x as anyone)', 0],
    ['const company: Company = c;', 0],
    ['type T = Array<unknown>;', 0],
  ])('%s counts %i', (line, expected) => {
    expect(countEscapeHatches([line])).toBe(expected);
  });

  test('a line with two hatches counts once', () => {
    expect(countEscapeHatches(['// @ts-ignore as any'])).toBe(1);
  });
});

describe('countTodos', () => {
  test.each<[string, number]>([
    ['// TODO: later', 1],
    ['// FIXME', 1],
    ['/* HACK */', 1],
    ['// XXX', 1],
    ['// todo lower case', 0],
    ['const TODOs = [];', 0],
    ['const MYTODO = 1;', 0],
  ])('%s counts %i', (line, expected) => {
    expect(countTodos([line])).toBe(expected);
  });
});

describe('dependenciesAdded', () => {
  test('a removed or upgraded dependency is not a new one', () => {
    const before = JSON.stringify({ dependencies: { a: '1', b: '1' } });
    const after = JSON.stringify({ dependencies: { a: '2' } });
    expect(dependenciesAdded(before, after)).toEqual([]);
  });

  test('moving a package between lists is not adding it', () => {
    expect(dependenciesAdded(JSON.stringify({ dependencies: { a: '1' } }), JSON.stringify({ devDependencies: { a: '1' } }))).toEqual([]);
  });

  test('no package.json before or after', () => {
    expect(dependenciesAdded(null, null)).toEqual([]);
    expect(dependenciesAdded(JSON.stringify({ dependencies: { a: '1' } }), null)).toEqual([]);
    expect(dependenciesAdded('{}', '{}')).toEqual([]);
  });

  test('a broken package.json is an error, not a guess', () => {
    expect(() => dependenciesAdded('{', '{}')).toThrow(SyntaxError);
  });
});

describe('duplicateBlocks', () => {
  const six = ['a = 1;', 'b = 2;', 'c = 3;', 'd = 4;', 'e = 5;', 'f = 6;'];

  test('fewer than six meaningful lines can never repeat', () => {
    const five = six.slice(0, 5).join('\n');
    expect(duplicateBlocks(new Map([['a.ts', five], ['b.ts', five]]))).toBe(0);
  });

  test('a block in three places counts twice', () => {
    const block = six.join('\n');
    expect(duplicateBlocks(new Map([['a.ts', block], ['b.ts', block], ['c.ts', block]]))).toBe(2);
  });

  test('a block repeated inside one file counts', () => {
    expect(duplicateBlocks(new Map([['a.ts', [...six, ...six].join('\n')]]))).toBe(1);
  });

  test('indentation, blank lines, braces and imports do not make code different or the same', () => {
    const plain = six.join('\n');
    const noisy = ['import x from "x";', '', ...six.map((l) => `    ${l}`), '};', 'export * from "y";'].join('\n');
    expect(duplicateBlocks(new Map([['a.ts', plain], ['b.ts', noisy]]))).toBe(1);
    const sameOpening = ['import a from "a";', 'import b from "b";', '{', '}', '(', ')', ';', ','].join('\n');
    expect(duplicateBlocks(new Map([['a.ts', sameOpening], ['b.ts', sameOpening]]))).toBe(0);
  });

  test('no files, no repeats', () => {
    expect(duplicateBlocks(new Map())).toBe(0);
  });
});

describe('measure', () => {
  let dir: string;
  const block = ['const one = 1;', 'const two = 2;', 'const three = one + two;', 'log(three);', 'save(three);', 'finish();'].join('\n');

  beforeEach(() => {
    dir = repoWith({
      'package.json': JSON.stringify({ dependencies: { next: '1' } }),
      'package-lock.json': '{}\n',
      'src/a.ts': `${block}\n`,
      'src/big.css': 'a{}\n'.repeat(3),
      'README.md': 'hello\n',
    });
    inDir(dir);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  test('measures the staged change against HEAD', () => {
    write(dir, {
      'package.json': JSON.stringify({ dependencies: { next: '1', zod: '3' }, devDependencies: { vitest: '5' } }),
      'package-lock.json': '{\n"lots": "of lines"\n}\n'.repeat(50),
      'src/a.ts': `${block}\nconst x = y as any; // TODO tidy\n`,
      'src/a.test.ts': 'test one\ntest two\n',
      'src/copy.ts': `${block}\n`,
      'logo.png': Buffer.from([0, 1, 2, 0]).toString('binary'),
    });
    fs.rmSync(path.join(dir, 'README.md'));
    git(dir, 'add', '-A');

    expect(measure()).toEqual({
      // Every file counts here, the lockfile and the binary included.
      filesChanged: 7,
      // package.json 1+1, src/a.ts 1, src/a.test.ts 2, src/copy.ts 6, README.md -1. Not the lockfile.
      linesAdded: 1 + 1 + 2 + 6,
      linesRemoved: 1 + 1,
      testLinesAdded: 2,
      dependenciesAdded: ['vitest', 'zod'],
      duplicateBlocksBefore: 0,
      duplicateBlocksAfter: 1,
      escapeHatchesAdded: 1,
      todosAdded: 1,
      // src/copy.ts and src/a.ts are 7 lines with the trailing newline; a.ts now 8.
      largestFileLines: 8,
    });
  });

  test('unstaged edits are not measured', () => {
    write(dir, { 'src/a.ts': 'changed but not staged\n' });
    expect(measure()).toMatchObject({ filesChanged: 0, linesAdded: 0, linesRemoved: 0, largestFileLines: 0 });
  });

  test('deleting package.json adds no dependencies', () => {
    git(dir, 'rm', '--quiet', 'package.json');
    expect(measure()).toMatchObject({ filesChanged: 1, linesRemoved: 1, dependenciesAdded: [] });
  });

  test('a repo with no package.json at all still measures', () => {
    git(dir, 'rm', '--quiet', 'package.json');
    git(dir, 'commit', '--quiet', '-m', 'no package');
    write(dir, { 'src/new.ts': 'x\n' });
    git(dir, 'add', '-A');
    expect(measure()).toMatchObject({ filesChanged: 1, linesAdded: 1, dependenciesAdded: [], largestFileLines: 2 });
  });

  test('main writes the ledger to LEDGER_FILE', () => {
    const file = path.join(dir, '..', `ledger-${path.basename(dir)}.json`);
    vi.stubEnv('LEDGER_FILE', file);
    write(dir, { 'src/a.test.ts': 'x\n' });
    git(dir, 'add', '-A');
    const ledger = main();
    expect(readJsonFile(file)).toEqual(ledger);
    expect(ledger).toMatchObject({ filesChanged: 1, testLinesAdded: 1 });
    fs.rmSync(file);
  });
});
