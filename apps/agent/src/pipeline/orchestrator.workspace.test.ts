/**
 * The orchestrator opens node sandboxes by a stable Workspace id built from the
 * run's `workspaceId` and the pipeline slot, via `reconnectOrRestore`.
 *
 * **Validates: Requirements 1.1, 1.10, 2.2**
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PreparationConfig } from '@pmh/core';
import { describe, expect, it } from 'vitest';
import type { SandboxManager } from '../sandbox/manager.js';
import { PipelineOrchestrator } from './orchestrator.js';
import { brandProfile } from './decision/pipeline.testkit.js';

function harness() {
  const opened: string[] = [];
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
        service: 'email',
        storageState: { cookies: [], origins: [] },
        lastUrl: 'about:blank',
      };
    },
  };
  const manager = {
    async reconnectOrRestore(workspaceId: string) {
      opened.push(workspaceId);
      return { sandbox, kind: 'restore' as const };
    },
    get: () => sandbox,
  } as unknown as SandboxManager;
  const dataDir = mkdtempSync(join(tmpdir(), 'pmh-orch-ws-'));
  const orch = new PipelineOrchestrator(
    manager,
    () => undefined,
    { openAiApiKey: null, openAiModel: 'test' },
    dataDir,
  );
  // Stop each node right after its sandbox is opened.
  const internals = orch as unknown as { agents: Map<string, unknown> };
  internals.agents.set('foundation:email', {
    async drive() {
      return {
        status: 'needsHuman',
        reason: 'credentials',
        message: { kind: 'handoff', chatText: 'x' },
      };
    },
    getLastHandoff: () => undefined,
  });
  return { orch, opened };
}

describe('PipelineOrchestrator Workspace ids', () => {
  it('uses the bare slot when no workspaceId is configured (existing profiles stay in use)', async () => {
    const h = harness();
    const prep: PreparationConfig = { email: 'gmail', profile: brandProfile() };
    await h.orch.launch('acme', prep, [], []).catch(() => undefined);
    expect(h.opened[0]).toBe('foundation:email');
    expect(h.orch.workspaceForView('foundation:email')).toEqual({
      workspaceId: 'foundation:email',
      opened: true,
    });
  });

  it('prefixes the slot with the configured workspaceId, stable across runs', async () => {
    const prep: PreparationConfig = {
      email: 'gmail',
      profile: brandProfile(),
      workspaceId: 'alice',
    };
    const a = harness();
    await a.orch.launch('acme', prep, [], []).catch(() => undefined);
    const b = harness();
    await b.orch.launch('other-handle', prep, [], []).catch(() => undefined);
    expect(a.opened[0]).toBe('alice__foundation:email');
    expect(b.opened[0]).toBe(a.opened[0]);
  });

  it('keeps one Workspace per service and reports queued nodes as not opened', async () => {
    const h = harness();
    const prep: PreparationConfig = {
      email: 'gmail',
      profile: brandProfile(),
      workspaceId: 'alice',
    };
    await h.orch.launch('acme', prep, ['github', 'instagram'], []).catch(() => undefined);
    expect(h.orch.workspaceForView('github')).toEqual({
      workspaceId: 'alice__github',
      opened: false,
    });
    expect(h.orch.workspaceForView('instagram')?.workspaceId).toBe('alice__instagram');
    expect(h.orch.workspaceForView('nope')).toBeNull();
  });
});
