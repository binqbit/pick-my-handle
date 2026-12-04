import { basename, dirname, resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SandboxManager } from './manager.js';

const DATA_DIR = '/tmp/pmh-prop-data';
const PROFILES = resolve(DATA_DIR, 'profiles');

const sanitize = (id: string) => id.replace(/[^A-Za-z0-9._-]+/g, '_');

function manager(): SandboxManager {
  return new SandboxManager({ headed: false, dataDir: DATA_DIR });
}

/** Ids mixing safe chars, unsafe chars, and path-traversal fragments. */
const workspaceIdArb = fc.oneof(
  fc.constantFrom('', '.', '..', '...', '/', '../x', '..\\..', './', '%2e%2e'),
  fc.string({ maxLength: 40 }),
  fc.stringMatching(/^[A-Za-z0-9._-]{0,20}$/),
  fc
    .array(fc.constantFrom('a', 'Z', '0', '.', '-', '_', '/', ' ', 'ї', '..', '\\', ':'), {
      maxLength: 12,
    })
    .map((parts) => parts.join('')),
);

describe('SandboxManager.profileDir', () => {
  // Feature: browser-session-reliability, Property 1: Детермінована й ін'єктивна адреса профілю
  // **Validates: Requirements 1.1, 1.10, 4.2**
  it('Property 1: deterministic, injective after sanitization, always a child of <dataDir>/profiles', () => {
    const m1 = manager();
    const m2 = manager();
    fc.assert(
      fc.property(workspaceIdArb, workspaceIdArb, (a, b) => {
        const pa = m1.profileDir(a);
        // Deterministic: same id → same path, across calls and instances.
        expect(m1.profileDir(a)).toBe(pa);
        expect(m2.profileDir(a)).toBe(pa);

        // Always exactly one directory below <dataDir>/profiles (no traversal, not the root itself).
        for (const id of [a, b]) {
          const p = m1.profileDir(id);
          expect(dirname(p)).toBe(PROFILES);
          expect(['', '.', '..']).not.toContain(basename(p));
        }

        // Injective after sanitization.
        if (sanitize(a) !== sanitize(b)) expect(m1.profileDir(b)).not.toBe(pa);
      }),
      { numRuns: 100 },
    );
  });
});
