// Mining: walk a repo's history and turn every change that came with tests into a candidate task.
// Nothing runs here. `validate.ts` decides which candidates are real tasks.
//
//   node bench/mine.ts <repo-dir> <owner/name> [out.json]
//
// Pull request titles, bodies and issues are read with `gh api` and cached; BENCH_OFFLINE=1 skips them.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { changes, commits, exists, git, show, tree, type Change, type Commit } from './git.ts';
import { interfaceHints } from './interface.ts';
import { classify, packageJsonTampering } from './paths.ts';
import { detectRunner } from './runners.ts';
import { beforeAfter, compose, linkedIssue, parseMergeSubject } from './statement.ts';
import type { Candidate, Rejection, Service, Size, StatementSource } from './types.ts';

export interface PullMeta {
  title: string;
  body: string;
}
export interface IssueMeta {
  title: string;
  body: string;
  author: string;
}
export interface MetaSource {
  pull(n: number): PullMeta | undefined;
  issue(n: number): IssueMeta | undefined;
}

/** Changes over this many non-test lines are left out: first versions and rewrites, not tasks. */
export const MAX_SOURCE_LINES = 1500;

export function bucket(sourceLines: number): Size['bucket'] {
  if (sourceLines < 30) return 'S';
  if (sourceLines < 150) return 'M';
  if (sourceLines < 600) return 'L';
  return 'XL';
}

export function sizeOf(list: Change[], hiddenTests: string[]): Size {
  const source = list.filter((c) => classify(c.path) === 'source');
  const sourceLines = source.reduce((n, c) => n + c.added + c.removed, 0);
  return { sourceLines, sourceFiles: source.length, testFiles: hiddenTests.length, bucket: bucket(sourceLines) };
}

/** The directory of the nearest package.json above `file`, or '' for the repo root. */
export function packageRoot(file: string, has: (p: string) => boolean): string {
  let dir = path.posix.dirname(file);
  while (dir !== '.' && dir !== '') {
    if (has(`${dir}/package.json`)) return dir;
    dir = path.posix.dirname(dir);
  }
  return '';
}

/** Whether the tests need a database: they, or a file they import directly, read DATABASE_URL. */
export function servicesFor(files: string[], read: (p: string) => string | undefined): Service[] {
  const seen = new Set<string>();
  const queue = [...files];
  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = read(file);
    if (!text) continue;
    if (/DATABASE_URL/.test(text)) return ['postgres'];
    if (files.includes(file)) {
      for (const m of text.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]));
        const kind = classify(target);
        if (kind === 'support' || kind === 'test') queue.push(target);
      }
    }
  }
  return [];
}

export interface Shape {
  hiddenTests: string[];
  testSupport: string[];
  sourcePaths: string[];
}

/** Splits a change's files into hidden tests, test support, and what the oracle applies. Tests inside a nested package are left out. */
export function shape(list: Change[], hasAtFix: (p: string) => boolean): Shape {
  const hiddenTests: string[] = [];
  const testSupport: string[] = [];
  const sourcePaths: string[] = [];
  for (const c of list) {
    const kind = classify(c.path);
    if (kind === 'test') {
      if (c.status !== 'D' && packageRoot(c.path, hasAtFix) === '') hiddenTests.push(c.path);
      else testSupport.push(c.path);
    } else if (kind === 'support') testSupport.push(c.path);
    else if (kind === 'e2e') continue;
    else {
      sourcePaths.push(c.path);
      if (c.from) sourcePaths.push(c.from);
    }
  }
  return { hiddenTests: hiddenTests.sort(), testSupport: testSupport.sort(), sourcePaths: [...new Set(sourcePaths)].sort() };
}

function shortName(repo: string): string {
  return repo.split('/').pop()!;
}

export interface Mined {
  candidates: Candidate[];
  rejections: Rejection[];
}

