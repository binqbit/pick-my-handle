/**
 * Bug condition exploration (agent-compliance-alignment, Property 1): Resume.
 *
 * Encodes the EXPECTED orchestrator behavior on resume. EXPECTED TO FAIL on the
 * unfixed code: there is no consent pause (and "You decide" re-drives the
 * node), and there is no backoff state, so a rate-limited node is re-opened,
 * re-navigated and re-driven.
 *
 * The pipeline is email-only (no public HTTP reconcile), the SandboxManager and
 * the per-node agent are fakes, and the Session_Registry writes to a temp dir.
 *
 * **Validates: Requirements 2.7, 2.8, 2.9**
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import type { AgentToUi, PipelineNodeView, PreparationConfig } from '@pmh/core';
import { describe, expect, it } from 'vitest';
import type { SandboxManager } from '../sandbox/manager.js';
import { PipelineOrchestrator } from './orchestrator.js';
import { brandProfile } from './decision/pipeline.testkit.js';

const NODE = 'foundation:email';
const HANDLE = 'acme';
const PREP: PreparationConfig = { email: 'gmail', profile: brandProfile() };

interface Harness {
  orch: PipelineOrchestrator;
  navigations: string[];
  driveCalls: () => number;
  view: () => PipelineNodeView | undefined;
  registry: { upsert: (h: string, id: string, patch: Record<string, unknown>) => Promise<unknown> };
}

function harness(outcomes: unknown[]): Harness {
  const navigations: string[] = [];
  let url = 'about:blank';
  const sandbox = {
    async run(cmd: { kind: string; url?: string }) {
      if (cmd.kind === 'navigate') {
        navigations.push(cmd.url ?? '');
        url = cmd.url ?? url;
      }
      return { ok: true };
    },
    async waitReady() {
      return true;
    },
    async hasSelector() {
      return false;
    },
    currentUrl: () => url,
    async snapshot() {
      return {
        sessionId: 's',
        service: 'email',
        storageState: { cookies: [], origins: [] },
        lastUrl: url,
      };
    },
    async describeInteractables() {
      return { url, title: 'Sign up', items: [] };
    },
    getPage: () => ({ evaluate: async () => [] }),
    async hasErrorState() {
      return { error: false };
    },
    async screenshotBase64() {
      return 'X';
    },
    async applyFormAction() {
      return { ok: true };
    },
  };
  const manager = {
    async getOrCreate() {
      return sandbox;
    },
    async reconnectOrRestore() {
      return { sandbox, kind: 'reconnect' as const };
    },
    get: () => sandbox,
  } as unknown as SandboxManager;

  const views = new Map<string, PipelineNodeView>();
  const send = (e: AgentToUi) => {
    if (e.type === 'pipelineNode') views.set(e.node.nodeId, e.node);
  };
  const dataDir = mkdtempSync(join(tmpdir(), 'pmh-orch-compliance-'));
  const orch = new PipelineOrchestrator(
    manager,
    send,
    { openAiApiKey: 'test-key', openAiModel: 'test' },
    dataDir,
  );

  let calls = 0;
  const agent = {
    async drive() {
      const o = outcomes[Math.min(calls, outcomes.length - 1)];
      calls++;
      return o;
    },
    getLastHandoff: () => undefined,
  };
  const internals = orch as unknown as {
    agents: Map<string, unknown>;
    registry: Harness['registry'];
  };
  internals.agents.set(NODE, agent);

  return {
    orch,
    navigations,
    driveCalls: () => calls,
    view: () => views.get(NODE),
    registry: internals.registry,
  };
}

const CONSENT_OUTCOME = {
  status: 'consentRequired',
  consent: {
    pageKey: 'https://accounts.google.com/signup',
    items: [
      { ref: 'pmh3', label: 'I agree to the Terms of Service', kind: 'checkbox' },
      { ref: 'pmh2', label: 'Create account', kind: 'button' },
    ],
  },
  message: {
    kind: 'consentRequest',
    chatText: 'Confirm: I agree to the Terms of Service, Create account',
  },
};

describe('Property 1 (Resume): "You decide" is not consent', () => {
  it('consent pause + letAgentDecide -> 0 drive calls, node stays needsHuman(consent)', async () => {
    const h = harness([CONSENT_OUTCOME, { status: 'completed', completion: 'formDone' }]);
    // The unfixed orchestrator cannot map the outcome; capture that instead of crashing the test.
    await h.orch.launch(HANDLE, PREP, [], []).catch(() => undefined);

    expect(h.view()?.status).toBe('needsHuman');
    expect(h.view()?.humanReason).toBe('consent');

    const before = h.driveCalls();
    await h.orch.userCompleted(NODE, HANDLE, PREP, 'letAgentDecide').catch(() => undefined);

    expect(h.driveCalls() - before).toBe(0);
    expect(h.view()?.status).toBe('needsHuman');
    expect(h.view()?.humanReason).toBe('consent');
  });
});

describe('Property 1 (Resume): no attempt inside the Backoff_Window', () => {
  it('new runFrom while rateLimitedUntil > now -> 0 navigate, 0 drive, status unverified|failed', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 600 }), async (minutesLeft) => {
        const h = harness([{ status: 'completed', completion: 'formDone' }]);
        await h.registry.upsert(HANDLE, NODE, {
          viewKey: NODE,
          kind: 'email',
          displayName: 'Gmail',
          rateLimitedUntil: Date.now() + minutesLeft * 60_000,
          rateLimitReason: 'Too many attempts. Try again in 10 minutes',
        });

        await h.orch.launch(HANDLE, PREP, [], []).catch(() => undefined);

        expect(h.navigations).toEqual([]);
        expect(h.driveCalls()).toBe(0);
        expect(['unverified', 'failed']).toContain(h.view()?.status);
      }),
      { numRuns: 10 },
    );
  });

  it('userCompleted (both modes) while rateLimitedUntil > now -> 0 navigate, 0 drive, status kept', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<'didItMyself' | 'letAgentDecide'>('didItMyself', 'letAgentDecide'),
        fc.integer({ min: 1, max: 600 }),
        async (mode, minutesLeft) => {
          // The foundation node is stopped by a rate limit (run waits on it).
          const retryAfterMs = minutesLeft * 60_000;
          const h = harness([
            {
              status: 'rateLimited',
              nodeStatus: 'unverified',
              reason: 'Too many attempts. Try again in 10 minutes',
              retryAfterMs,
              retryAt: Date.now() + retryAfterMs,
            },
            { status: 'completed', completion: 'formDone' },
          ]);
          await h.orch.launch(HANDLE, PREP, [], []).catch(() => undefined);
          const navBefore = h.navigations.length;
          const driveBefore = h.driveCalls();

          await h.orch.userCompleted(NODE, HANDLE, PREP, mode).catch(() => undefined);

          expect(h.navigations.length - navBefore).toBe(0);
          expect(h.driveCalls() - driveBefore).toBe(0);
          expect(['unverified', 'failed']).toContain(h.view()?.status);
          expect(h.view()?.detail ?? '').not.toBe('');
        },
      ),
      { numRuns: 10 },
    );
  });
});
