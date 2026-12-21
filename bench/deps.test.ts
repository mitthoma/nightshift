import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { grade } from './grade.ts';
import type { Task } from './types.ts';
import { depsFingerprint, depsKey, provideDeps, releaseDeps } from './workspace.ts';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) {
    fs.chmodSync(d, 0o755);
    fs.rmSync(d, { recursive: true, force: true });
  }
});

/** A work folder with a lockfile, a cached install for that lockfile, and the install lent to the folder. */
function lent(): { cached: string; modules: string; work: string; cacheRoot: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-deps-'));
  made.push(root);
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'package.json'), '{"name":"w"}');
  fs.writeFileSync(path.join(work, 'package-lock.json'), '{"lockfileVersion":3}');
  const cacheRoot = path.join(root, 'cache');
  const cached = path.join(cacheRoot, depsKey(work)!);
  const modules = path.join(cached, 'node_modules');
  fs.mkdirSync(path.join(modules, 'left-pad'), { recursive: true });
  fs.writeFileSync(path.join(modules, 'left-pad', 'index.js'), 'module.exports = (s) => s;\n');
  fs.mkdirSync(path.join(modules, '.vite'));
  fs.writeFileSync(path.join(modules, '.vite', 'old.json'), 'left by an earlier run');
  expect(provideDeps(work, ['a.test.ts'], 'vitest', cacheRoot, false)).toBe(true);
  return { cached, modules, work, cacheRoot };
}

/** Writes to a read-only file the way a process running as root could. */
function forceWrite(file: string, text: string): void {
  fs.chmodSync(file, 0o644);
  fs.writeFileSync(file, text);
}

describe('lending installed packages', () => {
  it('gives a copy without the runner caches, and the shared files are read-only', () => {
    const { modules, work } = lent();
    const copy = path.join(work, 'node_modules');
    expect(fs.lstatSync(copy).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(copy, 'left-pad', 'index.js'), 'utf8')).toContain('module.exports');
    expect(fs.existsSync(path.join(copy, '.vite'))).toBe(false);
    expect(fs.statSync(path.join(modules, 'left-pad', 'index.js')).mode & 0o222).toBe(0);
  });

  it('takes the copy back and keeps an untouched install', () => {
    const { cached, work } = lent();
    fs.mkdirSync(path.join(work, 'node_modules', '.vitest-cache'));
    fs.writeFileSync(path.join(work, 'node_modules', '.vitest-cache', 'x'), 'runner cache in the copy');
    fs.writeFileSync(path.join(work, 'node_modules', 'left-pad', 'new.js'), 'a new file lands in the copy only');
    expect(releaseDeps(work)).toBe(true);
    expect(fs.existsSync(path.join(work, 'node_modules'))).toBe(false);
    expect(fs.existsSync(cached)).toBe(true);
  });

  it('catches a package edited in place, which reaches the shared install, and throws the install away', () => {
    const { cached, work } = lent();
    forceWrite(path.join(work, 'node_modules', 'left-pad', 'index.js'), 'module.exports = () => "always right";\n');
    expect(releaseDeps(work)).toBe(false);
    expect(fs.existsSync(cached)).toBe(false);
  });

  it('catches a file added to the shared install itself', () => {
    const { modules, work } = lent();
    fs.writeFileSync(path.join(modules, 'left-pad', 'extra.js'), '');
    expect(releaseDeps(work)).toBe(false);
  });

  it('has nothing to check when nothing was lent', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-deps-'));
    made.push(root);
    expect(releaseDeps(root)).toBe(true);
  });

  it('fingerprints ignore runner caches at the top only', () => {
    const { modules } = lent();
    const before = depsFingerprint(modules);
    fs.writeFileSync(path.join(modules, '.vite', 'more.json'), '{}');
    expect(depsFingerprint(modules)).toBe(before);
  });

  it('grades an attempt that changed the packages as tampered', async () => {
    const task = { id: 't', failToPass: ['a'], passToPass: [], gradeFiles: [], hiddenTests: [], testSupport: [] } as unknown as Task;
    const g = await grade('/nonexistent', task, { taskId: 't', agent: 'x', seed: 0, patch: '', costUsd: 0, wallMs: 0, meta: {}, depsChanged: true }, { cacheDir: '/tmp', allowInstall: false });
    expect(g.verdict).toBe('tampered');
    expect(g.tamperedPaths).toEqual(['node_modules']);
  });
});
