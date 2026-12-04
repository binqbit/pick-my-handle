import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { StatusValue } from '@pmh/core';
import { buildSafeRegistry } from './safeRegistry.js';
import type { SafeRegistryRow } from './safeRegistry.js';

const statusArb = fc.constantFrom<StatusValue>(
  'notStarted',
  'inProgress',
  'needsHuman',
  'done',
  'failed',
);
const rowArb = fc.record({
  service: fc.stringMatching(/^[a-z][a-z0-9:.]{0,12}$/),
  label: fc.string({ maxLength: 20 }),
  login: fc.string({ maxLength: 20 }),
  hasPassword: fc.boolean(),
  statuses: fc.record({ registration: statusArb, brandSetup: statusArb, securitySetup: statusArb }),
});

describe('buildSafeRegistry', () => {
  /**
   * Property 27: passwordRef is a pm:// reference iff a password exists, never a password.
   * **Validates: Requirements 12.2, 12.3, 12.4**
   */
  it('builds passwordRef correctly and never exposes a password', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 20 }),
        fc.array(rowArb, { maxLength: 8 }),
        (handle, rows: SafeRegistryRow[]) => {
          const out = buildSafeRegistry(handle, rows, new Date(0));
          expect(out.brand).toBe(handle);
          expect(out.exportedAt).toBe(new Date(0).toISOString());
          expect(out.accounts).toHaveLength(rows.length);
          out.accounts.forEach((a, i) => {
            const r = rows[i]!;
            expect(a.passwordRef).toBe(r.hasPassword ? `pm://pick-my-handle/${r.service}` : null);
            expect(a.statuses).toEqual(r.statuses);
            expect(Object.keys(a).sort()).toEqual([
              'login',
              'name',
              'passwordRef',
              'service',
              'statuses',
            ]);
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});
