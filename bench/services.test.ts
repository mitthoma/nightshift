// A real throwaway Postgres, when this machine has the binaries (GitHub's Ubuntu runners do).

import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { freePort, postgresBin, startServices } from './services.ts';

describe('services', () => {
  it('finds a free port', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
  });

  it('starts nothing when nothing is needed', async () => {
    const s = await startServices([]);
    expect(s.env).toEqual({});
    s.stop();
  });

  it('says where to point it when there is no Postgres', async () => {
    const saved = process.env.PG_BIN;
    process.env.PG_BIN = '/nowhere';
    try {
      expect(postgresBin()).toBe('/nowhere');
      await expect(startServices(['postgres'])).rejects.toThrow(/initdb failed|ENOENT/);
    } finally {
      if (saved === undefined) delete process.env.PG_BIN;
      else process.env.PG_BIN = saved;
    }
  });

  it.skipIf(!postgresBin())('starts a database the tests can reach, and removes it', async () => {
    const s = await startServices(['postgres']);
    try {
      expect(s.env.DATABASE_URL).toMatch(/^postgres:\/\/postgres@127\.0\.0\.1:\d+\/postgres$/);
      const psql = `${postgresBin()}/psql`;
      expect(execFileSync(psql, [s.env.DATABASE_URL, '-tAc', 'select 40 + 2'], { encoding: 'utf8' }).trim()).toBe('42');
    } finally {
      s.stop();
    }
  }, 60_000);
});
