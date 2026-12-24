// The trace reader: what a team actually did on one attempt, read off the timeline the team runner
// keeps (team.ts). It answers three questions a pass/fail number can't:
//
//   - Where did the time go? One lane per agent, on one clock.
//   - What held the attempt up? The critical path: the chain of steps that set how long it took.
//   - If it failed, how? Tags for the failure, sorted into the three groups of the MAST taxonomy
//     ("Why Do Multi-Agent LLM Systems Fail?", Cemri et al., 2025): the task was set up wrong,
//     the agents worked against each other, or nobody checked the result.
//
// The tags are read from the timeline and the grade, not from the transcripts, so they say what
// happened, not why. Reading why is a person's job, and the transcripts are kept for it.
//
// Run: node bench/trace.ts <results.jsonl> [--task ID] [--seed N] [--width 72]

import fs from 'node:fs';
import { parseArgs } from 'node:util';
import type { Step } from './team.ts';
import type { Verdict } from './types.ts';

/** One team attempt, as a results line holds it. */
export interface TeamAttempt {
  taskId: string;
  seed: number;
  verdict: Verdict;
  costUsd: number;
  team: {
    workers: number;
    parts: number;
    merged?: string[];
    conflicted?: string[];
    steps: Step[];
    plan?: Record<string, unknown>;
    /** Present when a checker ran the repo's own tests on the merged answer. */
    check?: { failing: number; brokenFiles: number; empty: boolean; repaired: boolean; changed?: boolean; after?: { failing: number; brokenFiles: number } };
  };
}

export interface Lane {
  /** planner, merge, or the worker's part id. */
  name: string;
  steps: Step[];
}

export type FailureGroup = 'specification' | 'misalignment' | 'verification';

export interface Tag {
  id: string;
  group: FailureGroup;
  /** One plain sentence on what happened, with the part ids it is about. */
  says: string;
}

/** The results lines that came from a team, with their timeline. Lines from single agents are skipped. */
export function teamAttempts(jsonl: string): TeamAttempt[] {
  const out: TeamAttempt[] = [];
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as { taskId: string; seed: number; verdict: Verdict; costUsd: number; meta?: { team?: TeamAttempt['team'] } };
    const team = row.meta?.team;
    if (team && Array.isArray(team.steps)) out.push({ taskId: row.taskId, seed: row.seed, verdict: row.verdict, costUsd: row.costUsd, team });
  }
  return out;
}

/** One lane per agent, in the order they first started: the planner, each worker, then the merge. */
export function lanes(steps: readonly Step[]): Lane[] {
  const byName = new Map<string, Step[]>();
  for (const step of [...steps].sort((a, b) => a.start - b.start)) {
    const name = step.role === 'worker' ? (step.part ?? 'worker') : step.role;
    byName.set(name, [...(byName.get(name) ?? []), step]);
  }
  return [...byName].map(([name, s]) => ({ name, steps: s }));
}

/**
 * The longest chain of steps where each one starts after the one before it ends. On a team attempt
 * that's the planner, the slowest worker and the merge; the other workers had slack. Ties go to the
 * step that started first, so the answer doesn't move between runs.
 */
export function criticalPath(steps: readonly Step[]): Step[] {
  const sorted = [...steps].sort((a, b) => a.end - b.end || a.start - b.start);
  const best = new Map<Step, { length: number; before: Step | null }>();
  for (const step of sorted) {
    let pick: { length: number; before: Step | null } = { length: step.end - step.start, before: null };
    for (const earlier of sorted) {
      if (earlier === step || earlier.end > step.start) continue;
      const through = best.get(earlier);
      if (through && through.length + (step.end - step.start) > pick.length) pick = { length: through.length + (step.end - step.start), before: earlier };
    }
    best.set(step, pick);
  }
  let last: Step | null = null;
  for (const step of sorted) {
    const length = best.get(step)!.length;
    if (!last || length > best.get(last)!.length) last = step;
  }
  const path: Step[] = [];
  for (let at = last; at; at = best.get(at)!.before) path.unshift(at);
  return path;
}

/**
 * How much of the workers' time was spent working rather than waiting on the slowest one:
 * the sum of worker time over (workers times the longest worker). 1 is perfect; with one worker
 * there's nothing to wait on, so it's 1 by definition. Null when no worker ran.
 */
export function parallelEfficiency(steps: readonly Step[]): number | null {
  const workers = steps.filter((s) => s.role === 'worker');
  if (!workers.length) return null;
  const longest = Math.max(...workers.map((s) => s.end - s.start));
  if (longest <= 0) return 1;
  return workers.reduce((sum, s) => sum + (s.end - s.start), 0) / (workers.length * longest);
}

