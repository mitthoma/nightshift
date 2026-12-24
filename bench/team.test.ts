// The team runner's parts, then whole teams through the real grader on the fixture repo.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git } from './git.ts';
import { isRejection, mineRepo } from './mine.ts';
import { agentByName, execute } from './run.ts';
import { byFixFiles, claudePlanner, clobberWorker, jsonObjects, mergePatches, partsFrom, planPrompt, plantedWorker, regressions, repairStatement, team, visibleTestFiles, visibleTests, wholeTask, workerStatement, type Planner, type Step } from './team.ts';
import { buildFixture, META, type Fixture } from './test/fixture.ts';
import type { Task } from './types.ts';
import { validate } from './validate.ts';
import { BENCH_AUTHOR } from './workspace.ts';

describe('what a worker is told', () => {
  it('puts its part first and the whole task after', () => {
    const s = workerStatement({ id: 'p0', brief: 'The parser.', paths: ['src/parse.ts'] }, '# Task\n\nDo it all.', 3);
    expect(s.indexOf('Your part: The parser.')).toBeLessThan(s.indexOf('# Task'));
    expect(s).toContain('one of 3 people');
    expect(s).toContain('`src/parse.ts`');
    expect(workerStatement({ id: 'p0', brief: 'All of it.' }, 'x', 1)).not.toContain('expects this part to touch');
  });
});

describe('merging the parts', () => {
  let dir: string;
  const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
  const patchFor = (edit: (ls: string[]) => string[], extra?: [string, string]): string => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-merge-src-'));
    execFileSync('git', ['clone', '-q', dir, scratch]);
    fs.writeFileSync(path.join(scratch, 'a.txt'), `${edit([...lines]).join('\n')}\n`);
    if (extra) fs.writeFileSync(path.join(scratch, extra[0]), extra[1]);
    git(scratch, ['add', '-A']);
    const p = git(scratch, ['diff', '--cached', '--binary', 'HEAD']);
    fs.rmSync(scratch, { recursive: true, force: true });
    return p;
  };

  beforeAll(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-merge-'));
    dir = path.join(root, 'repo');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'a.txt'), `${lines.join('\n')}\n`);
    git(dir, ['init', '-q', '-b', 'main']);
    git(dir, ['add', '-A']);
    git(dir, [...BENCH_AUTHOR, 'commit', '-q', '-m', 'base']);
  });

  it('merges parts that touch different lines, and leaves out one that clashes, whole', () => {
    const p1 = patchFor((ls) => ((ls[1] = 'two, by worker one'), ls));
    const p2 = patchFor((ls) => ((ls[8] = 'nine, by worker two'), ls));
    const p3 = patchFor((ls) => ((ls[1] = 'two, by worker three'), ls), ['new.txt', 'from worker three\n']);
    const { merged, conflicted } = mergePatches(dir, [
      { part: 'one', patch: p1 },
      { part: 'two', patch: p2 },
      { part: 'three', patch: p3 },
      { part: 'empty', patch: '' },
    ]);
    expect(merged).toEqual(['one', 'two']);
    expect(conflicted).toEqual(['three']);
    const text = fs.readFileSync(path.join(dir, 'a.txt'), 'utf8');
    expect(text).toContain('two, by worker one');
    expect(text).toContain('nine, by worker two');
    expect(text).not.toContain('<<<<<<<');
    expect(fs.existsSync(path.join(dir, 'new.txt'))).toBe(false); // nothing of the part that clashed is left
  });
});

