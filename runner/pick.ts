// Decides which issue, if any, an agent may work on.
//
// The rule is deliberately narrow. An agent's instructions are the text of an
// issue, so the question "who can write an issue the agent will obey" is the
// whole security model. The answer here: only the repository owner.

import { LABEL, env, github, githubAll, setOutput, summary, writeJson } from './lib.ts';
import type { Issue, RunRecord } from './types.ts';

/** Why an issue may not be worked on, or null if it may. */
export function refusal(issue: Issue, owner: string): string | null {
  if (issue.pull_request) return 'it is a pull request, not an issue';
  if (issue.state !== 'open') return 'it is closed';
  const labels = issue.labels.map((l) => (typeof l === 'string' ? l : l.name));
  if (!labels.includes(LABEL)) return `it does not have the "${LABEL}" label`;
  // Anyone can open an issue on a public repo, and an author can edit their
  // own issue after it has been labeled. So a label on a stranger's issue is
  // not enough: the text itself has to be the owner's.
  if (!issue.user || issue.user.login.toLowerCase() !== owner.toLowerCase()) {
    return `it was written by ${issue.user?.login ?? 'an unknown account'}, not by the repository owner`;
  }
  if (!issue.body || issue.body.trim().length < 20) return 'it has no description to work from';
  return null;
}

/**
 * What the job summary says when nothing is picked, so an idle night reads as
 * idle and not as broken. `skipped` holds the labeled issues that were refused.
 */
export function idleSummary(repo: string, skipped: Array<{ number: number; why: string }>): string {
  if (skipped.length === 0) {
    return `Nothing ran: no open issue in ${repo} is labeled \`${LABEL}\`. Label an issue you wrote to queue it.\n`;
  }
  const count = skipped.length === 1 ? '1 issue is' : `${skipped.length} issues are`;
  const lines = skipped.map((s) => `- #${s.number}: ${s.why}.`);
  return `Nothing ran: ${count} labeled \`${LABEL}\` in ${repo}, and none may be worked on.\n\n${lines.join('\n')}\n`;
}

/** The part of a logged run the spend cap reads. */
export type SpendRow = Pick<RunRecord, 'startedAt'> & { agent: Pick<RunRecord['agent'], 'costUsd'> };

/** Dollars spent by logged runs in the same calendar month (UTC) as `now`. */
export function spentThisMonth(runs: SpendRow[], now: Date): number {
  const month = now.toISOString().slice(0, 7);
  return runs.filter((r) => r.startedAt.startsWith(month)).reduce((sum, r) => sum + (r.agent.costUsd ?? 0), 0);
}

/**
 * Reads the public run log and returns what this month has cost. The log is
 * public, so this needs no credentials. Throws if the log cannot be read:
 * not being able to read it must not quietly lift the cap.
 */
export async function monthSpend(logUrl: string, now: Date): Promise<number> {
  try {
    const response = await fetch(logUrl);
    // An error page is not an empty log. Reading it as one would count the month from zero.
    if (!response.ok) throw new Error(`the log answered ${response.status}`);
    return spentThisMonth((await response.json()) as SpendRow[], now);
  } catch (err) {
    throw new Error(`Could not read the run log to check the spend cap: ${String(err)}`);
  }
}

export async function main() {
  const repo = env('REPO');
  const owner = env('OWNER');
  const wanted = (process.env.ISSUE ?? '').trim();
  const cap = Number(process.env.MONTHLY_CAP_USD ?? '0');

  // The spend cap.
  if (cap > 0 && process.env.LOG_URL) {
    const spent = await monthSpend(process.env.LOG_URL, new Date());
    console.log(`Spent this month: $${spent.toFixed(2)} of a $${cap.toFixed(2)} cap.`);
    if (spent >= cap) {
      console.log('The monthly cap is reached. Nothing will run.');
      summary(`Nothing ran: $${spent.toFixed(2)} has been spent this month, which reaches the $${cap.toFixed(2)} cap.\n`);
      setOutput({ number: '', title: '' });
      return;
    }
  }

  let chosen: Issue | null = null;
  const skipped: Array<{ number: number; why: string }> = [];

  if (wanted) {
    const issue = await github<Issue>(`/repos/${repo}/issues/${Number(wanted)}`);
    const why = refusal(issue, owner);
    if (why) throw new Error(`Issue #${wanted} cannot be worked on: ${why}.`);
    chosen = issue;
  } else {
    const open = await githubAll<Issue>(`/repos/${repo}/issues?state=open&labels=${LABEL}&sort=created&direction=asc`);
    for (const issue of open) {
      const why = refusal(issue, owner);
      if (why) {
        console.log(`Skipping #${issue.number}: ${why}.`);
        skipped.push({ number: issue.number, why });
        continue;
      }
      chosen = issue;
      break;
    }
  }

  if (!chosen) {
    const idle = idleSummary(repo, skipped);
    console.log(idle.trim());
    summary(idle);
    setOutput({ number: '', title: '' });
    return;
  }

  console.log(`Picked #${chosen.number}: ${chosen.title}`);
  summary(`Picked #${chosen.number}: ${chosen.title}\n`);
  writeJson('task.json', { repo, number: chosen.number, title: chosen.title, body: chosen.body });
  setOutput({ number: chosen.number, title: chosen.title });
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
