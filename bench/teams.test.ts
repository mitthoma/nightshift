import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { byTask, compareSection, readRows, teamVsSolo, type Row } from './teams.ts';

const rows = (task: string, verdicts: string, cost = 0.02): Row[] => [...verdicts].map((v) => ({ taskId: task, verdict: v === 'R' ? 'resolved' : 'unresolved', costUsd: cost }));

describe('teams against one agent', () => {
  it('reads results from several files and groups them by task', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-teams-'));
    fs.writeFileSync(path.join(dir, 'a.jsonl'), rows('t1', 'RU').map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(dir, 'b.jsonl'), rows('t2', 'R').map((r) => JSON.stringify(r)).join('\n'));
    const all = readRows([path.join(dir, 'a.jsonl'), path.join(dir, 'b.jsonl')]);
    expect([...byTask(all)]).toEqual([
      ['t1', [1, 0]],
      ['t2', [1]],
    ]);
  });

  it('compares a team with one try, and with the best of k tries estimated from all of them', () => {
    const team = byTask([...rows('a', 'RRR'), ...rows('b', 'UUU')]);
    const solo = byTask([...rows('a', 'RUUU'), ...rows('b', 'UUUU')]);
    const one = teamVsSolo(team, solo, 1, { resamples: 200 });
    expect(one.tasks).toBe(2);
    expect(one.team).toBeCloseTo(0.5);
    expect(one.solo).toBeCloseTo(0.125);
    expect(one.point).toBeCloseTo(0.375);
    const two = teamVsSolo(team, solo, 2, { resamples: 200 });
    expect(two.solo).toBeCloseTo((1 - (3 / 4) * (2 / 3)) / 2);
  });

  it('leaves out tasks one side lacks or with too few solo tries', () => {
    const team = byTask([...rows('a', 'R'), ...rows('c', 'R')]);
    const solo = byTask(rows('a', 'U'));
    expect(teamVsSolo(team, solo, 2).tasks).toBe(0);
    expect(teamVsSolo(team, solo, 1).tasks).toBe(1);
  });

  it('writes the tables, with cost per solve and n/a where nothing was solved', () => {
    const text = compareSection([...rows('a', 'RUUU'), ...rows('b', 'UUUU')], [{ k: 2, rows: [...rows('a', 'RRR', 0.04), ...rows('b', 'UUU', 0.04)] }, { k: 4, rows: rows('b', 'UUU') }]);
    expect(text).toContain('| One agent, fresh tries | 1 of 8 |');
    expect(text).toContain('| Team of 2 | 3 of 6 | 50% (');
    expect(text).toContain('| $0.24 | $0.080 |');
    expect(text).toContain('| Team of 4 | 0 of 3 | 0% (0% to 56%) | $0.06 | n/a |');
    expect(text).toContain('| Team of 2 | one try | 50% | 13% | +38 points (');
    expect(text).toContain('| Team of 2 | best of 2 tries |');
    expect(text).toContain('| Team of 4 | best of 4 tries | 0% | 0% | +0 points');
  });
});
