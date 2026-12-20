// Rebuilds the public log from the target repos. Reads only; the one thing it
// writes is this repo's own log/runs.json and the scoreboard in the README.

import fs from 'node:fs';
import { COMMIT_NAME, LABEL, github, githubAll, readJson, writeJson } from './lib.ts';
import { refusal } from './pick.ts';
import { queueText, recordFromComment, scoreboard, type Queued } from './render.ts';
import type { Issue, LoggedRun, RunRecord } from './types.ts';

/** The account GitHub Actions posts as when a workflow uses its own token. */
const TRUSTED_AUTHOR = 'github-actions[bot]';
const START = '<!-- scoreboard:start -->';
const END = '<!-- scoreboard:end -->';

interface PullRequest { state: string; merged_at: string | null }
interface Commit { commit: { author: { name: string } | null } }

/** What became of a run's pull request. A commit not signed as the agent (COMMIT_NAME) means a person had to step in. */
export function classify(pr: PullRequest | null, commits: Commit[]): { status: LoggedRun['status']; humanCommits: number } {
  if (!pr) return { status: 'no_pull_request', humanCommits: 0 };
  const humanCommits = commits.filter((c) => c.commit.author?.name !== COMMIT_NAME).length;
  if (pr.merged_at) return { status: humanCommits === 0 ? 'merged_as_is' : 'merged_after_fixes', humanCommits };
  return { status: pr.state === 'open' ? 'open' : 'rejected', humanCommits };
}

/** Run records found in a repo's issue comments, ignoring any not posted by the workflow account. */
export function recordsFrom(repo: string, comments: Array<{ user: { login: string } | null; body: string | null }>): RunRecord[] {
  return comments
    .filter((c) => c.user?.login === TRUSTED_AUTHOR && c.body)
    .map((c) => recordFromComment(c.body as string))
    .filter((r): r is RunRecord => r !== null && r.repo === repo);
}

/** Labeled issues an agent would actually take: the same rule pick.ts applies, with the repo's owner as the author it trusts. */
export function waiting(repo: string, issues: Issue[]): number {
  const owner = repo.split('/')[0];
  return issues.filter((i) => refusal(i, owner) === null).length;
}

export function replaceScoreboard(readme: string, table: string): string {
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (start === -1 || end === -1) throw new Error('README.md is missing the scoreboard markers.');
  return `${readme.slice(0, start + START.length)}\n${table}\n${readme.slice(end)}`;
}

export async function main() {
  const { targets } = readJson<{ targets: string[] }>('targets.json');
  const runs: LoggedRun[] = [];
  const queue: Queued[] = [];

  for (const repo of targets) {
    const labeled = await githubAll<Issue>(`/repos/${repo}/issues?state=open&labels=${LABEL}`);
    queue.push({ repo, waiting: waiting(repo, labeled) });

    const comments = await githubAll<{ user: { login: string } | null; body: string | null }>(`/repos/${repo}/issues/comments?sort=created&direction=asc`);
    for (const record of recordsFrom(repo, comments)) {
      let pr: PullRequest | null = null;
      let commits: Commit[] = [];
      if (record.pullRequest) {
        pr = await github<PullRequest>(`/repos/${repo}/pulls/${record.pullRequest}`);
        commits = await githubAll<Commit>(`/repos/${repo}/pulls/${record.pullRequest}/commits`);
      }
      runs.push({ ...record, ...classify(pr, commits) });
    }
  }

  runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  writeJson('log/runs.json', runs);
  fs.writeFileSync('README.md', replaceScoreboard(fs.readFileSync('README.md', 'utf8'), scoreboard(runs, queueText(queue, LABEL))));
  console.log(`Logged ${runs.length} runs across ${targets.length} repos.`);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
