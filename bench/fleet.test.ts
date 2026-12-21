// The fleet's parts on their own, then a small fleet over the fixture repo with real child processes.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canSandboxGrade, detectSandbox, Ledger, runFleet, runStep, sandboxPrefix, Semaphore, type FleetLine } from './fleet.ts';
import { disagreements, levelStats, loadReport } from './load.ts';
import { isRejection, mineRepo } from './mine.ts';
import { buildFixture, META, type Fixture } from './test/fixture.ts';
import type { Task } from './types.ts';
import { validate } from './validate.ts';

describe('the ledger', () => {
  it('never lets spent plus held pass the limit, however many attempts are in flight', () => {
    const l = new Ledger(1, 0.3);
    expect([l.reserve(), l.reserve(), l.reserve(), l.reserve()]).toEqual([true, true, true, false]);
    expect(l.peak).toBeCloseTo(0.9);
    l.settle(0.05);
    expect(l.reserve()).toBe(true); // 0.05 spent + 0.6 still held + 0.3 = 0.95
    expect(l.reserve()).toBe(false); // 0.05 + 0.9 + 0.3 = 1.25
  });

  it('frees room as attempts report what they cost', () => {
    const l = new Ledger(1, 0.3);
    l.reserve();
    l.reserve();
    l.reserve();
    l.settle(0.1);
    l.settle(0.1);
    expect(l.reserve()).toBe(true); // 0.2 spent + 0.3 + 0.3 held = 0.8
    expect(l.spent).toBeCloseTo(0.2);
    expect(l.peak).toBeLessThanOrEqual(1);
  });

  it('shows what the sequential check would have allowed', () => {
    // Sequential: four attempts each see spent = 0 before any reports, and all four start: up to 1.2 against a limit of 1.
    const sequential = [0, 0, 0, 0].filter((spent) => spent + 0.3 <= 1).length;
    expect(sequential * 0.3).toBeGreaterThan(1);
  });

  it('does not limit free agents', () => {
    const l = new Ledger(undefined, 1);
    for (let i = 0; i < 100; i++) expect(l.reserve()).toBe(true);
  });
});

describe('the semaphore', () => {
  it('lets n through and queues the rest in order', async () => {
    const sem = new Semaphore(2);
    const order: string[] = [];
    const a = await sem.acquire();
    const b = await sem.acquire();
    const c = sem.acquire().then((r) => (order.push('c'), r));
    const d = sem.acquire().then((r) => (order.push('d'), r));
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual([]);
    a();
    a(); // releasing twice frees one slot, not two
    const rc = await c;
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(['c']);
    b();
    const rd = await d;
    expect(order).toEqual(['c', 'd']);
    rc();
    rd();
  });
});

