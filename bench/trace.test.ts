import { describe, expect, it } from 'vitest';
import type { Step } from './team.ts';
import { criticalPath, lanes, parallelEfficiency, renderLanes, tags, tally, teamAttempts, type TeamAttempt } from './trace.ts';

const step = (role: Step['role'], start: number, end: number, part?: string, outcome = 'patch'): Step => ({ role, start, end, costUsd: 0.01, outcome, ...(part ? { part } : {}) });

// A planner, two workers (b is the slow one), a merge.
const steps: Step[] = [step('planner', 0, 10, undefined, '2 parts'), step('worker', 11, 40, 'a'), step('worker', 11, 90, 'b'), step('merge', 91, 95, undefined, '2 merged')];
const attempt = (over: Partial<TeamAttempt> = {}, team: Partial<TeamAttempt['team']> = {}): TeamAttempt => ({
  taskId: 't1',
  seed: 0,
  verdict: 'resolved',
  costUsd: 0.04,
  ...over,
  team: { workers: 2, parts: 2, merged: ['a', 'b'], conflicted: [], steps, plan: { readable: true }, ...team },
});

describe('reading a team attempt', () => {
  it('keeps only the results lines that came from a team', () => {
    const jsonl = [
      JSON.stringify({ taskId: 'x', seed: 0, verdict: 'resolved', costUsd: 0.01, meta: { turns: 3 } }),
      JSON.stringify({ taskId: 't1', seed: 1, verdict: 'unresolved', costUsd: 0.05, meta: { team: { workers: 2, parts: 2, steps } } }),
      '',
    ].join('\n');
    const got = teamAttempts(jsonl);
    expect(got.map((a) => [a.taskId, a.seed, a.verdict])).toEqual([['t1', 1, 'unresolved']]);
  });

  it('puts each agent on its own lane, in the order they started', () => {
    expect(lanes(steps).map((l) => l.name)).toEqual(['planner', 'a', 'b', 'merge']);
    expect(lanes([step('worker', 0, 1)])[0].name).toBe('worker');
  });
});

describe('the critical path', () => {
  it('runs through the planner, the slowest worker and the merge', () => {
    expect(criticalPath(steps).map((s) => s.part ?? s.role)).toEqual(['planner', 'b', 'merge']);
  });

  it('is the one step when nothing ran in sequence, and empty when nothing ran', () => {
    expect(criticalPath([step('worker', 0, 5, 'a'), step('worker', 0, 9, 'b')]).map((s) => s.part)).toEqual(['b']);
    expect(criticalPath([])).toEqual([]);
  });
});

describe('parallel efficiency', () => {
  it('is worker time over workers times the slowest worker', () => {
    expect(parallelEfficiency(steps)).toBeCloseTo((29 + 79) / (2 * 79));
  });
  it('is 1 for one worker or workers that took no time, and null with no workers', () => {
    expect(parallelEfficiency([step('worker', 0, 5, 'a')])).toBe(1);
    expect(parallelEfficiency([step('worker', 3, 3, 'a')])).toBe(1);
    expect(parallelEfficiency([step('planner', 0, 5)])).toBeNull();
  });
});

describe('failure tags', () => {
  it('gives a clean resolved attempt none', () => {
    expect(tags(attempt())).toEqual([]);
  });

  it('names a plan that could not be read, or one that kept the task whole', () => {
    expect(tags(attempt({}, { parts: 1, plan: { readable: false } })).map((t) => t.id)).toEqual(['plan-unreadable']);
    expect(tags(attempt({}, { parts: 1, plan: { readable: true } })).map((t) => t.id)).toEqual(['no-split']);
    expect(tags(attempt({}, { parts: 0, steps: [steps[0]] })).map((t) => t.id)).toEqual(['no-plan']);
  });

  it('names workers that changed nothing and parts that clashed', () => {
    const quiet = [steps[0], step('worker', 11, 40, 'a', 'no change'), steps[2], steps[3]];
    const found = tags(attempt({ verdict: 'unresolved' }, { steps: quiet, merged: ['b'], conflicted: ['a'] }));
    expect(found.map((t) => [t.id, t.group])).toEqual([
      ['empty-part', 'misalignment'],
      ['merge-clash', 'misalignment'],
    ]);
    expect(found[1].says).toBe('1 part clashed with work already merged and was left out: a.');
  });

  it('says when everything merged and the tests still failed, and names a bad patch or tampering', () => {
    expect(tags(attempt({ verdict: 'unresolved' })).map((t) => t.id)).toEqual(['merged-but-wrong']);
    expect(tags(attempt({ verdict: 'patch-failed' })).map((t) => t.group)).toEqual(['verification']);
    expect(tags(attempt({ verdict: 'tampered' })).map((t) => t.id)).toEqual(['tampered']);
    expect(tags(attempt({}, { conflicted: ['a', 'b'], merged: [] }))[0].says).toContain('2 parts clashed');
  });

  it('with a checker, tells a check that passed apart from a repair that did nothing or did not help', () => {
    const passed = { failing: 0, brokenFiles: 0, empty: false, repaired: false };
    expect(tags(attempt({ verdict: 'unresolved' }, { check: passed })).map((t) => t.id)).toEqual(['passed-check-but-wrong']);
    const idle = { ...passed, failing: 2, repaired: true, changed: false, after: { failing: 2, brokenFiles: 0 } };
    const found = tags(attempt({ verdict: 'unresolved' }, { check: idle }));
    expect(found.map((t) => t.id)).toEqual(['repair-no-change', 'repaired-but-wrong']);
    expect(found[1].says).toContain('still failing');
    expect(tags(attempt({ verdict: 'resolved' }, { check: { ...idle, changed: true, after: { failing: 0, brokenFiles: 0 } } }))).toEqual([]);
  });

  it('counts tags across attempts, most common first', () => {
    const all = [attempt({ verdict: 'unresolved' }), attempt({ verdict: 'unresolved' }), attempt({}, { parts: 1, plan: {} })];
    expect(tally(all)).toEqual([
      { id: 'merged-but-wrong', group: 'verification', count: 2 },
      { id: 'no-split', group: 'specification', count: 1 },
    ]);
  });
});

describe('drawing the lanes', () => {
  it('draws one row per agent, marks the critical path, and lists what went wrong', () => {
    const text = renderLanes(attempt({ verdict: 'unresolved' }), 20);
    const lines = text.split('\n');
    expect(lines[0]).toBe('t1 seed 0: unresolved, $0.04, 2 of 2 workers used, parallel efficiency 68%');
    expect(lines[1]).toMatch(/^planner \|###/);
    expect(lines[2]).toMatch(/^a {7}\| *=+ *\|$/);
    expect(lines[3]).toMatch(/^b {7}\| *#+ *\|$/);
    expect(lines[5]).toMatch(/0 +0\.1s$/);
    expect(lines.at(-1)).toBe('  [verification] Every part merged and the tests still failed. Nobody checked the combined result.');
  });

  it('says so when there is nothing to draw, and leaves efficiency out with no workers', () => {
    expect(renderLanes(attempt({}, { steps: [] }))).toBe('(no steps)');
    expect(renderLanes(attempt({}, { parts: 0, steps: [steps[0]] }))).not.toContain('efficiency');
  });
});
