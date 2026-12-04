import { describe, expect, it } from 'vitest';
import { arrivalDelay, staggerDelay } from './delays.js';

describe('staggerDelay', () => {
  it('returns i * step capped at max', () => {
    expect(staggerDelay(0, 45, 420)).toBe(0);
    expect(staggerDelay(3, 45, 420)).toBe(135);
    expect(staggerDelay(100, 45, 420)).toBe(420);
  });

  it('clamps negative and NaN inputs to 0', () => {
    expect(staggerDelay(-2, 45, 420)).toBe(0);
    expect(staggerDelay(Number.NaN, 45, 420)).toBe(0);
    expect(staggerDelay(3, Number.NaN, 420)).toBe(0);
    expect(staggerDelay(3, 45, -10)).toBe(0);
    expect(staggerDelay(3, 45, Number.NaN)).toBe(0);
  });
});

describe('arrivalDelay', () => {
  it('returns an empty map for no arrivals', () => {
    expect(arrivalDelay(new Map(), 600, 45, 420).size).toBe(0);
  });

  it('staggers within a window and resets after a gap larger than windowMs', () => {
    const times = new Map([
      ['c', 1100],
      ['a', 1000],
      ['b', 1050],
      ['d', 1601], // 601 ms after bucket start -> new bucket
      ['e', 1650],
    ]);
    const d = arrivalDelay(times, 600, 45, 420);
    expect(Object.fromEntries(d)).toEqual({ a: 0, b: 45, c: 90, d: 0, e: 45 });
  });

  it('caps delays at maxMs within a large bucket', () => {
    const times = new Map(Array.from({ length: 20 }, (_, i) => [`s${i}`, i] as const));
    const d = arrivalDelay(times, 600, 45, 420);
    expect(Math.max(...d.values())).toBe(420);
    expect(d.get('s0')).toBe(0);
  });

  it('gives 0 to ids with non-finite timestamps', () => {
    const d = arrivalDelay(
      new Map([
        ['x', Number.NaN],
        ['y', 5],
      ]),
      600,
      45,
      420,
    );
    expect(d.get('x')).toBe(0);
    expect(d.get('y')).toBe(0);
  });
});
