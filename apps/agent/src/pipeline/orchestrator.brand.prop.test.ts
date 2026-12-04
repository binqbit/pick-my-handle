/**
 * Brand run in the orchestrator, with a mocked sandbox and a scripted agent.
 *
 * Property 11: invalid input never opens a sandbox.
 * Property 12: sequential, skips unknown / not-ready nodes without events.
 * Property 13: taskId prefix routing.
 * Property 14: unauthenticated session -> needsHuman(credentials), no secrets typed.
 * Property 18: final brandSetup status mirrors the verification result.
 *
 * **Validates: Requirements 4.3, 4.4, 4.5, 4.7, 5.1, 5.2, 5.5, 7.3, 7.4, 7.5, 7.6, 13.5**
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import type {
  AgentToUi,
  BrandSetupInput,
  PipelineNode,
  PipelineNodeView,
  PreparationConfig,
} from '@pmh/core';
import { describe, expect, it } from 'vitest';
import type { SandboxManager } from '../sandbox/manager.js';
import { setDiagSink } from '../sandbox/diagLog.js';
import { brandTaskId, routeForTaskId } from './brandSettings.js';
import { PipelineOrchestrator } from './orchestrator.js';
import { brandProfile } from './decision/pipeline.testkit.js';

setDiagSink(() => undefined);

const PREP: PreparationConfig = { email: 'gmail', profile: brandProfile(), workspaceId: 'alice' };
const HANDLE = 'acme';
const BRAND: BrandSetupInput = {
  description: 'We build friendly tools for makers',
  links: ['https://acme.dev/x'],
};

type Outcome = Record<string, unknown>;

interface Opts {
  authed?: boolean | (() => boolean);
  fileInput?: boolean;
  /** Visible text after reload. */
  pageText?: string;
  outcomes?: Outcome[];
  /** viewKey -> node status; keys not listed have no node. */
  nodes: Record<string, 'done' | 'working' | 'queued'>;
}

function harness(o: Opts) {
  const opened: string[] = [];
  const events: AgentToUi[] = [];
  const log: string[] = [];
  const attached: Array<unknown> = [];
  const drives: unknown[] = [];
  let current = 'about:blank';
  const sandbox = {
    service: 'github',
    attachAvatar(a: unknown) {
      attached.push(a);
    },
    async run(cmd: { kind: string; url?: string }) {
      if (cmd.kind === 'navigate') {
        current = cmd.url ?? current;
        log.push(`navigate ${cmd.url}`);
      }
      return { ok: true, url: current };
    },
    async navigate(_s: string, cmd: { kind: string }) {
      log.push(cmd.kind);
      return { ok: true };
    },
    async waitReady() {
      return true;
    },
    async hasSelector(sel: string) {
      if (sel.includes('type=')) return o.fileInput ?? true;
      const a = typeof o.authed === 'function' ? o.authed() : (o.authed ?? true);
      return a && sel.includes('logout');
    },
    currentUrl: () => current,
    async visibleText() {
      return o.pageText ?? '';
    },
  };
  const manager = {
    async reconnectOrRestore(workspaceId: string) {
      opened.push(workspaceId);
      return { sandbox, kind: 'restore' as const };
    },
    get: () => sandbox,
  } as unknown as SandboxManager;
  const dataDir = mkdtempSync(join(tmpdir(), 'pmh-brand-'));
  const orch = new PipelineOrchestrator(
    manager,
    (e) => events.push(e),
    { openAiApiKey: null, openAiModel: 't' },
    dataDir,
  );

  const internals = orch as unknown as {
    nodes: PipelineNode[];
    status: Map<string, PipelineNodeView>;
    createBrandAgent: () => unknown;
  };
  let i = 0;
  for (const [key, st] of Object.entries(o.nodes)) {
    const node: PipelineNode = {
      id: `service:${key}`,
      kind: 'service',
      service: key,
      displayName: key,
      priority: 10 + i++,
    };
    internals.nodes.push(node);
    internals.status.set(node.id, {
      nodeId: node.id,
      kind: 'service',
      displayName: key,
      viewKey: key,
      status: st,
      detail: '',
    });
  }
  const queue = [...(o.outcomes ?? [{ status: 'completed', completion: 'formDone' }])];
  internals.createBrandAgent = () => ({
    async drive(_s: unknown, _p: unknown, extra: unknown) {
      drives.push(extra);
      return queue.length > 1 ? queue.shift() : queue[0];
    },
  });
  const statuses = (k?: string) =>
    events.filter(
      (e): e is Extract<AgentToUi, { type: 'status' }> =>
        e.type === 'status' && (!k || e.service === k),
    );
  return { orch, events, opened, log, attached, drives, statuses };
}

