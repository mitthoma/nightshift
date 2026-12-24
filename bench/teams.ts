// Teams against one agent, on the same tasks.
//
// The trap this is built around: the tasks a team is tried on were picked because one agent missed
// them. Compare the team with those same misses and it looks better than it is, because some of
// those tasks just pass on another try. So the solo side here is fresh tries, run after the tasks
// were picked, and the team of k is compared two ways:
//
//   - with one fresh solo try (pass@1): does a team beat one agent at all?
//   - with the best of k fresh solo tries (pass@k, estimated without bias from all the fresh tries):
//     does a team beat just running k agents and keeping one? pass@k assumes a perfect judge picks
//     the winner, so it's the most a best-of-k arm could reach; a team that loses to it has nothing.
//
// Run: node bench/teams.ts --solo <fresh.jsonl>[,<more.jsonl>] --team <team.jsonl> [--team ...]

import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { clusterBootstrap, mean, passAtK, wilson, type Interval } from './stats.ts';

export interface Row {
  taskId: string;
  verdict: string;
  costUsd: number;
}

/** Results lines from one or more files. */
export function readRows(files: string[]): Row[] {
  return files.flatMap((f) =>
    fs
      .readFileSync(f, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as Row),
  );
}

/** Each task's outcomes, 1 for resolved and 0 for anything else. */
export function byTask(rows: readonly Row[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const r of rows) out.set(r.taskId, [...(out.get(r.taskId) ?? []), r.verdict === 'resolved' ? 1 : 0]);
  return out;
}

/**
 * Team minus solo, task by task, with a bootstrap over tasks. `k` picks the solo side: 1 is one try,
 * more is the best of k, estimated from every fresh try of that task. Tasks missing from either side,
 * or with fewer than k solo tries, are left out and not counted.
 */
export function teamVsSolo(team: Map<string, number[]>, solo: Map<string, number[]>, k: number, options: { resamples?: number; seed?: number } = {}): Interval & { tasks: number; team: number; solo: number } {
  const rows: { task: string; t: number; s: number }[] = [];
  for (const [task, ts] of team) {
    const ss = solo.get(task);
    if (!ss || !ts.length || ss.length < k) continue;
    rows.push({ task, t: mean(ts), s: passAtK(ss.length, ss.reduce((a, b) => a + b, 0), k) });
  }
  const diff = clusterBootstrap(rows, (r) => r.task, (sample) => mean(sample.map((r) => r.t - r.s)), options);
  return { ...diff, tasks: rows.length, team: mean(rows.map((r) => r.t)), solo: mean(rows.map((r) => r.s)) };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const signed = (x: number) => `${x >= 0 ? '+' : ''}${Math.round(x * 100)}`;

/** The comparison as a markdown section. */
export function compareSection(solo: Row[], teams: { k: number; rows: Row[]; checked?: boolean }[]): string {
  const soloTasks = byTask(solo);
  const solved = (rows: Row[]) => rows.filter((r) => r.verdict === 'resolved').length;
  const cost = (rows: Row[]) => rows.reduce((a, r) => a + r.costUsd, 0);
  const line = (label: string, rows: Row[]) => {
    const w = wilson(solved(rows), rows.length);
    const c = cost(rows);
    const each = solved(rows) ? `$${(c / solved(rows)).toFixed(3)}` : 'n/a';
    return `| ${label} | ${solved(rows)} of ${rows.length} | ${pct(w.point)} (${pct(w.low)} to ${pct(w.high)}) | $${c.toFixed(2)} | ${each} |`;
  };
  const out = ['| Arm | Solved | Rate, 95% interval | Cost | Per solve |', '|---|---|---|---|---|', line('One agent, fresh tries', solo)];
  const name = (t: { k: number; checked?: boolean }) => `Team of ${t.k}${t.checked ? ' with a checker' : ''}`;
  for (const t of teams) out.push(line(name(t), t.rows));
  out.push('', '| Team | Against | Team | Solo | Difference, 95% interval | Tasks |', '|---|---|---|---|---|---|');
  for (const t of teams) {
    for (const k of [1, t.k]) {
      const d = teamVsSolo(byTask(t.rows), soloTasks, k);
      if (!d.tasks) continue;
      out.push(`| ${name(t)} | ${k === 1 ? 'one try' : `best of ${k} tries`} | ${pct(d.team)} | ${pct(d.solo)} | ${signed(d.point)} points (${signed(d.low)} to ${signed(d.high)}) | ${d.tasks} |`);
    }
  }
  return out.join('\n');
}

/* v8 ignore start -- the command line */
if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({ options: { solo: { type: 'string' }, team: { type: 'string', multiple: true } } });
  if (!values.solo || !values.team?.length) {
    console.error('usage: node bench/teams.ts --solo <fresh.jsonl>[,<more>] --team <team.jsonl> [--team ...]');
    process.exit(2);
  }
  const teams = values.team.map((f) => {
    const k = Number(/team(\d+)/.exec(f)?.[1] ?? NaN);
    if (!(k >= 1)) throw new Error(`can't tell the team size from ${f}; its name should say teamK`);
    return { k, rows: readRows([f]), checked: /team\d+check/.test(f) };
  });
  console.log(compareSection(readRows(values.solo.split(',')), teams));
}
/* v8 ignore stop */
