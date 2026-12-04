import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname as osHostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LockHeldError, PROFILE_LOCK_FILE, ProfileLockRegistry } from './profileLock.js';

type PidState = 'alive' | 'eperm' | 'esrch';

const STALE_MSG = 'removed stale profile lock';

/** Make process.kill(pid, 0) report the requested state for the lock owner. */
function mockKill(ownerPid: number, state: PidState) {
  return vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
    if (signal !== 0 || pid !== ownerPid)
      throw new Error(`unexpected process.kill(${pid}, ${signal})`);
    if (state === 'alive') return true;
    const err = new Error(state) as NodeJS.ErrnoException;
    err.code = state === 'eperm' ? 'EPERM' : 'ESRCH';
    throw err;
  }) as typeof process.kill);
}

describe('ProfileLockRegistry stale lock handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Property 6: stale lock is released only when the owner is dead', async () => {
    const me = osHostname();
    const hostArb = fc.oneof(
      fc.constant(me),
      fc.string({ minLength: 0, maxLength: 20 }).filter((h) => h !== me),
    );
    const pidArb = fc.integer({ min: 1, max: 4_194_304 }).filter((p) => p !== process.pid);
    const stateArb = fc.constantFrom<PidState>('alive', 'eperm', 'esrch');

    // Feature: browser-session-reliability, Property 6: Застарілий lock звільняється лише коли власник мертвий
    await fc.assert(
      fc.asyncProperty(hostArb, pidArb, stateArb, async (host, pid, state) => {
        const dir = mkdtempSync(join(tmpdir(), 'pmh-lock-stale-'));
        const lockPath = join(dir, PROFILE_LOCK_FILE);
        const original = JSON.stringify({ pid, hostname: host });
        writeFileSync(lockPath, original);

        const kill = mockKill(pid, state);
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        const registry = new ProfileLockRegistry();
        try {
          const ownerDead = host === me && state === 'esrch';
          if (ownerDead) {
            const handle = await registry.acquire('ws', dir);
            const now = JSON.parse(readFileSync(lockPath, 'utf8'));
            expect(now).toEqual({ pid: process.pid, hostname: me });
            expect(registry.isLocked('ws')).toBe(true);
            const staleLogs = logSpy.mock.calls.filter((c) => String(c[0]).includes(STALE_MSG));
            expect(staleLogs).toHaveLength(1);
            expect(String(staleLogs[0]![0])).toContain('"ws"');
            await handle.release();
          } else {
            // Live owner (alive/EPERM) or foreign hostname: reject, lock untouched.
            await expect(registry.acquire('ws', dir)).rejects.toBeInstanceOf(LockHeldError);
            expect(readFileSync(lockPath, 'utf8')).toBe(original);
            expect(registry.isLocked('ws')).toBe(false);
            expect(logSpy.mock.calls.some((c) => String(c[0]).includes(STALE_MSG))).toBe(false);
          }
        } finally {
          kill.mockRestore();
          logSpy.mockRestore();
          rmSync(dir, { recursive: true, force: true });
        }
      }),
      { numRuns: 100 },
    );
  });
});
