import { describe, expect, it } from 'vitest';

import { STAGES } from '../stages/stages.js';
import { PIPELINE_EMBER_BOOST, clampHue, moodFor } from './stageMood.js';

describe('moodFor', () => {
  it('takes hue from the stage and accepts a StageId', () => {
    const launch = STAGES.find((s) => s.id === 'launch')!;
    expect(moodFor(launch, 'online', false).hue).toBe(275);
    expect(moodFor('launch', 'online', false)).toEqual(moodFor(launch, 'online', false));
  });

  it('gives Register more embers and wind than Plan', () => {
    const plan = moodFor('plan', 'online', false);
    const launch = moodFor('launch', 'online', false);
    expect(launch.emberRate).toBeGreaterThan(plan.emberRate);
    expect(launch.windSpeed).toBeGreaterThan(plan.windSpeed);
  });

  it('dims and desaturates when offline', () => {
    const online = moodFor('search', 'online', false);
    const offline = moodFor('search', 'offline', false);
    expect(offline.emberRate).toBeLessThan(online.emberRate);
    expect(offline.saturation).toBeLessThan(online.saturation);
    expect(online.saturation).toBe(1);
  });

  it('pulses fog only while connecting', () => {
    expect(moodFor('search', 'connecting', false).fogPulse).toBe(true);
    expect(moodFor('search', 'online', false).fogPulse).toBe(false);
    expect(moodFor('search', 'offline', false).fogPulse).toBe(false);
  });

  it('raises ember rate by 30% while a pipeline is active', () => {
    const idle = moodFor('launch', 'online', false);
    const active = moodFor('launch', 'online', true);
    expect(active.emberRate).toBeCloseTo(idle.emberRate * PIPELINE_EMBER_BOOST);
    expect(PIPELINE_EMBER_BOOST).toBe(1.3);
  });

  it('keeps hue and fog in range for every stage and status', () => {
    for (const stage of STAGES) {
      for (const status of ['online', 'connecting', 'offline'] as const) {
        for (const active of [false, true]) {
          const m = moodFor(stage, status, active);
          expect(m.hue).toBeGreaterThanOrEqual(0);
          expect(m.hue).toBeLessThan(360);
          expect(m.fogOpacity).toBeGreaterThanOrEqual(0);
          expect(m.fogOpacity).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('clampHue wraps into [0, 360)', () => {
    expect(clampHue(360)).toBe(0);
    expect(clampHue(-30)).toBe(330);
    expect(clampHue(725)).toBe(5);
    expect(clampHue(Number.NaN)).toBe(0);
  });
});
