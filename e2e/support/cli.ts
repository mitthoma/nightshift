// Starts the runner scripts the way the workflows do: `node runner/<script>.ts`
// in a separate process, configured only through environment variables.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

export function runScript(script: string, options: { cwd: string; env: Record<string, string | undefined> }): Promise<Result> {
  // Only what a workflow step would have: a path, a home, and what the step sets.
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? options.cwd, NODE_NO_WARNINGS: '1' };
  for (const [k, v] of Object.entries(options.env)) if (v !== undefined) env[k] = v;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'runner', `${script}.ts`)], { cwd: options.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/** The two files GitHub Actions gives every step: step outputs and the job summary. */
export class ActionsFiles {
  readonly output: string;
  readonly summary: string;
  constructor(dir: string) {
    this.output = path.join(dir, 'github-output');
    this.summary = path.join(dir, 'github-step-summary.md');
    fs.writeFileSync(this.output, '');
  }

  env() {
    return { GITHUB_OUTPUT: this.output, GITHUB_STEP_SUMMARY: this.summary };
  }

  outputs(): Record<string, string> {
    const lines = fs.readFileSync(this.output, 'utf8').split('\n').filter(Boolean);
    return Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  }

  summaryText(): string {
    return fs.existsSync(this.summary) ? fs.readFileSync(this.summary, 'utf8') : '';
  }
}
