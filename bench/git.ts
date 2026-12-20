// Thin, synchronous wrappers around git. The benchmark reads history a commit at a time, so there is nothing to gain from async here.

import { execFileSync } from 'node:child_process';

export function git(cwd: string, args: string[], input?: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, input, stdio: ['pipe', 'pipe', 'pipe'] });
}

/** Like `git`, but returns undefined instead of throwing (a file missing at a commit, say). */
export function gitMaybe(cwd: string, args: string[]): string | undefined {
  try {
    return git(cwd, args);
  } catch {
    return undefined;
  }
}

/** A file's content at a commit, or undefined if it does not exist there. */
export function show(cwd: string, sha: string, path: string): string | undefined {
  return gitMaybe(cwd, ['show', `${sha}:${path}`]);
}

export function exists(cwd: string, sha: string, path: string): boolean {
  return gitMaybe(cwd, ['cat-file', '-e', `${sha}:${path}`]) !== undefined;
}

export interface Change {
  path: string;
  /** Set when the file was renamed. */
  from?: string;
  added: number;
  removed: number;
  /** A for added, D for deleted, M or R otherwise. */
  status: string;
}

/** Parses `git diff --numstat -z` joined with `--name-status -z`. Binary files count as zero lines. */
export function changes(cwd: string, from: string, to: string): Change[] {
  const status = git(cwd, ['diff', '--name-status', '-M', '-z', from, to]).split('\0');
  const numstat = git(cwd, ['diff', '--numstat', '-M', '-z', from, to]).split('\0');
  const counts = new Map<string, { added: number; removed: number }>();
  for (let i = 0; i < numstat.length; i++) {
    const head = numstat[i];
    if (!head) continue;
    const [added, removed, path] = head.split('\t');
    const n = { added: Number(added) || 0, removed: Number(removed) || 0 };
    if (path === '') {
      // A rename: the two paths follow as their own fields.
      const to = numstat[i + 2];
      counts.set(to, n);
      i += 2;
    } else counts.set(path, n);
  }
  const out: Change[] = [];
  for (let i = 0; i < status.length; i++) {
    const code = status[i];
    if (!code) continue;
    if (code.startsWith('R') || code.startsWith('C')) {
      const fromPath = status[i + 1];
      const path = status[i + 2];
      out.push({ path, from: fromPath, status: code[0], ...(counts.get(path) ?? { added: 0, removed: 0 }) });
      i += 2;
    } else {
      const path = status[i + 1];
      out.push({ path, status: code[0], ...(counts.get(path) ?? { added: 0, removed: 0 }) });
      i += 1;
    }
  }
  return out;
}

export interface Commit {
  sha: string;
  parents: string[];
  author: string;
  date: string;
  subject: string;
  body: string;
}

const SEP = '\x1e';
const FIELD = '\x1f';

/** Every commit reachable from `ref`, newest first. */
export function commits(cwd: string, ref = 'HEAD', extra: string[] = []): Commit[] {
  const raw = git(cwd, ['log', ref, ...extra, `--format=%H${FIELD}%P${FIELD}%an${FIELD}%cI${FIELD}%s${FIELD}%b${SEP}`]);
  return raw
    .split(SEP)
    .map((r) => r.replace(/^\n/, ''))
    .filter(Boolean)
    .map((r) => {
      const [sha, parents, author, date, subject, body] = r.split(FIELD);
      return { sha, parents: parents ? parents.split(' ') : [], author, date, subject, body: (body ?? '').trim() };
    });
}

export function tree(cwd: string, sha: string): string {
  return git(cwd, ['rev-parse', `${sha}^{tree}`]).trim();
}