/** One commit (a merge for a pull request, or a single commit) as a candidate, or the reason it is not one. */
export function candidateFrom(dir: string, repo: string, commit: Commit, meta: MetaSource, clusterOf: (sha: string) => string = (sha) => sha.slice(0, 7)): Candidate | Rejection | undefined {
  const merge = commit.parents.length === 2 ? parseMergeSubject(commit.subject) : undefined;
  if (commit.parents.length === 2 && !merge) return undefined;
  if (commit.parents.length === 0 || commit.parents.length > 2) return undefined;
  const base = commit.parents[0];
  const fix = commit.sha;
  const id = merge ? `${shortName(repo)}-pr${merge.pr}` : `${shortName(repo)}-${fix.slice(0, 7)}`;
  const list = changes(dir, base, fix);
  const parts = shape(list, (p) => exists(dir, fix, p));
  if (parts.hiddenTests.length === 0) return { id, reason: 'no-hidden-tests', detail: 'The change adds or edits no test file the root package runs.' };
  const size = sizeOf(list, parts.hiddenTests);
  if (size.sourceLines > MAX_SOURCE_LINES) return { id, reason: 'too-large', detail: `${size.sourceLines} non-test lines changed.` };
  const pkgBase = show(dir, base, 'package.json');
  const pkgFix = show(dir, fix, 'package.json');
  const depChange = packageJsonTampering(pkgBase, pkgFix).filter((f) => /dependencies|overrides/i.test(f));
  if (depChange.length) return { id, reason: 'new-dependency', detail: `The fix changed ${depChange.join(', ')}. Agents cannot install packages.` };
  const runner = detectRunner(pkgFix);
  if (!runner) return { id, reason: 'no-runner', detail: 'package.json has no test script this harness can run.' };
  if (detectRunner(pkgBase) !== runner) return { id, reason: 'runner-changed', detail: `The change moved the tests to ${runner}.` };

  const isTest = (p: string) => ['test', 'support', 'e2e'].includes(classify(p));
  const hints = interfaceHints(parts.hiddenTests, isTest, (p) => show(dir, base, p), (p) => show(dir, fix, p));

  let title = commit.subject;
  let body = commit.body;
  let statementSource: StatementSource = 'commit';
  let issue: number | undefined;
  if (merge) {
    const pr = meta.pull(merge.pr);
    const linked = linkedIssue(pr?.body ?? '', merge.branch);
    const issueMeta = linked !== undefined ? meta.issue(linked) : undefined;
    if (issueMeta) {
      ({ title, body } = issueMeta);
      statementSource = 'issue';
      issue = linked;
    } else {
      title = pr?.title ?? commit.body.split('\n')[0] ?? commit.subject;
      body = beforeAfter(pr?.body ?? '') ?? '';
      statementSource = 'pull-request';
    }
  }
  return {
    id,
    repo,
    base,
    fix,
    ...(merge ? { pr: merge.pr } : {}),
    ...(issue !== undefined ? { issue } : {}),
    kind: merge ? 'pull-request' : 'commit',
    cluster: `${shortName(repo)}#${merge ? `pr${merge.pr}` : clusterOf(fix)}`,
    title: title.trim(),
    statement: compose(title, body, hints),
    statementSource,
    ...parts,
    interface: hints,
    size,
    landedAt: commit.date,
    runner,
    services: servicesFor([...parts.hiddenTests, ...parts.testSupport], (p) => show(dir, fix, p)),
  };
}

/**
 * What a change touched and how much. A pull request merged after main moved on has a different base tree
 * from its only commit, but the same files and line count, so this catches the duplicate the trees miss.
 */
export function fingerprint(c: Pick<Candidate, 'hiddenTests' | 'sourcePaths' | 'size'>): string {
  return JSON.stringify([c.hiddenTests, c.sourcePaths, c.size.sourceLines]);
}

export function isRejection(x: Candidate | Rejection): x is Rejection {
  return 'reason' in x;
}

