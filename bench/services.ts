// Throwaway services a task's tests need. Today that is Postgres: platform's database tests
// expect DATABASE_URL, the way its CI's service container provides it.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Service } from './types.ts';
import { tempDir } from './workspace.ts';

export interface Running {
  env: Record<string, string>;
  stop(): void;
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** The folder with initdb and pg_ctl: PG_BIN if set, else the newest /usr/lib/postgresql/<n>/bin. */
export function postgresBin(): string | undefined {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  const root = '/usr/lib/postgresql';
  if (!fs.existsSync(root)) return undefined;
  const versions = fs.readdirSync(root).filter((v) => /^\d+$/.test(v)).sort((a, b) => Number(b) - Number(a));
  return versions.length ? path.join(root, versions[0], 'bin') : undefined;
}

/** Postgres refuses to run as root, so as root the server runs as the `postgres` user (or PG_USER). */
function asUser(command: string, args: string[]): [string, string[]] {
  if (process.getuid?.() !== 0) return [command, args];
  return ['runuser', ['-u', process.env.PG_USER || 'postgres', '--', command, ...args]];
}

export async function startPostgres(): Promise<Running> {
  const bin = postgresBin();
  if (!bin) throw new Error('No Postgres found. Set PG_BIN to the folder holding initdb and pg_ctl.');
  const dir = tempDir('bench-pg-');
  const data = path.join(dir, 'data');
  if (process.getuid?.() === 0) execFileSync('chown', [process.env.PG_USER || 'postgres', dir]);
  const port = await freePort();
  const run = (cmd: string, args: string[]) => {
    const [c, a] = asUser(path.join(bin, cmd), args);
    const r = spawnSync(c, a, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${cmd} failed: ${String(r.stderr || r.stdout || r.error?.message || '').slice(0, 500)}`);
  };
  try {
    run('initdb', ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--no-sync']);
    run('pg_ctl', ['-D', data, '-l', path.join(dir, 'log'), '-w', '-o', `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off`, 'start']);
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    env: { DATABASE_URL: `postgres://postgres@127.0.0.1:${port}/postgres` },
    stop() {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

export async function startServices(services: Service[]): Promise<Running> {
  const running: Running[] = [];
  try {
    for (const s of services) if (s === 'postgres') running.push(await startPostgres());
  } catch (error) {
    for (const r of running) r.stop();
    throw error;
  }
  return {
    env: Object.assign({}, ...running.map((r) => r.env)),
    stop() {
      for (const r of running.reverse()) r.stop();
    },
  };
}
