import { describe, expect, it } from 'vitest';
import type {
  AvailabilityResult,
  LaunchPlan,
  PipelineNodeView,
  PreparationConfig,
} from '@pmh/core';
import { deriveStageStatus, unmetPrerequisite } from './deriveStageStatus.js';
import type { StageStatusLaunch } from './deriveStageStatus.js';

const result = { service: 'github', state: 'available' } as unknown as AvailabilityResult;
const plan = (confirmed: boolean): LaunchPlan => ({ name: 'pmh', services: [], confirmed });
const prep = { email: 'gmail', profile: {} } as unknown as PreparationConfig;
const node = (nodeId: string, status: PipelineNodeView['status']): PipelineNodeView => ({
  nodeId,
  kind: 'service',
  displayName: nodeId,
  viewKey: nodeId,
  status,
  detail: '',
});

const empty: StageStatusLaunch = { results: {}, plan: null, preparation: null };
const ready: StageStatusLaunch = {
  results: { github: result },
  plan: plan(true),
  preparation: prep,
};

describe('deriveStageStatus', () => {
  it('fresh state: search current, everything else locked', () => {
    expect(deriveStageStatus(empty, [], 0)).toEqual({
      search: 'current',
      plan: 'locked',
      prepare: 'locked',
      launch: 'locked',
      brand: 'locked',
      security: 'locked',
      registry: 'locked',
    });
  });

  it('unconfirmed plan keeps prepare and register locked', () => {
    const s = deriveStageStatus(
      { ...empty, results: { github: result }, plan: plan(false) },
      [],
      1,
    );
    expect(s.search).toBe('complete');
    expect(s.plan).toBe('current');
    expect(s.prepare).toBe('locked');
    expect(s.launch).toBe('locked');
  });

  it('running pipeline unlocks brand, security, registry; all done completes register', () => {
    const running = deriveStageStatus(ready, [node('a', 'done'), node('b', 'working')], 3);
    expect(running).toMatchObject({
      search: 'complete',
      plan: 'complete',
      prepare: 'complete',
      launch: 'current',
      brand: 'available',
      security: 'available',
      registry: 'available',
    });
    const finished = deriveStageStatus(ready, [node('a', 'done')], 6);
    expect(finished.launch).toBe('complete');
    expect(finished.registry).toBe('current');
  });

  it('invalid index yields no current stage', () => {
    const s = deriveStageStatus(ready, [], -1);
    expect(Object.values(s)).not.toContain('current');
    expect(s.launch).toBe('available');
  });
});

describe('unmetPrerequisite', () => {
  it('names the missing prerequisite for locked stages', () => {
    expect(unmetPrerequisite('plan', empty, [])).toBe('Search for a handle first.');
    expect(unmetPrerequisite('prepare', empty, [])).toBe('Confirm your plan first.');
    expect(unmetPrerequisite('launch', empty, [])).toBe(
      'Confirm your plan and finish preparation first.',
    );
    expect(unmetPrerequisite('launch', { ...ready, preparation: null }, [])).toBe(
      'Finish preparation first.',
    );
    expect(unmetPrerequisite('registry', ready, [])).toBe('Start registration first.');
  });

  it('returns null when the stage is reachable', () => {
    expect(unmetPrerequisite('search', empty, [])).toBeNull();
    expect(unmetPrerequisite('launch', ready, [])).toBeNull();
    expect(unmetPrerequisite('brand', ready, [node('a', 'queued')])).toBeNull();
  });
});