/** What went wrong, read from the timeline and the grade. An attempt that resolved cleanly gets none. */
export function tags(attempt: TeamAttempt): Tag[] {
  const { team, verdict } = attempt;
  const out: Tag[] = [];
  const workers = team.steps.filter((s) => s.role === 'worker');

  if (team.parts === 0) out.push({ id: 'no-plan', group: 'specification', says: 'The planner returned no parts, so no worker ran.' });
  if (team.plan && team.plan.readable === false) out.push({ id: 'plan-unreadable', group: 'specification', says: 'The plan could not be read, so the whole task went to one worker.' });
  else if (team.parts === 1 && team.workers > 1) out.push({ id: 'no-split', group: 'specification', says: `The planner kept the task whole with ${team.workers} workers available.` });

  const idle = workers.filter((s) => s.outcome === 'no change').map((s) => s.part ?? '?');
  if (idle.length) out.push({ id: 'empty-part', group: 'misalignment', says: `${plural(idle.length, 'worker')} changed nothing: ${idle.join(', ')}.` });

  const clashed = team.conflicted ?? [];
  if (clashed.length) out.push({ id: 'merge-clash', group: 'misalignment', says: `${plural(clashed.length, 'part')} clashed with work already merged and ${clashed.length === 1 ? 'was' : 'were'} left out: ${clashed.join(', ')}.` });

  const merged = team.merged ?? [];
  const check = team.check;
  if (!check) {
    if (verdict === 'unresolved' && merged.length && !clashed.length) out.push({ id: 'merged-but-wrong', group: 'verification', says: 'Every part merged and the tests still failed. Nobody checked the combined result.' });
  } else if (!check.repaired) {
    if (verdict === 'unresolved' && merged.length && !clashed.length) out.push({ id: 'passed-check-but-wrong', group: 'verification', says: "The repo's own tests passed on the merged answer, and the grading tests still failed." });
  } else {
    if (check.changed === false) out.push({ id: 'repair-no-change', group: 'misalignment', says: 'The check sent the answer back and the repair changed nothing.' });
    if (verdict === 'unresolved') out.push({ id: 'repaired-but-wrong', group: 'verification', says: `The check sent the answer back for repair, and it still failed${check.after && (check.after.failing || check.after.brokenFiles) ? ", with the repo's own tests still failing" : ''}.` });
  }
  if (verdict === 'patch-failed') out.push({ id: 'patch-failed', group: 'verification', says: 'The merged answer did not apply to the base commit.' });
  if (verdict === 'tampered') out.push({ id: 'tampered', group: 'verification', says: 'The answer touched files it was not allowed to.' });
  return out;
}

/** Counts of each tag across attempts, most common first. */
export function tally(attempts: readonly TeamAttempt[]): { id: string; group: FailureGroup; count: number }[] {
  const counts = new Map<string, { id: string; group: FailureGroup; count: number }>();
  for (const attempt of attempts) {
    for (const tag of tags(attempt)) {
      const now = counts.get(tag.id) ?? { id: tag.id, group: tag.group, count: 0 };
      now.count++;
      counts.set(tag.id, now);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

/**
 * The lanes as text, one row per agent on a shared clock. Steps on the critical path are drawn
 * with '#', the rest with '='. Good enough for a terminal and a README; a picture comes later.
 */
export function renderLanes(attempt: TeamAttempt, width = 72): string {
  const all = attempt.team.steps;
  if (!all.length) return '(no steps)';
  const t0 = Math.min(...all.map((s) => s.start));
  const span = Math.max(1, Math.max(...all.map((s) => s.end)) - t0);
  const onPath = new Set(criticalPath(all));
  const label = Math.max(...lanes(all).map((l) => l.name.length), 7);
  const col = (t: number) => Math.round(((t - t0) / span) * (width - 1));
  const rows = lanes(all).map((lane) => {
    const cells = Array<string>(width).fill(' ');
    for (const step of lane.steps) {
      const a = col(step.start);
      const b = Math.max(a, col(step.end));
      for (let i = a; i <= b; i++) cells[i] = onPath.has(step) ? '#' : '=';
    }
    return `${lane.name.padEnd(label)} |${cells.join('')}|`;
  });
  const eff = parallelEfficiency(all);
  const foot = `${''.padEnd(label)}  0${`${(span / 1000).toFixed(1)}s`.padStart(width - 1)}`;
  const summary = `${attempt.taskId} seed ${attempt.seed}: ${attempt.verdict}, $${attempt.costUsd.toFixed(2)}, ${attempt.team.parts} of ${attempt.team.workers} workers used${eff === null ? '' : `, parallel efficiency ${Math.round(eff * 100)}%`}`;
  const found = tags(attempt).map((t) => `  [${t.group}] ${t.says}`);
  return [summary, ...rows, foot, ...found].join('\n');
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/* v8 ignore start -- the command line; the functions above are what's tested */
if (import.meta.url === `file://${process.argv[1]}`) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { task: { type: 'string' }, seed: { type: 'string' }, width: { type: 'string' } } });
  const file = positionals[0];
  if (!file) {
    console.error('usage: node bench/trace.ts <results.jsonl> [--task ID] [--seed N] [--width 72]');
    process.exit(2);
  }
  const attempts = teamAttempts(fs.readFileSync(file, 'utf8')).filter((a) => (!values.task || a.taskId === values.task) && (values.seed === undefined || a.seed === Number(values.seed)));
  if (!attempts.length) {
    console.error('No team attempts in that file.');
    process.exit(1);
  }
  for (const attempt of attempts) console.log(`${renderLanes(attempt, Number(values.width ?? 72))}\n`);
  if (attempts.length > 1) {
    console.log('Failure tags across all of them:');
    for (const t of tally(attempts)) console.log(`  ${String(t.count).padStart(4)}  ${t.id} (${t.group})`);
  }
}
/* v8 ignore stop */
