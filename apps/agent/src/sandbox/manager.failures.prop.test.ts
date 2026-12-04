/**
 * Property test (task 5.6): every launch failure point leaves the Profile_Lock
 * released (or the holder's lock untouched), names the workspace and the cause,
 * and leaves the Workspace_Profile contents unchanged.
 * playwright is faked; disableXvfb keeps Xvfb out of the picture.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  launches: 0,
  launchError: null as Error | null,
  newPageError: null as Error | null,
}));

vi.mock('playwright', async () => {
  const { EventEmitter } = await import('node:events');
  const chromium = {
    launchPersistentContext: vi.fn(async () => {
      state.launches++;
      if (state.launchError) throw state.launchError;
      const page = { on: () => undefined, url: () => 'about:blank', route: async () => undefined };
      const newPageError = state.newPageError;
      const ctx: any = new EventEmitter();
      Object.assign(ctx, {
        // With a failing newPage there is no initial page, so open() fails after launch.
        pages: () => (newPageError ? [] : [page]),
        newPage: async () => {
          if (newPageError) throw newPageError;
          return page;
        },
        addInitScript: async () => undefined,
        addCookies: async () => undefined,
        cookies: async () => [],
        browser: () => null,
        route: async () => undefined,
        close: async () => {
          ctx.emit('close');
        },
      });
      return ctx;
    }),
    // Spawn path: the fake Chrome's default context comes from the same factory.
    connectOverCDP: async (ws: string) =>
      (await import('./__tests__/fakeChrome.js')).connectFake(ws, (dir, view) =>
        (chromium.launchPersistentContext as (...a: unknown[]) => unknown)(dir, view),
      ),
  };
  return { chromium, default: { chromium } };
});

vi.mock('./chromeProcess.js', async (orig) =>
  (await import('./__tests__/fakeChrome.js')).fakeChromeProcessModule(
    await orig<Record<string, unknown>>(),
  ),
);

import { SandboxManager } from './manager.js';
import {
  LockHeldError,
  PROFILE_LOCK_FILE,
  ProfileLockRegistry,
  type ProfileLockHandle,
} from './profileLock.js';
import { setDiagSink } from './diagLog.js';

/** Registry whose acquire fails with a non-LockHeld error. */
class FailingLockRegistry extends ProfileLockRegistry {
  constructor(private readonly cause: Error) {
    super();
  }
  override async acquire(_ws: string, _dir: string): Promise<ProfileLockHandle> {
    throw this.cause;
  }
}

/** Recursive listing of a directory: relative path -> file content (or "<dir>"). */
function snapshotDir(dir: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const p = rel ? `${rel}/${name}` : name;
    const full = join(dir, p);
    if (statSync(full).isDirectory()) {
      out[p] = '<dir>';
      Object.assign(out, snapshotDir(dir, p));
    } else {
      out[p] = readFileSync(full, 'utf8');
    }
  }
  return out;
}

let restoreSink: () => void;

beforeEach(() => {
  state.launches = 0;
  state.launchError = null;
  state.newPageError = null;
  restoreSink = setDiagSink(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  restoreSink();
  vi.restoreAllMocks();
});

type FailurePoint = 'lock-held' | 'lock-error' | 'launch-throws' | 'open-fails' | 'process-exit';

const failureArb = fc.constantFrom<FailurePoint>(
  'lock-held',
  'lock-error',
  'launch-throws',
  'open-fails',
  'process-exit',
);
const wsArb = fc.stringMatching(/^[a-z0-9]{1,12}$/).map((s) => `ws-${s}`);
const causeArb = fc.stringMatching(/^[a-z0-9]{1,16}$/).map((s) => `cause-${s}`);
// Profile entries; names avoid the lock file and Chrome's Singleton* files.
const fileNameArb = fc
  .stringMatching(/^[a-z][a-z0-9_]{0,10}$/)
  .filter((n) => !n.startsWith('singleton'));
const profileArb = fc.dictionary(fileNameArb, fc.string({ maxLength: 40 }), {
  minKeys: 1,
  maxKeys: 6,
});
const exitArb = fc.oneof(
  fc.record({ code: fc.integer({ min: 0, max: 255 }), signal: fc.constant(null) }),
  fc.record({
    code: fc.constant(null),
    signal: fc.constantFrom('SIGKILL', 'SIGTERM', 'SIGSEGV', 'SIGABRT'),
  }),
);

describe('launch failures', () => {
  // Feature: browser-session-reliability, Property 5: Lock і профіль переживають будь-яку відмову запуску незмінними
  // **Validates: Requirements 1.8, 1.9, 2.10**
  it('Property 5: lock released (or holder untouched), error names workspace and cause, profile unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        failureArb,
        wsArb,
        causeArb,
        profileArb,
        exitArb,
        async (point, ws, cause, files, exit) => {
          state.launches = 0;
          state.launchError = null;
          state.newPageError = null;
          const dataDir = mkdtempSync(join(tmpdir(), 'pmh-failures-'));
          const locks =
            point === 'lock-error'
              ? new FailingLockRegistry(new Error(cause))
              : new ProfileLockRegistry();
          const opts = { headed: true, dataDir, disableXvfb: true, profileLocks: locks };
          const m = new SandboxManager(opts);
          const dir = m.profileDir(ws);
          mkdirSync(dir, { recursive: true });
          for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);

          let holder: SandboxManager | null = null;
          if (point === 'lock-held') {
            holder = new SandboxManager(opts);
            await holder.getOrCreate(ws as never);
          }
          const before = snapshotDir(dir);
          const launchesBefore = state.launches;

          try {
            if (point === 'launch-throws') state.launchError = new Error(cause);
            if (point === 'open-fails') state.newPageError = new Error(cause);

            if (point === 'process-exit') {
              const sb = await m.getOrCreate(ws as never);
              // Chrome exiting with any code/signal surfaces as a context 'close'.
              (sb.getContext() as unknown as { emit: (e: string, ...a: unknown[]) => void }).emit(
                'close',
                exit,
              );
              await vi.waitFor(() => expect(locks.isLocked(ws)).toBe(false));
              expect(m.has(ws as never)).toBe(false);
            } else {
              const err = await m.getOrCreate(ws as never).then(
                () => null,
                (e: unknown) => e as Error,
              );
              expect(err).toBeInstanceOf(Error);
              expect(err!.message).toContain(ws);
              if (point === 'lock-held') {
                expect(err).toBeInstanceOf(LockHeldError);
                expect(err!.message).toMatch(/in use/);
                expect(state.launches).toBe(launchesBefore);
                // The holder's lock is unchanged.
                expect(locks.isLocked(ws)).toBe(true);
                expect(holder!.has(ws as never)).toBe(true);
              } else {
                expect(err!.message).toContain(cause);
                await vi.waitFor(() => expect(locks.isLocked(ws)).toBe(false));
              }
              expect(m.has(ws as never)).toBe(false);
            }
            await vi.waitFor(() => expect(snapshotDir(dir)).toEqual(before));
            if (point !== 'lock-held')
              expect(Object.keys(snapshotDir(dir))).not.toContain(PROFILE_LOCK_FILE);
          } finally {
            state.launchError = null;
            state.newPageError = null;
            await m.dispose();
            await holder?.dispose();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
