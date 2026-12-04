/**
 * Orchestrator: the autoConsent switch from chat. Turning it on persists it in
 * `_run.json`, passes it to the next drive, and resumes a node paused on a
 * consent step. Turning it off persists `false`; the default keeps the pause.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentToUi, PipelineNodeView, PreparationConfig } from '@pmh/core';
import { describe, expect, it } from 'vitest';
import type { SandboxManager } from '../sandbox/manager.js';
import { PipelineOrchestrator } from './orchestrator.js';
import { brandProfile } from './decision/pipeline.testkit.js';

const NODE = 'foundation:email';
const HANDLE = 'acme';

const CONSENT_OUTCOME = {
  status: 'consentRequired',
  consent: {
    pageKey: 'https://accounts.google.com/signup',
    items: [{ ref: 'pmh2', label: 'Next', kind: 'button' }],
    notice: 'By signing up, you agree to the Terms',
  },
  message: { kind: 'consentRequest', chatText: 'Confirm: Next' },
};
const STOPPED = { status: 'stopped', note: 'stopped by user' };

function harness(outcomes: unknown[]) {
  const url = 'https://accounts.google.com/signup';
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
    async visibleText() {
      return '';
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
  const chat: string[] = [];
  const send = (e: AgentToUi) => {
    if (e.type === 'pipelineNode') views.set(e.node.nodeId, e.node);
    if (e.type === 'agentMessage') chat.push(e.text);
  };
  const dataDir = mkdtempSync(join(tmpdir(), 'pmh-orch-autoconsent-'));
  const orch = new PipelineOrchestrator(
    manager,
    send,
    { openAiApiKey: 'test-key', openAiModel: 'test' },
    dataDir,
  );

  const extras: Record<string, unknown>[] = [];
  const agent = {
    async drive(_s: unknown, _p: unknown, extra: Record<string, unknown>) {
      extras.push(extra);
      return outcomes[Math.min(extras.length - 1, outcomes.length - 1)];
    },
    getLastHandoff: () => undefined,
  };
  (orch as unknown as { agents: Map<string, unknown> }).agents.set(NODE, agent);
  const runFile = () =>
    JSON.parse(readFileSync(join(dataDir, 'pipeline', '_run.json'), 'utf8')) as {
      preparation: PreparationConfig;
    };
  return { orch, extras, view: () => views.get(NODE), chat, runFile };
}

const flush = () => new Promise((r) => setTimeout(r, 20));

describe('autoConsent chat switch', () => {
  it('"accept terms for me" while paused on consent: persisted, resumes the node with autoConsent', async () => {
    const h = harness([CONSENT_OUTCOME, STOPPED]);
    const prep: PreparationConfig = { email: 'gmail', profile: brandProfile() };
    await h.orch.launch(HANDLE, prep, [], []);
    expect(h.view()?.humanReason).toBe('consent');
    expect(h.extras).toHaveLength(1);
    expect(h.extras[0]!.autoConsent).toBeUndefined();

    const res = await h.orch.applyChatCommand('accept terms for me', HANDLE, prep);
    await flush();

    expect(res.handled).toBe(true);
    expect(prep.autoConsent).toBe(true);
    expect(h.runFile().preparation.autoConsent).toBe(true);
    expect(h.runFile().preparation.email).toBe('gmail');
    expect(h.extras).toHaveLength(2);
    expect(h.extras[1]!.autoConsent).toBe(true);
  });

  it('"ask me before accepting terms": off, persisted, no drive', async () => {
    const h = harness([CONSENT_OUTCOME]);
    const prep: PreparationConfig = { email: 'gmail', profile: brandProfile(), autoConsent: true };
    await h.orch.launch(HANDLE, prep, [], []);
    const before = h.extras.length;

    const res = await h.orch.applyChatCommand('ask me before accepting terms', HANDLE, prep);
    await flush();

    expect(res.handled).toBe(true);
    expect(prep.autoConsent).toBe(false);
    expect(h.runFile().preparation.autoConsent).toBe(false);
    expect(h.extras.length).toBe(before);
  });

  it('autoConsent set in _run.json is picked up on "You decide" and drives on', async () => {
    const h = harness([CONSENT_OUTCOME, STOPPED]);
    const prep: PreparationConfig = { email: 'gmail', profile: brandProfile() };
    await h.orch.launch(HANDLE, prep, [], []);
    // Simulate an edit of _run.json made outside the running agent.
    const reg = (
      h.orch as unknown as { registry: { updateRunPreparation: (p: object) => Promise<boolean> } }
    ).registry;
    await reg.updateRunPreparation({ autoConsent: true });

    await h.orch.userCompleted(NODE, HANDLE, prep, 'letAgentDecide');

    expect(h.extras).toHaveLength(2);
    expect(h.extras[1]!.autoConsent).toBe(true);
  });

  it('default (off): "You decide" on a consent pause still starts no drive', async () => {
    const h = harness([CONSENT_OUTCOME, STOPPED]);
    const prep: PreparationConfig = { email: 'gmail', profile: brandProfile() };
    await h.orch.launch(HANDLE, prep, [], []);
    await h.orch.userCompleted(NODE, HANDLE, prep, 'letAgentDecide');
    expect(h.extras).toHaveLength(1);
    expect(h.view()?.humanReason).toBe('consent');
  });
});