describe('teams through the real grader', () => {
  let fx: Fixture;
  let task: Task;
  const cacheDir = path.join(os.tmpdir(), 'bench-cache-unused');

  beforeAll(async () => {
    fx = buildFixture();
    const pr = mineRepo(fx.dir, 'someone/calc', META).candidates.find((c) => c.id === 'calc-pr2')!;
    const result = await validate(fx.dir, pr, { allowInstall: false, cacheDir, runs: 2 });
    if (isRejection(result)) throw new Error(result.detail);
    task = result;
  }, 60_000);
  afterAll(() => fx.cleanup());

  const runTeam = async (agent: ReturnType<typeof team>) => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-team-out-')), 'r.jsonl');
    const [g] = await execute({ agent, tasks: [task], seeds: 1, attemptBudgetUsd: 1 }, { reposDir: fx.root, cacheDir, allowInstall: false, out });
    const line = JSON.parse(fs.readFileSync(out, 'utf8').trim()) as { meta: { team: { steps: Step[]; merged: string[]; conflicted: string[]; parts: number } } };
    return { g, team: line.meta.team };
  };

  it('a team whose workers all do their part resolves the task, and keeps a timeline', async () => {
    const { g, team: t } = await runTeam(team('control', { planner: byFixFiles, worker: plantedWorker(1), workers: 3 }));
    expect(g.verdict).toBe('resolved');
    expect(t.parts).toBe(1); // the fix touches one source file
    expect(t.steps.map((s) => s.role)).toEqual(['planner', 'worker', 'merge']);
    for (const s of t.steps) expect(s.end).toBeGreaterThanOrEqual(s.start);
  }, 30_000);

  it('a team whose workers do nothing resolves nothing', async () => {
    const { g } = await runTeam(team('idle', { planner: wholeTask, worker: plantedWorker(0), workers: 1 }));
    expect(g.verdict).toBe('unresolved');
  }, 30_000);

  it('two workers rewriting the same file: one merges, the other is reported, and the grade follows', async () => {
    const twoParts: Planner = { name: 'two', paid: false, plan: async () => ({ parts: [{ id: 'a', brief: 'x' }, { id: 'b', brief: 'y' }], costUsd: 0, meta: {} }) };
    const { g, team: t } = await runTeam(team('clash', { planner: twoParts, worker: clobberWorker, workers: 2 }));
    expect(t.merged).toHaveLength(1);
    expect(t.conflicted).toHaveLength(1);
    expect(g.verdict).toBe('unresolved');
  }, 30_000);

  it('a planner that asks for more parts than workers gets as many workers as there are', async () => {
    const many: Planner = { name: 'many', paid: false, plan: async () => ({ parts: ['a', 'b', 'c', 'd'].map((id) => ({ id, brief: id })), costUsd: 0, meta: {} }) };
    const { team: t } = await runTeam(team('capped', { planner: many, worker: plantedWorker(0), workers: 2 }));
    expect(t.parts).toBe(2);
  }, 30_000);

  const twoParts: Planner = { name: 'two', paid: false, plan: async () => ({ parts: [{ id: 'a', brief: 'x' }, { id: 'b', brief: 'y' }], costUsd: 0, meta: {} }) };
  type Checked = { failing: number; brokenFiles: number; empty: boolean; repaired: boolean; changed?: boolean; after?: { failing: number; brokenFiles: number } };

  it('with a checker, a team whose parts all land is checked once and not sent back', async () => {
    const { g, team: t } = await runTeam(team('checked', { planner: byFixFiles, worker: plantedWorker(1), workers: 3, check: visibleTests }));
    expect(g.verdict).toBe('resolved');
    expect(t.steps.map((s) => s.role)).toEqual(['planner', 'worker', 'merge', 'check']);
    expect(t.steps.at(-1)!.outcome).toBe('passed');
    expect((t as unknown as { check: Checked }).check).toMatchObject({ failing: 0, repaired: false });
  }, 60_000);

  it('the checker catches a clash that broke the visible tests, and the repair fixes it', async () => {
    const { g, team: t } = await runTeam(team('clash-checked', { planner: twoParts, worker: clobberWorker, workers: 2, check: visibleTests, repairer: plantedWorker(1) }));
    const check = (t as unknown as { check: Checked }).check;
    expect(t.conflicted).toHaveLength(1);
    expect(check.failing + check.brokenFiles).toBeGreaterThan(0);
    expect(check).toMatchObject({ repaired: true, changed: true, after: { failing: 0, brokenFiles: 0 } });
    expect(t.steps.map((s) => s.role)).toEqual(['planner', 'worker', 'worker', 'merge', 'check', 'repair', 'check']);
    expect(g.verdict).toBe('resolved');
  }, 60_000);

  it('a team that changed nothing is sent back, and a repair that also does nothing still fails', async () => {
    const sent = await runTeam(team('idle-checked', { planner: wholeTask, worker: plantedWorker(0), workers: 1, check: visibleTests, repairer: plantedWorker(1) }));
    expect((sent.team as unknown as { check: Checked }).check).toMatchObject({ empty: true, repaired: true });
    expect(sent.g.verdict).toBe('resolved');
    const lazy = await runTeam(team('idle-twice', { planner: wholeTask, worker: plantedWorker(0), workers: 1, check: visibleTests }));
    expect((lazy.team as unknown as { check: Checked }).check).toMatchObject({ empty: true, repaired: true, changed: false });
    expect(lazy.g.verdict).toBe('unresolved');
  }, 60_000);

  it('the checker never sees the grading tests', async () => {
    const seen: string[][] = [];
    const spy: typeof visibleTests = async (ctx, dir, pkg) => {
      seen.push(visibleTestFiles(dir));
      return visibleTests(ctx, dir, pkg);
    };
    await runTeam(team('spy', { planner: twoParts, worker: clobberWorker, workers: 2, check: spy, repairer: plantedWorker(0) }));
    expect(seen.length).toBeGreaterThan(0);
    for (const files of seen) for (const hidden of task.hiddenTests) expect(files).not.toContain(hidden);
  }, 60_000);

  it('a plan with no parts is an attempt that changed nothing', async () => {
    const none: Planner = { name: 'none', paid: false, plan: async () => ({ parts: [], costUsd: 0.01, meta: {} }) };
    const { g, team: t } = await runTeam(team('empty', { planner: none, worker: plantedWorker(1), workers: 2 }));
    expect(g.verdict).toBe('unresolved');
    expect(t.parts).toBe(0);
  }, 30_000);
});