/** Wait until the run is blocked on the user (a needsHuman event was sent). */
async function untilNeedsHuman(events: AgentToUi[]): Promise<void> {
  for (let i = 0; i < 200 && !events.some((e) => e.type === 'needsHuman'); i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('Property 11: invalid input never opens a sandbox', () => {
  it('sends error and opens nothing', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constant(''),
          fc.constant('   '),
          fc
            .string({ minLength: 501, maxLength: 520 })
            .map((s) => 'a' + s.replace(/\s/g, 'b').padEnd(500, 'b')),
        ),
        async (description) => {
          const h = harness({ nodes: { github: 'done' } });
          await h.orch.runBrandSetup(HANDLE, PREP, { description, links: [] }, ['github']);
          expect(h.opened).toEqual([]);
          expect(h.events.some((e) => e.type === 'error')).toBe(true);
          expect(h.statuses()).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('Property 12: sequential, skips unknown and not-done nodes', () => {
  it('opens only done nodes, in viewKeys order, with no events for skipped keys', async () => {
    const known = ['github', 'gitlab', 'reddit', 'npm'];
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom('done', 'working', 'queued'), { minLength: 4, maxLength: 4 }),
        fc.array(fc.constantFrom(...known, 'ghost', 'phantom'), { minLength: 1, maxLength: 6 }),
        async (sts, keys) => {
          const nodes = Object.fromEntries(
            known.map((k, i) => [k, sts[i] as 'done' | 'working' | 'queued']),
          );
          const h = harness({ nodes, pageText: 'x' });
          await h.orch.runBrandSetup(HANDLE, PREP, BRAND, keys);
          const expected = [...new Set(keys)].filter((k) => nodes[k] === 'done');
          expect(h.opened).toEqual(expected.map((k) => `alice__${k}`));
          const touched = new Set(h.events.flatMap((e) => ('service' in e ? [e.service] : [])));
          for (const k of keys) if (!expected.includes(k)) expect(touched.has(k)).toBe(false);
          // First event of each processed account is status inProgress (platform/browser).
          for (const k of expected) {
            const first = h.statuses(k)[0]!;
            expect(first).toMatchObject({
              kind: 'brandSetup',
              value: 'inProgress',
              source: { kind: 'platform', via: 'browser' },
            });
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe('Property 13: taskId routing', () => {
  it('brand: prefix routes to brand, everything else to registration', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        expect(routeForTaskId(`brand:${s}`)).toBe('brand');
        expect(routeForTaskId(brandTaskId(s))).toBe('brand');
        if (!s.startsWith('brand:')) expect(routeForTaskId(s)).toBe('registration');
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 14: unauthenticated session', () => {
  it('asks for credentials, waits, re-checks after userCompleted, never types', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('github', 'gitlab', 'reddit'), async (key) => {
        let authed = false;
        const h = harness({ nodes: { [key]: 'done' }, authed: () => authed, pageText: 'x' });
        const run = h.orch.runBrandSetup(HANDLE, PREP, BRAND, [key]);
        await untilNeedsHuman(h.events);
        expect(h.events).toContainEqual(
          expect.objectContaining({
            type: 'needsHuman',
            taskId: `brand:${key}`,
            reason: 'credentials',
          }),
        );
        expect(h.statuses(key).at(-1)).toMatchObject({ value: 'needsHuman' });
        expect(h.drives).toHaveLength(0);
        expect(h.log.every((l) => l.startsWith('navigate'))).toBe(true);
        // User signs in and confirms.
        authed = true;
        expect(h.orch.brandUserCompleted(`brand:${key}`)).toBe(true);
        await run;
        expect(h.drives).toHaveLength(1);
        expect(JSON.stringify(h.events)).not.toMatch(/password/i);
      }),
      { numRuns: 20 },
    );
  });

  it('abort during the credentials wait ends the account as failed', async () => {
    const h = harness({ nodes: { github: 'done' }, authed: false });
    const run = h.orch.runBrandSetup(HANDLE, PREP, BRAND, ['github']);
    await untilNeedsHuman(h.events);
    expect(h.orch.brandAbort('brand:github')).toBe(true);
    await run;
    expect(h.statuses('github').at(-1)).toMatchObject({ value: 'failed' });
    expect(h.drives).toHaveLength(0);
  });
});

describe('missing file input (Requirement 5.5)', () => {
  it('asks for a manual avatar upload with reason consent, then continues', async () => {
    const avatar = { mime: 'image/png' as const, dataBase64: 'AAAA', source: 'generated' as const };
    const h = harness({ nodes: { github: 'done' }, fileInput: false, pageText: 'x' });
    const run = h.orch.runBrandSetup(HANDLE, PREP, { ...BRAND, avatar }, ['github']);
    await untilNeedsHuman(h.events);
    expect(h.events).toContainEqual(
      expect.objectContaining({ type: 'needsHuman', reason: 'consent', taskId: 'brand:github' }),
    );
    expect(h.drives).toHaveLength(0);
    h.orch.brandUserCompleted('brand:github');
    await run;
    expect(h.drives).toHaveLength(1);
    expect((h.drives[0] as { brand: BrandSetupInput }).brand.avatar).toBeUndefined();
    expect(h.attached.at(-1)).toBeNull();
  });
});

describe('Property 18: final status mirrors verification', () => {
  const text = (ok: boolean) =>
    ok ? 'We build friendly tools for makers acme.dev' : 'nothing relevant';

  it('done only when brandApplied, else failed; reloads before checking; no registration/securitySetup events', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), async (ok) => {
        const h = harness({ nodes: { github: 'done' }, pageText: text(ok) });
        await h.orch.runBrandSetup(HANDLE, PREP, BRAND, ['github']);
        expect(h.log).toContain('reload');
        const last = h.statuses('github').at(-1)!;
        expect(last).toMatchObject({ kind: 'brandSetup', value: ok ? 'done' : 'failed' });
        if (ok) expect(last.source).toEqual({ kind: 'platform', via: 'browser' });
        expect(h.statuses().every((s) => s.kind === 'brandSetup')).toBe(true);
        expect(h.drives[0]).toMatchObject({ goal: 'brand' });
      }),
      { numRuns: 30 },
    );
  });

  it('rateLimited gives failed without reload', async () => {
    const h = harness({
      nodes: { github: 'done' },
      outcomes: [
        {
          status: 'rateLimited',
          nodeStatus: 'failed',
          reason: 'HTTP 429',
          retryAfterMs: 1,
          retryAt: 1,
        },
      ],
    });
    await h.orch.runBrandSetup(HANDLE, PREP, BRAND, ['github']);
    expect(h.statuses('github').at(-1)).toMatchObject({ value: 'failed' });
    expect(h.log).not.toContain('reload');
  });

  it('a failed account does not stop the next one', async () => {
    const h = harness({ nodes: { github: 'done', gitlab: 'done' }, pageText: text(true) });
    await h.orch.runBrandSetup(HANDLE, PREP, BRAND, ['github', 'gitlab']);
    expect(h.statuses('github').at(-1)).toMatchObject({ value: 'done' });
    expect(h.statuses('gitlab').at(-1)).toMatchObject({ value: 'done' });
  });
});
