import { describe, it, expect } from 'vitest';
import { resolveServices, buildPlan } from './planner.js';
import { SERVICE_CATALOG } from './catalog/services.js';
import type { AvailabilityResult, ResultSource } from './types.js';

const selection = {
  mandatory: ['github', 'x'],
  future: ['reddit', 'github'], // github duplicated on purpose
};

const src: ResultSource = { kind: 'platform', via: 'api' };
const result = (service: string, state: AvailabilityResult['state']): AvailabilityResult => ({
  service,
  name: 'kiroween',
  state,
  source: src,
  checkedAt: 0,
});

describe('resolveServices', () => {
  it('mandatoryOnly => just mandatory, de-duplicated', () => {
    expect(resolveServices('mandatoryOnly', selection)).toEqual(['github', 'x']);
  });

  it('mandatoryPlusFuture => union, de-duplicated, order preserved', () => {
    expect(resolveServices('mandatoryPlusFuture', selection)).toEqual(['github', 'x', 'reddit']);
  });

  it('all => every supported service (mandatory/future first)', () => {
    const all = resolveServices('all', selection);
    expect(all.length).toBe(SERVICE_CATALOG.length);
    expect(all.slice(0, 3)).toEqual(['github', 'x', 'reddit']);
    // contains everything in the catalog
    for (const s of SERVICE_CATALOG) expect(all).toContain(s.id);
  });
});

describe('buildPlan', () => {
  it('starts unconfirmed and skips taken/invalid by default', () => {
    const services = ['github', 'x', 'reddit'];
    const results = [
      result('github', 'available'),
      result('x', 'taken'),
      result('reddit', 'invalid'),
    ];
    const plan = buildPlan('kiroween', services, results);
    expect(plan.confirmed).toBe(false);
    const byId = new Map(plan.services.map((p) => [p.service, p]));
    expect(byId.get('github')!.willAttempt).toBe(true);
    expect(byId.get('x')!.willAttempt).toBe(false);
    expect(byId.get('reddit')!.willAttempt).toBe(false);
  });

  it('treats a missing result as unverified (still attempted)', () => {
    const plan = buildPlan('kiroween', ['github'], []);
    expect(plan.services[0]!.availability).toBe('unverified');
    expect(plan.services[0]!.willAttempt).toBe(true);
  });
});
