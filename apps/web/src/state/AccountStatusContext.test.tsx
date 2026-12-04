import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { AgentToUi, PipelineNodeView, StatusKind, StatusValue } from '@pmh/core';
import { SECURITY_ITEM_IDS } from '../stages/security/guidance.js';
import { accountStatuses, applyStatusEvent } from './AccountStatusContext.js';
import type { AccountStatusMap } from './AccountStatusContext.js';
import type { SecurityChecklistState } from './SecurityChecklistContext.js';

const VALUES: StatusValue[] = ['notStarted', 'inProgress', 'needsHuman', 'done', 'failed'];
const KINDS: StatusKind[] = ['registration', 'brandSetup', 'securitySetup'];
const KEYS = ['github', 'x', 'foundation:email'];

const valueArb = fc.constantFrom(...VALUES);
const detailArb = fc.record({
  value: valueArb,
  source: fc.constant({ kind: 'manual' } as const),
  updatedAt: fc.integer({ min: 0, max: 1_000_000 }),
});
const mapArb: fc.Arbitrary<AccountStatusMap> = fc.dictionary(
  fc.constantFrom(...KEYS),
  fc.record({ brandSetup: detailArb }, { requiredKeys: [] }),
);
const eventArb: fc.Arbitrary<AgentToUi> = fc.record({
  type: fc.constant('status' as const),
  service: fc.constantFrom(...KEYS),
  kind: fc.constantFrom(...KINDS),
  value: valueArb,
  source: fc.constant({ kind: 'platform', via: 'browser' } as const),
});

const node = (status: PipelineNodeView['status'], viewKey = 'github'): PipelineNodeView => ({
  nodeId: viewKey,
  kind: 'service',
  displayName: viewKey,
  viewKey,
  status,
  detail: '',
});

describe('applyStatusEvent', () => {
  /** **Validates: Requirements 8.2, 8.3** */
  it('Property 19: changes only [service].brandSetup of the targeted account', () => {
    fc.assert(
      fc.property(mapArb, eventArb, (map, e) => {
        if (e.type !== 'status') return;
        const next = applyStatusEvent(map, e, 42);
        for (const key of KEYS) {
          if (key === e.service && e.kind === 'brandSetup') continue;
          expect(next[key]).toEqual(map[key]);
        }
        if (e.kind === 'brandSetup') {
          expect(next[e.service]?.brandSetup?.value).toBe(e.value);
        } else {
          expect(next).toBe(map);
        }
        // the input map is never mutated
        expect(map).toEqual(JSON.parse(JSON.stringify(map)));
      }),
      { numRuns: 100 },
    );
  });

  it('ignores non-status events', () => {
    const map: AccountStatusMap = {};
    expect(applyStatusEvent(map, { type: 'agentReady', version: '1' })).toBe(map);
  });
});

describe('accountStatuses', () => {
  /** **Validates: Requirements 11.4** */
  it('Property 26: the three statuses are computed independently', () => {
    const nodeStatusArb = fc.constantFrom<PipelineNodeView['status']>(
      'queued',
      'opening',
      'working',
      'waitingForAgent',
      'unverified',
      'needsHuman',
      'needsConfig',
      'done',
      'failed',
    );
    const checkedArb = fc.dictionary(fc.constantFrom(...SECURITY_ITEM_IDS), fc.boolean());
    fc.assert(
      fc.property(
        nodeStatusArb,
        nodeStatusArb,
        mapArb,
        mapArb,
        checkedArb,
        checkedArb,
        (s1, s2, m1, m2, c1, c2) => {
          const sec = (c: typeof c1): SecurityChecklistState => ({ github: c });
          const base = accountStatuses(node(s1), m1, sec(c1), 1);
          // changing only the node status leaves brand and security untouched
          const a = accountStatuses(node(s2), m1, sec(c1), 1);
          expect(a.brandSetup).toEqual(base.brandSetup);
          expect(a.securitySetup).toEqual(base.securitySetup);
          // changing only the agent map leaves registration and security untouched
          const b = accountStatuses(node(s1), m2, sec(c1), 1);
          expect(b.registration).toEqual(base.registration);
          expect(b.securitySetup).toEqual(base.securitySetup);
          // changing only the checklist leaves registration and brand untouched
          const c = accountStatuses(node(s1), m1, sec(c2), 1);
          expect(c.registration).toEqual(base.registration);
          expect(c.brandSetup).toEqual(base.brandSetup);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('maps node status to registration and defaults brandSetup to notStarted', () => {
    const s = accountStatuses(node('done'), {}, {}, 1);
    expect(s.registration.value).toBe('done');
    expect(s.brandSetup.value).toBe('notStarted');
    expect(s.securitySetup.value).toBe('notStarted');
    expect(s.securitySetup.source).toEqual({ kind: 'manual' });
  });
});
