import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
}

/**
 * A target repository as the publish job sees it: a checkout of main whose
 * `origin` is a bare repository standing in for GitHub.
 */
export function targetRepo(root: string, files: Record<string, string>): { work: string; origin: string } {
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  fs.mkdirSync(origin, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  git(origin, 'init', '--quiet', '--bare', '-b', 'main');
  git(work, 'init', '--quiet', '-b', 'main');
  writeFiles(work, files);
  git(work, 'add', '-A');
  git(work, 'commit', '--quiet', '-m', 'start');
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'push', '--quiet', 'origin', 'main');
  return { work, origin };
}

export function branches(origin: string): string[] {
  return git(origin, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean).sort();
}
