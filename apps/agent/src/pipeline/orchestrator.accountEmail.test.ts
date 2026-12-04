/**
 * The run's mailbox address reaches service nodes: `resolveAccountEmail` and the
 * `email` field of a service node's drive context.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PipelineNode, PreparationConfig } from '@pmh/core';
import { describe, expect, it } from 'vitest';
import type { SandboxManager } from '../sandbox/manager.js';
import { PipelineOrchestrator, resolveAccountEmail } from './orchestrator.js';
import { brandProfile } from './decision/pipeline.testkit.js';

const base = (p: Partial<PreparationConfig>): PreparationConfig => ({
  email: 'gmail',
  profile: brandProfile(),
  ...p,
});

describe('resolveAccountEmail', () => {
  it('prefers existingEmail (custom)', () => {
    expect(
      resolveAccountEmail(
        base({ email: 'custom', existingEmail: 'me@corp.io', emailLogin: 'other' }),
        { login: 'x@y.z' },
      ),
    ).toBe('me@corp.io');
  });

  it('appends the provider domain to a gmail login without @', () => {
    expect(resolveAccountEmail(base({ emailLogin: 'kiroweentest' }))).toBe(
      'kiroweentest@gmail.com',
    );
  });

  it('appends the matching domain for the other providers', () => {
    expect(resolveAccountEmail(base({ email: 'microsoft', emailLogin: 'bob' }))).toBe(
      'bob@outlook.com',
    );
    expect(resolveAccountEmail(base({ email: 'proton', emailLogin: 'bob' }))).toBe('bob@proton.me');
  });

  it('keeps a login that already is an address', () => {
    expect(resolveAccountEmail(base({ emailLogin: 'Alice@googlemail.com' }))).toBe(
      'Alice@googlemail.com',
    );
  });

  it('falls back to the email node credential', () => {
    expect(resolveAccountEmail(base({}), { login: 'newbox' })).toBe('newbox@gmail.com');
    expect(resolveAccountEmail(base({}), { login: 'new@gmail.com' })).toBe('new@gmail.com');
  });

  it('emailLogin beats the email node credential', () => {
    expect(resolveAccountEmail(base({ emailLogin: 'a' }), { login: 'b' })).toBe('a@gmail.com');
  });

  it('returns undefined when unknown or invalid; never invents one', () => {
    expect(resolveAccountEmail(base({}))).toBeUndefined();
    expect(resolveAccountEmail(base({}), {})).toBeUndefined();
    expect(resolveAccountEmail(base({ email: 'custom' }))).toBeUndefined();
    expect(resolveAccountEmail(base({ email: 'custom', emailLogin: 'bare' }))).toBeUndefined();
    expect(resolveAccountEmail(base({ emailLogin: 'not an@email' }))).toBeUndefined();
    expect(resolveAccountEmail(base({ email: 'custom', existingEmail: 'broken' }))).toBeUndefined();
  });
});

describe('service node drive context', () => {
  it('contains the mailbox email when only emailLogin is set', async () => {
    const sandbox = {
      async run() {
        return { ok: true };
      },
      async waitReady() {
        return true;
      },
      async hasSelector() {
        return false;
      },
      currentUrl: () => 'about:blank',
      async visibleText() {
        return '';
      },
      async snapshot() {
        return {
          sessionId: 's',
          service: 'x',
          storageState: { cookies: [], origins: [] },
          lastUrl: 'about:blank',
        };
      },
    };
    const manager = {
      async reconnectOrRestore() {
        return { sandbox, kind: 'restore' as const };
      },
      get: () => sandbox,
    } as unknown as SandboxManager;
    const dataDir = mkdtempSync(join(tmpdir(), 'pmh-orch-email-'));
    const orch = new PipelineOrchestrator(
      manager,
      () => undefined,
      { openAiApiKey: null, openAiModel: 'test' },
      dataDir,
    );

    const extras = new Map<string, Record<string, unknown>>();
    const stub = (id: string) => ({
      async drive(_sb: unknown, _profile: unknown, extra: Record<string, unknown>) {
        extras.set(id, extra);
        return { status: 'stopped' };
      },
      getLastHandoff: () => undefined,
    });
    const internals = orch as unknown as {
      agents: Map<string, unknown>;
      nodes: PipelineNode[];
      advanceNode: (
        n: PipelineNode,
        viewKey: string,
        handle: string,
        prep: PreparationConfig,
        sb: unknown,
      ) => Promise<boolean>;
    };
    internals.agents.set('foundation:email', stub('foundation:email'));
    internals.agents.set('service:instagram', stub('service:instagram'));

    const prep = base({ emailLogin: 'kiroweentest', emailPassword: 'pw' });
    // The email node pauses ("stopped"), so the run stops before Instagram.
    await orch.launch('kiroween_test', prep, ['instagram'], []).catch(() => undefined);

    const ig = internals.nodes.find((n) => n.kind === 'service')!;
    await internals.advanceNode
      .call(orch, ig, 'instagram', 'kiroween_test', prep, sandbox)
      .catch(() => undefined);

    expect(extras.get(ig.id)?.email).toBe('kiroweentest@gmail.com');
    // The email node signs in with its own identifier, not a derived address.
    expect(extras.get('foundation:email')?.email).toBeUndefined();
    expect(extras.get('foundation:email')?.username).toBe('kiroweentest');
  });
});

describe('planner prompt', () => {
  it('offers facts.email for combined contact fields', async () => {
    const { PLANNER_SYSTEM_PROMPT } = await import('./decision/planner.js');
    expect(PLANNER_SYSTEM_PROMPT).toContain('"Mobile number or email"');
    expect(PLANNER_SYSTEM_PROMPT).toContain(
      'Never say no email was provided when facts.email exists',
    );
  });
});
