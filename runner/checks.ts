// Runs the target repo's checks after the agent has finished, with no agent
// credential in the environment, and records which ones passed.

import { spawnSync } from 'node:child_process';
import { env, writeJson } from './lib.ts';
import { parseChecks } from './prompt.ts';
import type { Check } from './types.ts';

/** Runs each command in a shell, one after another, and records whether it passed. */
export function runChecks(commands: string[]): Check[] {
  const results: Check[] = [];
  for (const command of commands) {
    const started = Date.now();
    console.log(`\n::group::${command}`);
    const run = spawnSync(command, { shell: true, stdio: 'inherit', timeout: 15 * 60 * 1000 });
    console.log('::endgroup::');
    const ok = run.status === 0;
    results.push({ name: command, ok, seconds: Math.round((Date.now() - started) / 1000) });
    console.log(`${ok ? 'passed' : 'FAILED'}: ${command}`);
  }
  return results;
}

export function main(): Check[] {
  const results = runChecks(parseChecks(env('CHECKS')));
  writeJson(env('CHECKS_FILE'), results);
  return results;
}

if (import.meta.main) main();
