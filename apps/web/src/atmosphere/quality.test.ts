import { describe, expect, it } from 'vitest';
import { TIER_PARTICLES, adaptQuality, effectiveTier, initialTier, tierForFx } from './quality.js';

const frames = (n: number, ms: number) => Array.from({ length: n }, () => ms);

describe('adaptQuality', () => {
  it('keeps the tier with fewer than 60 samples', () => {
    expect(adaptQuality(frames(59, 100), 0)).toBe(0);
  });

  it('degrades one step when the average exceeds 20ms', () => {
    expect(adaptQuality(frames(60, 25), 0)).toBe(1);
    expect(adaptQuality(frames(60, 25), 2)).toBe(3);
  });

  it('does not degrade at or under budget and never recovers', () => {
    expect(adaptQuality(frames(60, 20), 1)).toBe(1);
    expect(adaptQuality(frames(60, 5), 2)).toBe(2);
  });

  it('stays at tier 3 and clamps out-of-range tiers', () => {
    expect(adaptQuality(frames(60, 50), 3)).toBe(3);
    expect(adaptQuality(frames(60, 50), 9)).toBe(3);
    expect(adaptQuality(frames(10, 50), -2)).toBe(0);
  });
});

describe('initialTier', () => {
  it('starts at 1 on low-core or data-saving devices', () => {
    expect(initialTier({ hardwareConcurrency: 4 })).toBe(1);
    expect(initialTier({ hardwareConcurrency: 8, reducedData: true })).toBe(1);
    expect(initialTier({ hardwareConcurrency: 8, saveData: true })).toBe(1);
  });

  it('starts at 0 otherwise, including unknown core count', () => {
    expect(initialTier({ hardwareConcurrency: 8 })).toBe(0);
    expect(initialTier({})).toBe(0);
  });
});

describe('tierForFx / effectiveTier', () => {
  it('maps fx quality to tiers', () => {
    expect([tierForFx('high'), tierForFx('medium'), tierForFx('low'), tierForFx('off')]).toEqual([
      0, 1, 2, 3,
    ]);
  });

  it('takes the more conservative tier', () => {
    expect(effectiveTier(1, 'high')).toBe(1);
    expect(effectiveTier(0, 'low')).toBe(2);
    expect(TIER_PARTICLES[effectiveTier(2, 'off')]).toBe(0);
  });
});
