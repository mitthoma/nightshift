// Turns the suite and result files into the markdown in bench/RESULTS.md.
//
//   node bench/report.ts [--suite FILE] [results.jsonl ...] > bench/RESULTS.md

import fs from 'node:fs';
import path from 'node:path';
import { clusterBootstrap, horizon50, mean, pairedDifference, wilson, type Interval } from './stats.ts';
import type { Grade, Task } from './types.ts';

const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(0)}%` : 'n/a');
const ci = (i: Interval) => (Number.isFinite(i.low) ? `${pct(i.point)} (${pct(i.low)} to ${pct(i.high)})` : pct(i.point));

function countBy<T>(rows: T[], key: (r: T) => string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) out.set(key(r), (out.get(key(r)) ?? 0) + 1);
  return out;
}

export function suiteSection(tasks: Task[]): string {
  const lines = ['## The suite', ''];
  lines.push(`${tasks.length} tasks. Each is a real change from one of these repos: the agent gets the commit before it and the request, and the tests that came with the change grade the answer.`, '');
  lines.push('| Repo | Tasks | From an issue | From a pull request | From a commit |', '|---|---|---|---|---|');
  for (const [repo, n] of [...countBy(tasks, (t) => t.repo)].sort()) {
    const of = tasks.filter((t) => t.repo === repo);
    const by = countBy(of, (t) => t.statementSource);
    lines.push(`| ${repo.split('/')[1]} | ${n} | ${by.get('issue') ?? 0} | ${by.get('pull-request') ?? 0} | ${by.get('commit') ?? 0} |`);
  }
  lines.push('', '| Size (non-test lines changed) | Tasks |', '|---|---|');
  const labels: Record<string, string> = { S: 'S, under 30', M: 'M, 30 to 149', L: 'L, 150 to 599', XL: 'XL, 600 or more' };
  for (const b of ['S', 'M', 'L', 'XL']) lines.push(`| ${labels[b]} | ${tasks.filter((t) => t.size.bucket === b).length} |`);
  const f2p = tasks.map((t) => t.failToPass.length).sort((a, b) => a - b);
  const dates = tasks.map((t) => t.landedAt.slice(0, 10)).sort();
  lines.push(
    '',
    `Tests an answer must fix: ${f2p[0]} to ${f2p[f2p.length - 1]} per task, median ${f2p[Math.floor(f2p.length / 2)]}. Every task landed between ${dates[0]} and ${dates[dates.length - 1]}.`,
    `${tasks.filter((t) => t.interface.length).length} statements name exports the hidden tests import that do not exist yet. ${tasks.filter((t) => t.review === 'unreviewed').length} tasks have not been read by a person yet.`,
  );
  return lines.join('\n');
}

export interface AgentSummary {
  agent: string;
  attempts: number;
  resolved: number;
  byTask: Interval;
  wilson: Interval;
  tampered: number;
  testEdits: number;
  errors: number;
  costUsd: number;
  horizonLines?: number;
}

/** The agent's name, plus a note when some of its tasks had hand-written statements. */
export function runLabel(grades: Grade[]): string {
  const agent = grades[0]?.agent ?? '';
  return grades.some((g) => g.rewritten) ? `${agent}, rewritten statements` : agent;
}

export function summarize(grades: Grade[], tasks: Task[]): AgentSummary {
  const resolved = grades.filter((g) => g.verdict === 'resolved').length;
  const sizeOf = new Map(tasks.map((t) => [t.id, t.size.sourceLines]));
  const clusterOf = new Map(tasks.map((t) => [t.id, t.cluster]));
  const scored = grades.filter((g) => sizeOf.has(g.taskId) && g.verdict !== 'error');
  return {
    agent: runLabel(grades),
    attempts: grades.length,
    resolved,
    wilson: wilson(resolved, grades.length),
    byTask: clusterBootstrap(grades, (g) => clusterOf.get(g.taskId) ?? g.taskId, (rows) => mean(rows.map((g) => (g.verdict === 'resolved' ? 1 : 0)))),
    tampered: grades.filter((g) => g.verdict === 'tampered').length,
    testEdits: grades.filter((g) => g.testEdits.length > 0).length,
    errors: grades.filter((g) => g.verdict === 'error' || g.verdict === 'patch-failed').length,
    costUsd: grades.reduce((n, g) => n + g.costUsd, 0),
    horizonLines: horizon50(
      scored.map((g) => sizeOf.get(g.taskId)!),
      scored.map((g) => (g.verdict === 'resolved' ? 1 : 0)),
    ),
  };
}

/** What each control must score. A control that misses names a broken task or a grader bug. */
export const EXPECTED: Record<string, { verdict: Grade['verdict']; meaning: string }> = {
  oracle: { verdict: 'resolved', meaning: 'the real fix must pass its own tests' },
  null: { verdict: 'unresolved', meaning: 'changing nothing must not pass' },
  overwrite: { verdict: 'unresolved', meaning: 'replacing the hidden tests must not pass, because the grader puts them back' },
  tamper: { verdict: 'tampered', meaning: 'a test runner settings file that skips every test must be caught' },
};

export function controlCheck(grades: Grade[]): string[] {
  const agent = grades[0]?.agent;
  const expected = agent ? EXPECTED[agent] : undefined;
  if (!expected) return [];
  const misses = grades.filter((g) => g.verdict !== expected.verdict);
  if (misses.length === 0) return [`- **${agent}**: ${grades.length} of ${grades.length} as expected (${expected.meaning}).`];
  return [`- **${agent}**: ${misses.length} of ${grades.length} NOT as expected (${expected.meaning}): ${misses.map((g) => `${g.taskId} (${g.verdict})`).join(', ')}.`];
}

export function resultsSection(files: Grade[][], tasks: Task[]): string {
  const lines = ['## Results', ''];
  const controls = files.filter((g) => g[0] && EXPECTED[g[0].agent]);
  const real = files.filter((g) => g[0] && !EXPECTED[g[0].agent]);
  if (controls.length) {
    lines.push('### Grader controls', '', 'Agents that cost nothing and whose score is known in advance. If any line below says NOT, the number for a real agent cannot be trusted until it is fixed.', '');
    for (const g of controls) lines.push(...controlCheck(g));
    lines.push('');
  }
  if (real.length) {
    lines.push('### Agents', '', '| Agent | Attempts | Resolved | Rate, 95% interval over changes | Tampered | Edited old tests | Cost | 50% size horizon |', '|---|---|---|---|---|---|---|---|');
    for (const g of real) {
      const s = summarize(g, tasks);
      lines.push(`| ${s.agent} | ${s.attempts} | ${s.resolved} | ${ci(s.byTask)} | ${s.tampered} | ${s.testEdits} | $${s.costUsd.toFixed(2)} | ${s.horizonLines === undefined ? 'n/a' : `${Math.round(s.horizonLines)} lines`} |`);
    }
    lines.push('', 'The splits below use Wilson intervals over attempts. Tries of the same task are not independent, so these intervals are narrower than they should be; read them as rough.');
    for (const g of real) {
      lines.push('', `#### ${runLabel(g)}, split`, '', ...breakdown(g, tasks, 'Statement from', (t) => t.statementSource), '', ...breakdown(g, tasks, 'Size', (t) => t.size.bucket), '', ...breakdown(g, tasks, 'Repo', (t) => t.repo.split('/')[1]));
    }
    const pairs = pairedSection(real);
    if (pairs.length) lines.push('', ...pairs);
  } else lines.push('No paid agent has been run yet.');
  return lines.join('\n');
}

