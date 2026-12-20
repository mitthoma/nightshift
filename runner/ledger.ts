// The debt ledger: what a change added to the codebase, measured the same way
// every time. None of these numbers says a change is good or bad. They are
// here so the trend is visible after a few dozen runs.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { env, writeJson } from './lib.ts';
import type { Ledger } from './types.ts';

const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|css)$/;
const TEST = /(\.test\.|\.spec\.|__tests__\/)/;
const WINDOW = 6;

/** Parses `git diff --numstat`. Binary files show "-" and count as zero lines. */
export function parseNumstat(text: string): Array<{ path: string; added: number; removed: number }> {
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [added, removed, ...rest] = line.split('\t');
      return { path: rest.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0 };
    });
}

/** Lines a diff adds, without the leading "+". Expects `git diff -U0` output. */
export function addedLines(diff: string): string[] {
  return diff
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1));
}

/** Shortcuts that silence a tool instead of fixing what it reported. */
export function countEscapeHatches(lines: string[]): number {
  const pattern = /(@ts-ignore|@ts-expect-error|@ts-nocheck|eslint-disable|\bas any\b|:\s*any\b)/;
  return lines.filter((l) => pattern.test(l)).length;
}

export function countTodos(lines: string[]): number {
  return lines.filter((l) => /\b(TODO|FIXME|HACK|XXX)\b/.test(l)).length;
}

/** Package names present in `after` and not in `before`, across both dependency lists. */
export function dependenciesAdded(before: string | null, after: string | null): string[] {
  const names = (text: string | null) => {
    if (!text) return new Set<string>();
    const pkg = JSON.parse(text);
    return new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  };
  const had = names(before);
  return [...names(after)].filter((n) => !had.has(n)).sort();
}

/**
 * Counts repeated blocks: every run of 6 meaningful lines that also appears
 * somewhere else. Blank lines, imports and lines of pure punctuation are
 * ignored, so two files that merely open the same way do not count.
 */
export function duplicateBlocks(files: Map<string, string>): number {
  const seen = new Map<string, number>();
  for (const content of files.values()) {
    const lines = content
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^[{}()[\];,]*$/.test(l) && !/^(import|export \* from)\b/.test(l));
    for (let i = 0; i + WINDOW <= lines.length; i++) {
      const key = lines.slice(i, i + WINDOW).join('\n');
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  let repeated = 0;
  for (const count of seen.values()) if (count > 1) repeated += count - 1;
  return repeated;
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function sourceFilesAt(ref: 'HEAD' | 'index'): Map<string, string> {
  const listing = ref === 'HEAD' ? git('ls-tree', '-r', '--name-only', 'HEAD') : git('ls-files');
  const files = new Map<string, string>();
  for (const path of listing.split('\n').filter((p) => SOURCE.test(p))) {
    try {
      files.set(path, ref === 'HEAD' ? git('show', `HEAD:${path}`) : fs.readFileSync(path, 'utf8'));
    } catch {
      // Deleted in the working tree, or unreadable. Either way it is not there to count.
    }
  }
  return files;
}

function show(spec: string): string | null {
  try {
    return git('show', spec);
  } catch {
    return null;
  }
}

/** Measures the staged change in the current directory against HEAD. */
export function measure(): Ledger {
  const stat = parseNumstat(git('diff', '--cached', '--numstat'));
  const added = addedLines(git('diff', '--cached', '-U0', '--', '.', ':(exclude)package-lock.json'));
  const after = sourceFilesAt('index');
  const changed = stat.filter((s) => s.path !== 'package-lock.json');
  return {
    filesChanged: stat.length,
    linesAdded: changed.reduce((n, s) => n + s.added, 0),
    linesRemoved: changed.reduce((n, s) => n + s.removed, 0),
    testLinesAdded: changed.filter((s) => TEST.test(s.path)).reduce((n, s) => n + s.added, 0),
    dependenciesAdded: dependenciesAdded(show('HEAD:package.json'), fs.existsSync('package.json') ? fs.readFileSync('package.json', 'utf8') : null),
    duplicateBlocksBefore: duplicateBlocks(sourceFilesAt('HEAD')),
    duplicateBlocksAfter: duplicateBlocks(after),
    escapeHatchesAdded: countEscapeHatches(added),
    todosAdded: countTodos(added),
    largestFileLines: Math.max(0, ...changed.map((s) => after.get(s.path)?.split('\n').length ?? 0)),
  };
}

export function main(): Ledger {
  const ledger = measure();
  console.log(ledger);
  writeJson(env('LEDGER_FILE'), ledger);
  return ledger;
}

if (import.meta.main) main();