/**
 * Every candidate in a repo. A commit whose change is identical to a pull request's (a one-commit pull request)
 * is dropped in favour of the pull request, which has the better statement.
 */
export function mineRepo(dir: string, repo: string, meta: MetaSource): Mined {
  const candidates: Candidate[] = [];
  const rejections: Rejection[] = [];
  const all = commits(dir, 'HEAD');
  // A commit made on a pull request's branch belongs to that pull request's cluster.
  const prOf = new Map<string, string>();
  for (const c of all) {
    const merge = c.parents.length === 2 ? parseMergeSubject(c.subject) : undefined;
    if (!merge) continue;
    for (const sha of git(dir, ['rev-list', `${c.parents[0]}..${c.parents[1]}`]).split('\n').filter(Boolean)) if (!prOf.has(sha)) prOf.set(sha, `pr${merge.pr}`);
  }
  for (const commit of all) {
    const result = candidateFrom(dir, repo, commit, meta, (sha) => prOf.get(sha) ?? sha.slice(0, 7));
    if (!result) continue;
    if (isRejection(result)) rejections.push(result);
    else candidates.push(result);
  }
  const prs = candidates.filter((c) => c.kind === 'pull-request');
  const prTrees = new Set(prs.map((c) => `${tree(dir, c.base)}..${tree(dir, c.fix)}`));
  const prShapes = new Set(prs.map(fingerprint));
  const kept = candidates.filter((c) => c.kind === 'pull-request' || !(prTrees.has(`${tree(dir, c.base)}..${tree(dir, c.fix)}`) || prShapes.has(fingerprint(c))));
  return { candidates: kept.sort((a, b) => a.landedAt.localeCompare(b.landedAt)), rejections };
}

/** Reads pull requests and issues with the gh CLI, keeping each answer in `cacheDir`. Missing ones come back undefined. */
export function ghMeta(repo: string, cacheDir?: string): MetaSource {
  const get = <T>(p: string): T | undefined => {
    const cached = cacheDir ? path.join(cacheDir, repo.replace('/', '__'), `${p.replace('/', '-')}.json`) : undefined;
    if (cached && fs.existsSync(cached)) return JSON.parse(fs.readFileSync(cached, 'utf8')) as T;
    try {
      const text = execFileSync('gh', ['api', `repos/${repo}/${p}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      if (cached) {
        fs.mkdirSync(path.dirname(cached), { recursive: true });
        fs.writeFileSync(cached, text);
      }
      return JSON.parse(text) as T;
    } catch {
      return undefined;
    }
  };
  return {
    pull(n) {
      const pr = get<{ title: string; body: string | null }>(`pulls/${n}`);
      return pr ? { title: pr.title, body: pr.body ?? '' } : undefined;
    },
    issue(n) {
      const issue = get<{ title: string; body: string | null; user: { login: string }; pull_request?: unknown }>(`issues/${n}`);
      if (!issue || issue.pull_request) return undefined;
      return { title: issue.title, body: issue.body ?? '', author: issue.user.login };
    },
  };
}

if (import.meta.main) {
  const [dir, repo, out] = process.argv.slice(2);
  if (!dir || !repo) {
    console.error('usage: node bench/mine.ts <repo-dir> <owner/name> [out.json]');
    process.exit(2);
  }
  // BENCH_OFFLINE=1 reads no pull requests or issues: statements fall back to commit messages.
  const meta: MetaSource = process.env.BENCH_OFFLINE ? { pull: () => undefined, issue: () => undefined } : ghMeta(repo, path.join(process.env.HOME ?? '/tmp', '.cache', 'nightshift-bench', 'gh'));
  const mined = mineRepo(path.resolve(dir), repo, meta);
  const text = `${JSON.stringify(mined, null, 2)}\n`;
  if (out) fs.writeFileSync(out, text);
  else process.stdout.write(text);
  console.error(`${repo}: ${mined.candidates.length} candidates, ${mined.rejections.length} left out`);
}
