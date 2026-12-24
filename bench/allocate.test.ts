// The allocator's policies on tries whose outcomes are planted, so the right answer is known.

import { describe, expect, it } from 'vitest';
import { compare, fixed, handIn, oracle, poolFrom, signalQuality, spread, untilGreen, type Pool, type Try } from './allocate.ts';

const t = (resolved: boolean, green: boolean, costUsd = 0.02): Try => ({ resolved, green, costUsd });

describe('handing in', () => {
  it('hands in the first green try, else the last one paid for', () => {
    expect(handIn([t(false, false), t(true, true), t(false, true)])?.resolved).toBe(true);
    expect(handIn([t(true, false), t(false, false)])?.resolved).toBe(false);
    expect(handIn([])).toBeUndefined();
  });
});

describe('policies', () => {
  // Task a: the first try is green and right. Task b: two red, then a green right one. Task c: never right.
  const tasks = [[t(true, true), t(true, true)], [t(false, false), t(false, false), t(true, true)], [t(false, true), t(false, false)]];

  it('k each pays for k tries everywhere and hands in by the signal', () => {
    expect(fixed(1).run(tasks)).toEqual({ solved: 1, spentUsd: 0.06, tries: 3 });
    expect(fixed(3).run(tasks).tries).toBe(7);
    expect(fixed(3).run(tasks).solved).toBe(2);
  });

  it('until green stops paying for a task once it looks done', () => {
    const o = untilGreen(3).run(tasks);
    expect(o.tries).toBe(5); // a: 1, b: 3, c: 1 (its first try is green, and wrong)
    expect(o.solved).toBe(2);
  });

  it('a shared budget goes round the unfinished tasks and stops before it would overspend', () => {
    const o = spread(0.09, 3).run(tasks);
    expect(o.spentUsd).toBeLessThanOrEqual(0.09 + 1e-12);
    expect(o.tries).toBe(4); // round one: a, b, c; round two: b; round three: b would pass the budget
    expect(o.solved).toBe(1);
    expect(spread(1, 3).run(tasks).solved).toBe(2);
  });

  it('the oracle counts any right try, which nobody can buy', () => {
    expect(oracle(2).run(tasks).solved).toBe(1);
    expect(oracle(3).run(tasks).solved).toBe(2);
  });
});

describe('comparing on resampled draws', () => {
  const pool: Pool = {
    tries: new Map([
      ['a', [t(true, true), t(false, false), t(false, false), t(false, false)]],
      ['b', [t(true, true), t(false, false), t(false, false), t(false, false)]],
      ['c', [t(false, true), t(false, true), t(false, true), t(false, true)]],
    ]),
    clusterOf: new Map([['a', 'x'], ['b', 'x'], ['c', 'c']]),
  };

  it('is the same for the same seed, and a policy against itself differs by exactly nothing', () => {
    const one = compare(pool, [fixed(1), fixed(1)], { resamples: 200, seed: 7 });
    expect(one).toEqual(compare(pool, [fixed(1), fixed(1)], { resamples: 200, seed: 7 }));
    expect(one[1].versusFirst).toEqual({ mean: 0, low: 0, high: 0 });
  });

  it('more tries handed in by a signal that only fires on right answers beat one try', () => {
    const [base, four] = compare(pool, [fixed(1), untilGreen(4)], { resamples: 500, seed: 3 });
    expect(four.solved.mean).toBeGreaterThan(base.solved.mean);
    expect(four.versusFirst.low).toBeGreaterThanOrEqual(0);
  });

  it('reads a signals file and says how good the signal is', () => {
    const p = poolFrom('{"taskId":"a","resolved":true,"costUsd":0.01,"green":true}\n{"taskId":"a","resolved":false,"costUsd":0.01,"green":true}\n{"taskId":"b","resolved":true,"costUsd":0.01,"green":false}\n', [{ id: 'a', cluster: 'k' }]);
    expect(p.tries.get('a')).toHaveLength(2);
    expect(p.clusterOf.get('a')).toBe('k');
    expect(signalQuality(p)).toEqual({ green: 2, greenResolved: 1, notGreen: 1, notGreenResolved: 1 });
  });
});
