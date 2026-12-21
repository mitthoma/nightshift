// One step of one attempt, as its own process, for the fleet runner.
//
//   node bench/attempt.ts solve <spec.json> <attempt-out.json>
//   node bench/attempt.ts grade <spec.json> <attempt.json> <grade-out.json>
//
// A process per step is the sandbox boundary: the fleet gives each one its own temp folder, a time limit
// it enforces by killing the whole process group, and, for steps that need no network, a network
// namespace with nothing in it. The spec is plain JSON so the parent never shares memory with the child.

import fs from 'node:fs';
import { grade } from './grade.ts';
import { agentByName, repoOf, solveOne } from './run.ts';
import type { Attempt, Task } from './types.ts';

export interface StepSpec {
  agent: string;
  task: Task;
  seed: number;
  budgetUsd: number;
  reposDir: string;
  cacheDir: string;
  allowInstall: boolean;
  traceDir?: string;
}

if (import.meta.main) {
  const [step, specFile, ...rest] = process.argv.slice(2);
  const spec = JSON.parse(fs.readFileSync(specFile, 'utf8')) as StepSpec;
  if (step === 'solve') {
    const agent = agentByName(spec.agent);
    if (!agent) throw new Error(`unknown agent ${spec.agent}`);
    const attempt = await solveOne(agent, spec.task, spec.seed, spec.budgetUsd, spec);
    fs.writeFileSync(rest[0], JSON.stringify(attempt));
  } else if (step === 'grade') {
    const attempt = JSON.parse(fs.readFileSync(rest[0], 'utf8')) as Attempt;
    const g = await grade(repoOf(spec.reposDir, spec.task), spec.task, attempt, { cacheDir: spec.cacheDir, allowInstall: spec.allowInstall });
    fs.writeFileSync(rest[1], JSON.stringify(g));
  } else {
    console.error('usage: node bench/attempt.ts solve <spec> <out> | grade <spec> <attempt> <out>');
    process.exit(2);
  }
}