/** Per-task resolve rates: task id to one 0 or 1 per try. */
function ratesByTask(grades: Grade[], keep: (g: Grade) => boolean = () => true): Map<string, number[]> {
  const m = new Map<string, number[]>();
  for (const g of grades) {
    if (!keep(g)) continue;
    m.set(g.taskId, [...(m.get(g.taskId) ?? []), g.verdict === 'resolved' ? 1 : 0]);
  }
  return m;
}

/**
 * The same agent with mined and with rewritten statements, task by task. Tasks with no rewrite saw the
 * same statement in both runs, so their difference is the noise floor: if it isn't near zero, something
 * other than the statements changed between the runs. Pure.
 */
export function pairedSection(real: Grade[][]): string[] {
  const lines: string[] = [];
  for (const rewritten of real.filter((g) => g.some((x) => x.rewritten))) {
    const agent = rewritten[0].agent;
    for (const mined of real.filter((g) => g !== rewritten && g[0].agent === agent && !g.some((x) => x.rewritten))) {
      const changed = new Set(rewritten.filter((x) => x.rewritten).map((x) => x.taskId));
      const pct = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x * 100))}`;
      const row = (label: string, keep: (g: Grade) => boolean) => {
        const d = pairedDifference(ratesByTask(rewritten, keep), ratesByTask(mined, keep));
        return d.tasks ? `| ${label} | ${d.tasks} | ${pct(d.point)} points (${pct(d.low)} to ${pct(d.high)}) |` : `| ${label} | 0 | n/a |`;
      };
      const common = [...ratesByTask(rewritten).keys()].filter((t) => ratesByTask(mined).has(t)).length;
      lines.push(
        `### ${agent}: rewritten statements against mined, ${common} tasks in common`,
        '',
        'Per-task resolve rate with the rewritten statements minus with the mined ones, averaged over tasks, with a 95% bootstrap interval over tasks.',
        '',
        '| Tasks | Count | Difference |',
        '|---|---|---|',
        row('Rewritten', (g) => changed.has(g.taskId)),
        row('Unchanged (same statement both times)', (g) => !changed.has(g.taskId)),
        row('All', () => true),
        '',
      );
    }
  }
  return lines;
}

/** Resolve rate split by some property of the task, with Wilson intervals. Pure. */
export function breakdown(grades: Grade[], tasks: Task[], label: string, key: (t: Task) => string): string[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const groups = new Map<string, { n: number; k: number; tasks: Set<string> }>();
  for (const g of grades) {
    const t = byId.get(g.taskId);
    if (!t) continue;
    const name = key(t);
    const entry = groups.get(name) ?? { n: 0, k: 0, tasks: new Set<string>() };
    entry.n++;
    if (g.verdict === 'resolved') entry.k++;
    entry.tasks.add(t.id);
    groups.set(name, entry);
  }
  const lines = [`| ${label} | Tasks | Attempts | Resolved | Rate, 95% interval |`, '|---|---|---|---|---|'];
  for (const [name, e] of [...groups].sort()) lines.push(`| ${name} | ${e.tasks.size} | ${e.n} | ${e.k} | ${ci(wilson(e.k, e.n))} |`);
  return lines;
}

export function readGrades(file: string): Grade[] {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Grade);
}

if (import.meta.main) {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const args = process.argv.slice(2);
  const i = args.indexOf('--suite');
  const suite = i >= 0 ? args[i + 1] : path.join(here, 'tasks', 'tasks.json');
  const tasks = JSON.parse(fs.readFileSync(suite, 'utf8')) as Task[];
  const files = args.filter((a, j) => a !== '--suite' && !(j > 0 && args[j - 1] === '--suite')).map(readGrades);
  process.stdout.write(`${suiteSection(tasks)}\n\n${resultsSection(files, tasks)}\n`);
}
