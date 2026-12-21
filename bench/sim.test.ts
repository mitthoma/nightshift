import { describe, expect, it } from 'vitest';
import { agentByName } from './run.ts';
import { chance, hash, horizonRecovery, power, simulateRun, solves } from './sim.ts';

const tasks = [5, 10, 20, 40, 80, 160, 320, 640, 1000, 1200].flatMap((size, i) => [
  { id: `t${i}a`, cluster: `c${i}`, size },
  { id: `t${i}b`, cluster: `c${i}`, size: size + 3 },
]);

describe('simulated agents', () => {
  it('succeed half the time at the planted horizon, more below it, less above it', () => {
    const skill = { horizonLines: 100, steepness: 1 };
    expect(chance(skill, 100)).toBeCloseTo(0.5);
    expect(chance(skill, 10)).toBeGreaterThan(0.9);
    expect(chance(skill, 1000)).toBeLessThan(0.1);
  });

  it('draw the same outcome for the same task and try, every time', () => {
    const skill = { horizonLines: 100, steepness: 1 };
    expect(solves('a', skill, 't1', 100, 0)).toBe(solves('a', skill, 't1', 100, 0));
    expect(hash('x')).toBe(hash('x'));
    expect(hash('x')).not.toBe(hash('y'));
    expect(simulateRun('a', skill, tasks, 2)).toHaveLength(40);
  });

  it('let the size horizon be recovered from their results', () => {
    const r = horizonRecovery({ horizonLines: 100, steepness: 1 }, tasks, 3, 100);
    expect(r.low).toBeLessThan(100);
    expect(r.high).toBeGreaterThan(100);
    expect(r.median).toBeGreaterThan(60);
    expect(r.median).toBeLessThan(160);
  });

  it('show more power with more tries, and none for two identical agents', () => {
    const a = { horizonLines: 50, steepness: 1 };
    const b = { horizonLines: 200, steepness: 1 };
    const few = power(a, b, tasks, 1, 60, 200);
    const many = power(a, b, tasks, 5, 60, 200);
    expect(many.power).toBeGreaterThanOrEqual(few.power);
    expect(many.power).toBeGreaterThan(0.5);
    const same = power(a, a, tasks, 3, 60, 200);
    expect(same.power).toBeLessThan(0.2);
  });

  it('run through the real harness as sim:<lines>[:<steepness>]', () => {
    const agent = agentByName('sim:100:1.5')!;
    expect(agent.name).toBe('sim:100-1.5');
    expect(agent.paid).toBe(false);
    expect(agentByName('sim:40')!.name).toBe('sim:40');
    expect(agentByName('sim:abc')).toBeUndefined();
  });
});