describe('the Claude planner', () => {
  it('reads the parts from the last JSON object in its answer, and keeps them sane', () => {
    const text = 'Thinking... {"draft": true}\nHere it is: {"parts": [{"id": "a b c", "brief": "Do the parser", "paths": ["src/p.ts", 3]}, {"brief": "Do the CLI"}, {"id": "x"}, {"brief": "extra"}]}';
    const parts = partsFrom(text, 2);
    expect(parts).toEqual([
      { id: 'p0', brief: 'Do the parser', paths: ['src/p.ts'] },
      { id: 'p1', brief: 'Do the CLI' },
    ]);
    expect(partsFrom('no json here', 3)).toEqual([]);
    expect(partsFrom('{"parts": "nope"}', 3)).toEqual([]);
    expect(planPrompt('Fix it.', 4)).toContain('at most 4 parts');
  });

  it('runs read-only, and falls back to one part when the plan is unreadable', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-planner-'));
    const good = path.join(dir, 'good.mjs');
    const answer = JSON.stringify({ type: 'result', total_cost_usd: 0.02, num_turns: 3, result: '{"parts":[{"id":"p0","brief":"one"},{"id":"p1","brief":"two"}]}' });
    fs.writeFileSync(good, `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));\nconsole.log(${JSON.stringify(answer)});\n`, { mode: 0o755 });
    const ctx = { task: { statement: 'Fix it.' } as Task, workdir: dir, seed: 0, budgetUsd: 0.1, repoDir: dir };
    const planned = await claudePlanner({ bin: good, model: 'm' }).plan(ctx, 3);
    expect(planned.parts.map((p) => p.id)).toEqual(['p0', 'p1']);
    expect(planned.costUsd).toBe(0.02);
    const args = JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8')) as string[];
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Read,Glob,Grep');
    expect(args[args.indexOf('--max-budget-usd') + 1]).toBe('0.10');

    const bad = path.join(dir, 'bad.mjs');
    fs.writeFileSync(bad, '#!/usr/bin/env node\nconsole.log("not json");\n', { mode: 0o755 });
    const fallback = await claudePlanner({ bin: bad }).plan(ctx, 3);
    expect(fallback.parts).toEqual([{ id: 'all', brief: 'All of it (the plan could not be read).' }]);
    expect(fallback.meta).toMatchObject({ readable: false });
  });
});

describe('team names', () => {
  it('builds teams from a name, and refuses ones it does not know', () => {
    expect(agentByName('team:2:planted:1')?.name).toBe('team:2:planted:1');
    expect(agentByName('team:2:planted:1')?.paid).toBe(false);
    expect(agentByName('team:4:claude:claude-haiku-5-5')?.paid).toBe(true);
    expect(agentByName('team:0:planted:1')).toBeUndefined();
    expect(agentByName('team:17:planted:1')).toBeUndefined();
    expect(agentByName('team:2:planted:2')).toBeUndefined();
    expect(agentByName('team:2:somebody')).toBeUndefined();
  });
});

describe('finding JSON in an answer', () => {
  it('skips braces inside strings and keeps each top-level object', () => {
    expect(jsonObjects('a {"x": "}{"} b {"y": {"z": 1}} c {')).toEqual(['{"x": "}{"}', '{"y": {"z": 1}}']);
    expect(jsonObjects('{"q": "a \\" } b"}')).toEqual(['{"q": "a \\" } b"}']);
  });
});

describe('the checker', () => {
  it('counts only what got worse: tests that passed and fail now, new tests that fail, files that stopped loading', () => {
    const before = { tests: { a: 'pass', b: 'fail', c: 'pass', d: 'skip' } as const, brokenFiles: ['old.test.ts'] };
    const after = { tests: { a: 'fail', b: 'fail', c: 'pass', d: 'fail', e: 'fail', f: 'pass' } as const, brokenFiles: ['old.test.ts', 'new.test.ts'] };
    expect(regressions(before, after)).toEqual({ failing: ['a', 'e'], brokenFiles: ['new.test.ts'] });
    expect(regressions(after, after)).toEqual({ failing: [], brokenFiles: [] });
  });

  it('tells the repairer what broke and what was left out, then the task', () => {
    const s = repairStatement('# Task\n\nDo it.', { failing: Array.from({ length: 35 }, (_, i) => `t${i}`), brokenFiles: ['x.test.ts'], conflicted: [{ part: 'b', patch: 'diff --git a/y b/y' }], empty: false }, 2);
    expect(s).toContain('2 people');
    expect(s).toContain('- t29');
    expect(s).not.toContain('- t30\n');
    expect(s).toContain('and 5 more');
    expect(s).toContain('x.test.ts');
    expect(s).toContain('Part b clashed');
    expect(s.indexOf('Part b')).toBeLessThan(s.indexOf('# Task'));
    expect(repairStatement('t', { failing: [], brokenFiles: [], conflicted: [], empty: true }, 1)).toContain('Nobody changed anything');
  });

  it('builds checked teams from a name', () => {
    expect(agentByName('team:2+check:planted:1')?.name).toBe('team:2+check:planted:1');
    expect(agentByName('team:2+check:claude:claude-haiku-5-5')?.paid).toBe(true);
    expect(agentByName('team:2+chek:planted:1')).toBeUndefined();
  });
});
