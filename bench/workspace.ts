// Building the folder an agent works in, and the one the grader runs tests in.
//
// The folder is a snapshot of one commit with a fresh one-commit git history. A clone at the base commit
// would carry the fix in its object store (`git log --all`, `git show <sha>`), so the agent would be one
// command away from the answer. Here the future does not exist.

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { git } from './git.ts';
import { importsOf, resolve } from './interface.ts';
import type { RunnerKind } from './types.ts';

export const BENCH_AUTHOR = ['-c', 'user.name=bench', '-c', 'user.email=bench@localhost', '-c', 'commit.gpgsign=false'];

/** Writes the tree at `sha` into `dest` (created, must not exist), drops `omit`, and commits it as the only commit. */
export function materialize(repoDir: string, sha: string, dest: string, omit: string[] = []): void {
  fs.mkdirSync(dest, { recursive: false });
  const tar = execFileSync('git', ['archive', '--format=tar', sha], { cwd: repoDir, maxBuffer: 1024 * 1024 * 1024 });
  execFileSync('tar', ['-x', '-C', dest], { input: tar });
  for (const p of omit) fs.rmSync(path.join(dest, p), { force: true, recursive: true });
  git(dest, ['init', '-q', '-b', 'main']);
  // Installed dependencies are linked in later and are never part of an answer.
  fs.appendFileSync(path.join(dest, '.git', 'info', 'exclude'), '\nnode_modules\n');
  git(dest, ['add', '-A']);
  git(dest, [...BENCH_AUTHOR, 'commit', '-q', '--allow-empty', '-m', 'base']);
}

/** Copies `paths` from the tree at `sha` into `dest`, replacing whatever is there. A path missing at `sha` is deleted. */
export function overlay(repoDir: string, sha: string, dest: string, paths: string[]): void {
  for (const p of paths) {
    const target = path.join(dest, p);
    let content: Buffer | undefined;
    try {
      content = execFileSync('git', ['show', `${sha}:${p}`], { cwd: repoDir, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      content = undefined;
    }
    if (content === undefined) fs.rmSync(target, { force: true });
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
  }
}

/** Everything the agent changed since the snapshot, new files included, as one patch. */
export function diffSinceBase(dir: string): string {
  git(dir, ['add', '-A']);
  const patch = git(dir, ['diff', '--cached', '--binary', 'HEAD']);
  git(dir, ['reset', '-q']);
  return patch;
}

/** Paths a patch touches, both sides of a rename. */
export function patchPaths(patch: string): string[] {
  const out = new Set<string>();
  for (const m of patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) {
    out.add(m[1]);
    out.add(m[2]);
  }
  return [...out].sort();
}

/** Applies a patch made by `diffSinceBase`. Returns an error message, or undefined on success. */
export function applyPatch(dir: string, patch: string): string | undefined {
  if (!patch.trim()) return undefined;
  const result = spawnSync('git', ['apply', '--binary', '--whitespace=nowarn', '-'], { cwd: dir, input: patch, encoding: 'utf8' });
  return result.status === 0 ? undefined : (result.stderr || 'git apply failed').trim().slice(0, 500);
}

export function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const BUILTIN = new Set(builtinModules);

/** Package names imported (directly or through relative imports) by `files`. Node built-ins are left out. */
export function bareImports(dir: string, files: string[]): string[] {
  const has = (p: string) => fs.existsSync(path.join(dir, p)) && fs.statSync(path.join(dir, p)).isFile();
  const seen = new Set<string>();
  const packages = new Set<string>();
  const queue = [...files];
  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file) || !has(file)) continue;
    seen.add(file);
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    const specifiers = importsOf(source).map((i) => i.specifier);
    for (const m of source.matchAll(/(?:\brequire|\bimport)\(\s*['"]([^'"]+)['"]\s*\)/g)) specifiers.push(m[1]);
    for (const m of source.matchAll(/^\s*export\s+[^;]*?\sfrom\s*['"]([^'"]+)['"]/gm)) specifiers.push(m[1]);
    for (const spec of specifiers) {
      if (spec.startsWith('.')) {
        const target = resolve(file, spec, has);
        if (target) queue.push(target);
      } else if (!spec.startsWith('node:') && !BUILTIN.has(spec) && !spec.startsWith('/')) {
        packages.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
      }
    }
  }
  return [...packages].sort();
}

/** True when running `files` with `runner` needs packages from npm: the runner itself, or something the tests import. */
export function needsInstall(dir: string, files: string[], runner: RunnerKind): boolean {
  if (fs.existsSync(path.join(dir, 'node_modules'))) return false;
  if (runner !== 'node-test') return true;
  return bareImports(dir, files).length > 0;
}

/** The cache key for a snapshot's dependencies: its lockfile and the Node major version. */
export function depsKey(dir: string): string | undefined {
  const lock = path.join(dir, 'package-lock.json');
  if (!fs.existsSync(lock)) return undefined;
  return crypto.createHash('sha256').update(fs.readFileSync(lock)).update(process.versions.node.split('.')[0]).digest('hex').slice(0, 16);
}

/**
 * Links node_modules from a cache built with `npm ci`. Installing a repo's dependencies runs code the repo
 * lists, so it only happens when the caller passes `allowInstall`; otherwise a cached copy is used if one
 * exists, and the function returns false if not.
 */
export function provideDeps(dir: string, files: string[], runner: RunnerKind, cacheRoot: string, allowInstall: boolean): boolean {
  if (!needsInstall(dir, files, runner)) return true;
  const key = depsKey(dir);
  if (!key) return false;
  const cached = path.join(cacheRoot, key);
  const modules = path.join(cached, 'node_modules');
  if (!fs.existsSync(modules)) {
    if (!allowInstall) return false;
    fs.mkdirSync(cached, { recursive: true });
    fs.copyFileSync(path.join(dir, 'package.json'), path.join(cached, 'package.json'));
    fs.copyFileSync(path.join(dir, 'package-lock.json'), path.join(cached, 'package-lock.json'));
    const result = spawnSync('npm', ['ci', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: cached, encoding: 'utf8', timeout: 15 * 60_000 });
    if (result.status !== 0) {
      fs.rmSync(cached, { recursive: true, force: true });
      return false;
    }
  }
  fs.symlinkSync(modules, path.join(dir, 'node_modules'), 'dir');
  return true;
}
