// The benchmark's command-line scripts, run as separate processes the way a person runs them:
// mine a small repo built for the test, validate what it finds, run the free control agents,
// and write the report. Then check that a paid agent refuses to start without a spend limit.
// Nothing here reaches GitHub or Anthropic.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { buildFixture, type Fixture } from '../bench/test/fixture.ts';
import { ROOT } from './support/cli.ts';

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function bench(script: string, args: string[], env: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bench', `${script}.ts`), ...args], {
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? os.tmpdir(), NODE_NO_WARNINGS: '1', BENCH_OFFLINE: '1', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

test.describe('bench', () => {
  let fx: Fixture;
  let out: string;

  test.beforeAll(() => {
    fx = buildFixture();
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-e2e-'));
  });
  test.afterAll(() => {
    fx.cleanup();
    fs.rmSync(out, { recursive: true, force: true });
  });

  test('mine, validate, run every control, report', async () => {
    test.setTimeout(120_000);
    const candidates = path.join(out, 'calc.json');
    const mined = await bench('mine', [fx.dir, 'someone/calc', candidates]);
    expect(mined.code).toBe(0);
    expect(mined.stderr).toContain('someone/calc: 2 candidates');

    const validated = await bench('validate', [fx.root, candidates, '--runs', '2', '--out-dir', out]);
    expect(validated.code).toBe(0);
    expect(validated.stderr).toContain('calc-pr2: task, 2 fail-to-pass, 1 pass-to-pass');
    expect(validated.stderr).toMatch(/nothing-fails-before/);
    const suite = path.join(out, 'tasks.json');
    expect(JSON.parse(fs.readFileSync(suite, 'utf8'))).toHaveLength(1);

    const results: string[] = [];
    for (const agent of ['oracle', 'null', 'overwrite', 'tamper']) {
      const file = path.join(out, `${agent}.jsonl`);
      const run = await bench('run', ['--agent', agent, '--suite', suite, '--repos', fx.root, '--out', file]);
      expect(run.code, run.stderr).toBe(0);
      expect(run.stderr).toContain('No spend.');
      results.push(file);
    }

    const report = await bench('report', ['--suite', suite, ...results]);
    expect(report.code).toBe(0);
    expect(report.stdout).toContain('1 tasks.');
    for (const agent of ['oracle', 'null', 'overwrite', 'tamper']) expect(report.stdout).toContain(`**${agent}**: 1 of 1 as expected`);
    expect(report.stdout).not.toContain('NOT as expected');

    // The same suite through the fleet runner: child processes, sandboxed grading, the same verdict.
    const fleetOut = path.join(out, 'fleet.jsonl');
    const fleet = await bench('fleet', ['--agent', 'oracle', '--suite', suite, '--repos', fx.root, '--concurrency', '2', '--graders', '1', '--seeds', '2', '--out', fleetOut]);
    expect(fleet.code, fleet.stderr).toBe(0);
    expect(fleet.stderr).toContain('2 attempts in');
    const lines = fs.readFileSync(fleetOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => l.verdict)).toEqual(['resolved', 'resolved']);

    // Hand-written statements, from rewrites.json next to the suite, are used and marked.
    fs.writeFileSync(path.join(out, 'rewrites.json'), JSON.stringify({ 'calc-pr2': { title: 'Multiply', body: 'Add multiplication.', why: 'test' } }));
    const rewrittenOut = path.join(out, 'fleet-rewritten.jsonl');
    const rewritten = await bench('fleet', ['--agent', 'oracle', '--suite', suite, '--repos', fx.root, '--concurrency', '1', '--statements', 'rewritten', '--out', rewrittenOut]);
    expect(rewritten.code, rewritten.stderr).toBe(0);
    expect(JSON.parse(fs.readFileSync(rewrittenOut, 'utf8').trim()).rewritten).toBe(true);
    expect((await bench('fleet', ['--agent', 'oracle', '--suite', suite, '--statements', 'improved'])).code).toBe(2);

    // And a tiny load test over it.
    const load = await bench('load', ['--suite', suite, '--repos', fx.root, '--levels', '1,2', '--latency', '0.2', '--graders', '1', '--out-dir', out]);
    expect(load.code, load.stderr).toBe(0);
    const loadMd = fs.readFileSync(path.join(out, 'LOAD.md'), 'utf8');
    expect(loadMd).toContain('Every attempt got the same verdict at every level.');
  });

  test('the fleet will not start a paid agent without a spend limit', async () => {
    const suite = path.join(out, 'one-fleet.json');
    fs.writeFileSync(suite, JSON.stringify([{ id: 'x', review: 'unreviewed' }]));
    const refused = await bench('fleet', ['--agent', 'claude', '--suite', suite, '--concurrency', '4']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('Pass --spend-limit');
  });

  test('a paid agent will not start without a spend limit', async () => {
    const suite = path.join(out, 'one.json');
    fs.writeFileSync(suite, JSON.stringify([{ id: 'x', review: 'unreviewed' }]));
    const refused = await bench('run', ['--agent', 'claude', '--suite', suite, '--dry-run']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('Pass --spend-limit');

    const planned = await bench('run', ['--agent', 'claude', '--suite', suite, '--seeds', '3', '--attempt-budget', '0.5', '--spend-limit', '1', '--dry-run']);
    expect(planned.code).toBe(0);
    expect(planned.stderr).toContain('1 tasks x 3 seeds = 3 attempts. Worst case $1.50; 2 attempts fit under the limit.');
  });

  test('says how to call each script', async () => {
    expect((await bench('run', [])).code).toBe(2);
    expect((await bench('mine', [])).code).toBe(2);
    expect((await bench('validate', [])).code).toBe(2);
    expect((await bench('fleet', [])).code).toBe(2);
  });
});