describe('sandbox and steps', () => {
  it('only wraps steps that need no network', () => {
    expect(sandboxPrefix('none', false)).toEqual([]);
    expect(sandboxPrefix('netns', true)).toEqual([]);
    expect(sandboxPrefix('netns', false, false).slice(0, 3)).toEqual(['unshare', '--net', '--map-root-user']);
    expect(sandboxPrefix('netns', false, true).slice(0, 3)).toEqual(['unshare', '--net', 'sh']);
  });

  it('grades tasks that need Postgres outside a user namespace', () => {
    expect(canSandboxGrade({ services: [] }, false)).toBe(true);
    expect(canSandboxGrade({ services: ['postgres'] }, false)).toBe(false);
    expect(canSandboxGrade({ services: ['postgres'] }, true)).toBe(true);
  });

  it('kills a step that runs past its time, children included', async () => {
    const started = Date.now();
    const r = await runStep(['sh', '-c', 'sleep 30 & sleep 30; wait'], { PATH: process.env.PATH }, 300);
    expect(r.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('reports a step that could not start', async () => {
    const r = await runStep(['/nonexistent/binary'], {}, 1000);
    expect(r.code).toBeNull();
    expect(r.timedOut).toBe(false);
  });

  it.runIf(detectSandbox() === 'netns')('a sandboxed step reaches loopback and nothing else', async () => {
    const script = `const net=require('net');const s=net.createServer().listen(0,'127.0.0.1',()=>{net.connect(s.address().port,'127.0.0.1',()=>{require('dns').lookup('example.com',(e)=>process.exit(e?0:3))}).on('error',()=>process.exit(2))})`;
    const r = await runStep([...sandboxPrefix('netns', false), process.execPath, '-e', script], { PATH: process.env.PATH }, 10_000);
    expect(r.code).toBe(0);
  });
});

describe('load statistics', () => {
  const line = (taskId: string, verdict: string, solve: [number, number], grade: [number, number]): FleetLine =>
    ({ taskId, seed: 0, verdict, fleet: { queued: 0, solveStart: solve[0], solveEnd: solve[1], gradeStart: grade[0], gradeEnd: grade[1], concurrency: 2, graders: 1, solveTimedOut: false, gradeTimedOut: false } }) as unknown as FleetLine;

  it('times the stages and the model', () => {
    const lines = [line('a', 'resolved', [0, 10_000], [10_000, 12_000]), line('b', 'unresolved', [0, 10_000], [12_000, 14_000])];
    const st = levelStats(lines, 14_000);
    expect(st.attempts).toBe(2);
    expect(st.solveP50).toBe(10);
    expect(st.waitP95).toBeCloseTo(1.9);
    expect(st.gradeP50).toBe(2);
    expect(st.modelPerMinute).toBeCloseTo(12); // min(2/10, 1/2) per second
    expect(st.graderBusy).toBeCloseTo(4 / 14);
    expect(loadReport([st], [], 'setup')).toContain('Every attempt got the same verdict');
  });

  it('finds an attempt whose verdict changed with concurrency', () => {
    const a = [line('a', 'resolved', [0, 1], [1, 2])];
    const b = [line('a', 'error', [0, 1], [1, 2])];
    expect(disagreements([a, a])).toEqual([]);
    expect(disagreements([a, b])).toEqual(['a seed 0: error vs resolved']);
    expect(loadReport([], ['x'], 's')).toContain('1 attempts got different verdicts');
  });
});

describe('a fleet over the fixture repo', () => {
  let fx: Fixture;
  let task: Task;
  beforeAll(async () => {
    fx = buildFixture();
    const pr = mineRepo(fx.dir, 'someone/calc', META).candidates.find((c) => c.id === 'calc-pr2')!;
    const result = await validate(fx.dir, pr, { allowInstall: false, cacheDir: os.tmpdir(), runs: 2 });
    if (isRejection(result)) throw new Error(result.detail);
    task = result;
  }, 60_000);
  afterAll(() => fx.cleanup());

  it('runs attempts in child processes and gets the grades the sequential runner gets', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-fleet-test-'));
    const out = path.join(work, 'out.jsonl');
    const sandbox = detectSandbox();
    const summary = await runFleet(
      { agent: 'oracle', paid: false, tasks: [task], seeds: 3, concurrency: 3, graders: 2, attemptBudgetUsd: 1, solveTimeoutMs: 60_000, gradeTimeoutMs: 60_000 },
      { reposDir: fx.root, cacheDir: path.join(work, 'cache'), out, workRoot: path.join(work, 'w'), sandbox },
    );
    expect(summary.lines.map((l) => l.verdict)).toEqual(['resolved', 'resolved', 'resolved']);
    expect(fs.readFileSync(out, 'utf8').trim().split('\n')).toHaveLength(3);
    expect(fs.readdirSync(path.join(work, 'w'))).toEqual([]); // every attempt's folder is gone
    const nul = await runFleet(
      { agent: 'null', paid: false, tasks: [task], seeds: 1, concurrency: 1, graders: 1, attemptBudgetUsd: 1, solveTimeoutMs: 60_000, gradeTimeoutMs: 60_000 },
      { reposDir: fx.root, cacheDir: path.join(work, 'cache'), out, workRoot: path.join(work, 'w'), sandbox },
    );
    expect(nul.lines[0].verdict).toBe('unresolved');
    fs.rmSync(work, { recursive: true, force: true });
  }, 120_000);

  it('grades a step that times out as an error, and charges a paid one its cap', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-fleet-test-'));
    const summary = await runFleet(
      { agent: 'sim:100:1:30', paid: true, tasks: [task], seeds: 1, concurrency: 1, graders: 1, attemptBudgetUsd: 0.25, spendLimitUsd: 0.6, solveTimeoutMs: 1500, gradeTimeoutMs: 60_000 },
      { reposDir: fx.root, cacheDir: path.join(work, 'cache'), out: path.join(work, 'o.jsonl'), workRoot: path.join(work, 'w'), sandbox: 'none' },
    );
    expect(summary.lines[0].fleet.solveTimedOut).toBe(true);
    expect(summary.ledger.spent).toBeCloseTo(0.25);
    fs.rmSync(work, { recursive: true, force: true });
  }, 60_000);

  it('stops starting attempts when the budget cannot cover one more cap', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-fleet-test-'));
    const summary = await runFleet(
      { agent: 'oracle', paid: true, tasks: [task], seeds: 5, concurrency: 5, graders: 2, attemptBudgetUsd: 0.4, spendLimitUsd: 1, solveTimeoutMs: 60_000, gradeTimeoutMs: 60_000 },
      { reposDir: fx.root, cacheDir: path.join(work, 'cache'), out: path.join(work, 'o.jsonl'), workRoot: path.join(work, 'w'), sandbox: 'none' },
    );
    expect(summary.lines).toHaveLength(2);
    expect(summary.skipped).toBe(3);
    expect(summary.ledger.peak).toBeLessThanOrEqual(1);
    fs.rmSync(work, { recursive: true, force: true });
  }, 120_000);
});
