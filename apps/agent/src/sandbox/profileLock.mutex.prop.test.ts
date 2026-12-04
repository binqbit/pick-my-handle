import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { hostname as osHostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  LockHeldError,
  PROFILE_LOCK_FILE,
  ProfileLockRegistry,
  type ProfileLockHandle,
} from './profileLock.js';

const root = mkdtempSync(join(tmpdir(), 'pmh-lock-mutex-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('ProfileLockRegistry mutual exclusion', () => {
  /**
   * **Validates: Requirements 1.5, 1.6**
   */
  it('exactly one of N concurrent acquires wins; the rest get LockHeldError naming the workspace', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    // Feature: browser-session-reliability, Property 3: Profile_Lock — взаємне виключення
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 32 }),
        fc.integer({ min: 2, max: 16 }),
        fc.boolean(),
        async (workspaceId, n, preHeld) => {
          const registry = new ProfileLockRegistry();
          const profileDir = mkdtempSync(join(root, 'ws-'));
          const lockPath = join(profileDir, PROFILE_LOCK_FILE);

          // Optionally a session already holds the lock before the burst arrives.
          const holder = preHeld ? await registry.acquire(workspaceId, profileDir) : null;

          const results = await Promise.allSettled(
            Array.from({ length: n }, () => registry.acquire(workspaceId, profileDir)),
          );
          const won = results.filter(
            (r): r is PromiseFulfilledResult<ProfileLockHandle> => r.status === 'fulfilled',
          );
          const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

          expect(won.length + (holder ? 1 : 0)).toBe(1);
          expect(lost.length).toBe(n - won.length);
          for (const r of lost) {
            expect(r.reason).toBeInstanceOf(LockHeldError);
            expect((r.reason as LockHeldError).workspaceId).toBe(workspaceId);
            expect((r.reason as Error).message).toContain(workspaceId);
          }

          // Winner's lock is intact: in-memory entry and lock file owned by us.
          const winner = holder ?? won[0]!.value;
          expect(winner.workspaceId).toBe(workspaceId);
          expect(registry.isLocked(workspaceId)).toBe(true);
          expect(JSON.parse(readFileSync(lockPath, 'utf8'))).toEqual({
            pid: process.pid,
            hostname: osHostname(),
          });

          await winner.release();
          expect(registry.isLocked(workspaceId)).toBe(false);
          expect(existsSync(lockPath)).toBe(false);
          rmSync(profileDir, { recursive: true, force: true });
        },
      ),
      { numRuns: 100 },
    );
  });
});
