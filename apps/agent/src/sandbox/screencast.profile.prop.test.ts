import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { NavigationState, SandboxInput, ServiceId } from '@pmh/core';
import { ScreencastManager } from './screencast.js';
import type { BrowserSandbox } from './browserSandbox.js';
import { PROFILE_META_FILE, readProfileMeta, writeProfileMeta } from './profileMeta.js';
import type { WorkspaceId } from './types.js';

type CdpMode = 'ok' | 'failInput' | 'failStop';

/** Recording fake CDP session; `mode` controls which sends reject. */
class FakeCdp {
  readonly calls: string[] = [];
  constructor(private readonly mode: CdpMode) {}
  on(): void {}
  off(): void {}
  send(method: string): Promise<unknown> {
    this.calls.push(method);
    if (this.mode === 'failInput' && method.startsWith('Input.'))
      return Promise.reject(new Error('cdp input failed'));
    if (this.mode === 'failStop' && method === 'Page.stopScreencast')
      return Promise.reject(new Error('cdp gone'));
    return Promise.resolve(undefined);
  }
  detach(): Promise<void> {
    return this.mode === 'failStop'
      ? Promise.reject(new Error('detach failed'))
      : Promise.resolve();
  }
}

/**
 * Fake open BrowserSandbox. Records any attempt to close the page/context/sandbox
 * so the test can assert the sandbox stays open. `nextSession` decides how the
 * next CDP session behaves (or whether creating it fails).
 */
function fakeOpenSandbox() {
  const closes = { page: 0, context: 0, sandbox: 0 };
  let next: CdpMode | 'failOpen' = 'ok';
  const page = {
    on: () => undefined,
    off: () => undefined,
    close: async () => {
      closes.page++;
    },
  };
  const context = {
    newCDPSession: async () => {
      if (next === 'failOpen') throw new Error('newCDPSession failed');
      return new FakeCdp(next);
    },
    close: async () => {
      closes.context++;
    },
  };
  const nav: NavigationState = {
    url: 'https://example.com/',
    canGoBack: false,
    canGoForward: false,
    loading: false,
  } as NavigationState;
  const sandbox = {
    getPage: () => page,
    getContext: () => context,
    navigationState: () => nav,
    close: async () => {
      closes.sandbox++;
    },
  } as unknown as BrowserSandbox;
  return {
    sandbox,
    closes,
    setNext: (m: CdpMode | 'failOpen') => {
      next = m;
    },
    isOpen: () =>
      sandbox.getPage() !== null &&
      sandbox.getContext() !== null &&
      closes.page + closes.context + closes.sandbox === 0,
  };
}

/** Recursive listing of the profile dir: relative path -> file contents. */
function snapshotDir(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        out[relative(root, p) + '/'] = '<dir>';
        walk(p);
      } else {
        out[relative(root, p)] = readFileSync(p, 'base64');
      }
    }
  };
  walk(root);
  return out;
}

const coord = fc.integer({ min: 0, max: 2000 });
const inputArb: fc.Arbitrary<SandboxInput> = fc.oneof(
  fc.record({ kind: fc.constant('mousemove' as const), x: coord, y: coord }),
  fc.record({ kind: fc.constant('click' as const), x: coord, y: coord }),
  fc.record({
    kind: fc.constant('scroll' as const),
    x: coord,
    y: coord,
    deltaY: fc.integer({ min: -500, max: 500 }),
  }),
  fc.record({
    kind: fc.constant('key' as const),
    key: fc.constantFrom('Enter', 'Backspace', 'a', 'F5'),
  }),
  fc.record({
    kind: fc.constant('text' as const),
    text: fc.string({ minLength: 1, maxLength: 20 }),
  }),
);
const serviceArb = fc.constantFrom('github', 'x', 'reddit') as fc.Arbitrary<string>;

type Op =
  | { op: 'open'; service: string; cdp: CdpMode | 'failOpen'; withNav: boolean }
  | { op: 'close'; service: string }
  | { op: 'input'; service: string; ev: SandboxInput }
  | { op: 'dispose' };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    op: fc.constant('open' as const),
    service: serviceArb,
    cdp: fc.constantFrom<CdpMode | 'failOpen'>('ok', 'failInput', 'failStop', 'failOpen'),
    withNav: fc.boolean(),
  }),
  fc.record({ op: fc.constant('close' as const), service: serviceArb }),
  fc.record({ op: fc.constant('input' as const), service: serviceArb, ev: inputArb }),
  fc.record({ op: fc.constant('dispose' as const) }),
);

describe('ScreencastManager — Stream_Connection operations never touch the Workspace_Profile', () => {
  let root: string;
  let profileDir: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'pmh-screencast-profile-'));
    profileDir = join(root, 'profile');
    mkdirSync(join(profileDir, 'Default', 'Local Storage'), { recursive: true });
    writeFileSync(
      join(profileDir, 'Default', 'Cookies'),
      Buffer.from([0x53, 0x51, 0x4c, 0x00, 0x01, 0xff]),
    );
    writeFileSync(
      join(profileDir, 'Default', 'Preferences'),
      JSON.stringify({ profile: { name: 'pmh' } }),
    );
    writeFileSync(
      join(profileDir, 'Default', 'Local Storage', 'leveldb.log'),
      'session-token-entry',
    );
    writeFileSync(join(profileDir, 'Local State'), '{"os_crypt":{}}');
    expect(
      writeProfileMeta(profileDir, 'ws-prop2' as WorkspaceId, new Date('2026-01-02T03:04:05.000Z')),
    ).toBe(true);
    expect(readProfileMeta(profileDir)).not.toBeNull();
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  // Feature: browser-session-reliability, Property 2: Операції зі Stream_Connection не змінюють Workspace_Profile
  // **Validates: Requirements 1.3, 2.1**
  it('any sequence of open/close/failing input/stop leaves profile dir + meta unchanged and the sandbox open', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 20 }), async (ops) => {
        const before = snapshotDir(profileDir);
        const metaBefore = readFileSync(join(profileDir, PROFILE_META_FILE), 'utf8');
        const fake = fakeOpenSandbox();
        const manager = new ScreencastManager();
        try {
          for (const o of ops) {
            switch (o.op) {
              case 'open':
                fake.setNext(o.cdp);
                await manager
                  .open(
                    o.service as ServiceId,
                    fake.sandbox,
                    () => undefined,
                    o.withNav ? () => undefined : undefined,
                  )
                  .catch(() => undefined);
                break;
              case 'close':
                await manager.close(o.service as ServiceId);
                break;
              case 'input':
                await manager.input(o.service as ServiceId, o.ev);
                break;
              case 'dispose':
                await manager.dispose();
                break;
            }
            expect(fake.isOpen()).toBe(true);
          }
        } finally {
          await manager.dispose();
        }
        expect(fake.closes).toEqual({ page: 0, context: 0, sandbox: 0 });
        expect(fake.isOpen()).toBe(true);
        expect(readFileSync(join(profileDir, PROFILE_META_FILE), 'utf8')).toBe(metaBefore);
        expect(snapshotDir(profileDir)).toEqual(before);
      }),
      { numRuns: 100 },
    );
  }, 60_000);
});
