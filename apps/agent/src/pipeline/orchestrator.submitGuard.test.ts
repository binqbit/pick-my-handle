/**
 * Form-submit guard wiring: the decision pipeline asks the guard before a
 * submit click, the orchestrator keeps one guard per node and asks the user
 * after an undetermined result, and the server reports page state on Reconnect.
 *
 * **Validates: Requirements 2.9, 5.11, 5.12**
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentToUi, PreparationConfig } from '@pmh/core';
import { describe, expect, it } from 'vitest';
import type { SandboxManager } from '../sandbox/manager.js';
import { sandboxPageState, type SubmitGuardTimer } from '../sandbox/submitGuard.js';
import { handleConfirmSubmit, reconnectReport } from '../server.js';
import { PipelineOrchestrator } from './orchestrator.js';
import { SUBMIT_UNKNOWN_NOTE, type SubmitGate } from './decision/pipeline.js';
import {
  DRIVE_EXTRA,
  brandProfile,
  buttonItem,
  fakeSandbox,
  inputItem,
  makeAgent,
} from './decision/pipeline.testkit.js';

/** Manual timer: `fire()` runs every pending callback. */
function manualTimer(): SubmitGuardTimer & { fire(): void } {
  const pending = new Map<number, () => void>();
  let id = 0;
  return {
    setTimeout: (fn) => {
      pending.set(++id, fn);
      return id;
    },
    clearTimeout: (h) => void pending.delete(h as number),
    fire: () => {
      const fns = [...pending.values()];
      pending.clear();
      for (const fn of fns) fn();
    },
  };
}

function recordingGate(
  verdicts: Array<'allowed' | 'wait' | 'blocked'>,
): SubmitGate & { resolved: string[]; asked: number } {
  const gate = {
    resolved: [] as string[],
    asked: 0,
    allow: () => verdicts[Math.min(gate.asked++, verdicts.length - 1)]!,
    resolve: (o: 'accepted' | 'rejected') => void gate.resolved.push(o),
  };
  return gate;
}

describe('decision pipeline: submit gate', () => {
  const page = () =>
    fakeSandbox({
      interactables: [inputItem('pmh1', 'Email'), buttonItem('pmh2', 'Next')],
      effects: { 'click:pmh2': (s) => void (s.url = 'https://example.test/step2') },
    });
  const clickNextOnce = (call: { index: number }) =>
    call.index === 0
      ? { actions: [{ kind: 'click' as const, ref: 'pmh2' }] }
      : { actions: [], done: true };

  it('asks the gate before a submit click and resolves accepted when the page moves on', async () => {
    const fake = page();
    const gate = recordingGate(['allowed']);
    const { agent } = makeAgent({ planner: clickNextOnce, options: { submitGate: gate } });
    await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 3);
    expect(gate.asked).toBe(1);
    expect(fake.actions.filter((a) => a.kind === 'click')).toHaveLength(1);
    expect(gate.resolved).toEqual(['accepted']);
  });

  it('resolves rejected when the page state does not change', async () => {
    const fake = fakeSandbox({ interactables: [buttonItem('pmh2', 'Continue')] });
    const gate = recordingGate(['allowed']);
    const { agent } = makeAgent({ planner: clickNextOnce, options: { submitGate: gate } });
    await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 3);
    expect(gate.resolved).toEqual(['rejected']);
  });

  it('skips the click while an earlier submit is pending', async () => {
    const fake = page();
    const gate = recordingGate(['wait']);
    const { agent } = makeAgent({ planner: clickNextOnce, options: { submitGate: gate } });
    await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 3);
    expect(fake.actions.some((a) => a.kind === 'click')).toBe(false);
    expect(gate.resolved).toEqual([]);
  });

  it('stops without clicking when the earlier result is undetermined', async () => {
    const fake = page();
    const gate = recordingGate(['blocked']);
    const { agent } = makeAgent({ planner: clickNextOnce, options: { submitGate: gate } });
    const outcome = await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 3);
    expect(outcome).toEqual({ status: 'stopped', note: SUBMIT_UNKNOWN_NOTE });
    expect(fake.actions).toEqual([]);
  });

  it('does not gate non-submit clicks', async () => {
    const fake = fakeSandbox({ interactables: [buttonItem('pmh2', 'Show password')] });
    const gate = recordingGate(['blocked']);
    const { agent } = makeAgent({ planner: clickNextOnce, options: { submitGate: gate } });
    await agent.drive(fake.sandbox, brandProfile(), DRIVE_EXTRA, 3);
    expect(gate.asked).toBe(0);
  });
});

describe('sandboxPageState', () => {
  it('reads the active tab URL and the main frame', () => {
    const s = (name: string) => ({
      currentUrl: () => 'https://x.test/a',
      getPage: () => ({ mainFrame: () => ({ name: () => name, url: () => 'https://x.test/a' }) }),
    });
    expect(sandboxPageState(s('checkout'))).toEqual({ url: 'https://x.test/a', frame: 'checkout' });
    expect(sandboxPageState(s(''))).toEqual({ url: 'https://x.test/a', frame: 'https://x.test/a' });
    expect(sandboxPageState({ currentUrl: () => 'about:blank', getPage: () => null })).toEqual({
      url: 'about:blank',
      frame: 'main',
    });
  });
});

function harness() {
  const events: AgentToUi[] = [];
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
    currentUrl: () => 'https://mail.test/signup/step2',
    getPage: () => ({
      mainFrame: () => ({ name: () => '', url: () => 'https://mail.test/signup/step2' }),
    }),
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
    async reconnectOrRestore() {
      return { sandbox, kind: 'reconnect' as const };
    },
    get: () => sandbox,
  } as unknown as SandboxManager;
  const dataDir = mkdtempSync(join(tmpdir(), 'pmh-orch-guard-'));
  const orch = new PipelineOrchestrator(
    manager,
    (e) => events.push(e),
    { openAiApiKey: null, openAiModel: 'test' },
    dataDir,
  );
  const timer = manualTimer();
  orch.submitGuardTimer = timer;
  const drives: unknown[] = [];
  const internals = orch as unknown as {
    agents: Map<string, unknown>;
    submitGateFor(node: unknown): SubmitGate;
    nodes: Array<{ id: string }>;
  };
  // The email node's agent pauses on an unknown submit outcome.
  internals.agents.set('foundation:email', {
    async drive() {
      drives.push(1);
      return { status: 'stopped', note: SUBMIT_UNKNOWN_NOTE };
    },
    getLastHandoff: () => undefined,
  });
  const gate = () =>
    internals.submitGateFor(internals.nodes.find((n) => n.id === 'foundation:email'));
  return { orch, events, timer, gate, drives };
}

const PREP: PreparationConfig = { email: 'gmail', profile: brandProfile() };
const VIEW = 'foundation:email';

describe('orchestrator + server: guard wiring', () => {
  it('times out to undetermined, asks the user, and reports page state on Reconnect', async () => {
    const h = harness();
    await h.orch.launch('acme', PREP, [], []).catch(() => undefined);

    // Node paused for the user's confirmation.
    expect(h.events.some((e) => e.type === 'submitOutcomeUnknown' && e.service === VIEW)).toBe(
      true,
    );

    // A submit goes through the node's guard; no result within 30 s.
    expect(h.gate().allow()).toBe('allowed');
    expect(h.gate().allow()).toBe('wait'); // repeated submit before a result
    const before = h.events.length;
    h.timer.fire();
    const asked = h.events.slice(before).find((e) => e.type === 'submitOutcomeUnknown');
    expect(asked).toMatchObject({ service: VIEW, url: 'https://mail.test/signup/step2' });
    expect(h.gate().allow()).toBe('blocked'); // never re-submits automatically

    // Reconnect: page state first, then the pending confirmation request.
    const report = reconnectReport({ reconnectView: (v) => h.orch.reconnectView(v) }, VIEW);
    expect(report[0]).toEqual({
      type: 'sandboxPageState',
      service: VIEW,
      url: 'https://mail.test/signup/step2',
      frame: 'https://mail.test/signup/step2',
      submitState: 'undetermined',
    });
    expect(report[1]?.type).toBe('submitOutcomeUnknown');
    expect(h.gate().allow()).toBe('blocked'); // Reconnect does not reset the guard
  });

  it('maps the user confirmation to the guard and resumes the paused node', async () => {
    const h = harness();
    await h.orch.launch('acme', PREP, [], []).catch(() => undefined);
    h.gate().allow();
    h.timer.fire();

    const sent: AgentToUi[] = [];
    const driver = {
      confirmSubmitOutcome: (v: string, o: 'accepted' | 'rejected') =>
        h.orch.confirmSubmitOutcome(v, o, 'acme', PREP),
    };
    await handleConfirmSubmit(
      driver,
      { type: 'confirmSubmitOutcome', service: VIEW, outcome: 'accepted' },
      sent.push.bind(sent),
    );
    expect(sent).toEqual([]);
    expect(h.orch.reconnectView(VIEW)?.submitState).toBe('accepted');
    await new Promise((r) => setTimeout(r, 20));
    expect(h.drives.length).toBe(2); // resumed once

    // A second confirmation has nothing to confirm.
    await handleConfirmSubmit(
      driver,
      { type: 'confirmSubmitOutcome', service: VIEW, outcome: 'rejected' },
      sent.push.bind(sent),
    );
    expect(sent[0]).toMatchObject({ type: 'navigationError', service: VIEW });
  });

  it('reports nothing on Reconnect for an unknown view or a driver without guards', () => {
    const h = harness();
    expect(reconnectReport({ reconnectView: (v) => h.orch.reconnectView(v) }, 'nope')).toEqual([]);
    expect(reconnectReport({}, VIEW)).toEqual([]);
  });

  it('disposes the guard when the node ends', async () => {
    const h = harness();
    await h.orch.launch('acme', PREP, [], []).catch(() => undefined);
    h.gate().allow();
    const internals = h.orch as unknown as {
      submitGuards: Map<string, unknown>;
      setStatus(n: unknown, s: string, d: string): void;
      nodes: Array<{ id: string }>;
    };
    internals.setStatus(internals.nodes[0], 'done', 'ok');
    expect(internals.submitGuards.has('foundation:email')).toBe(false);
    expect(h.orch.reconnectView(VIEW)?.submitState).toBe('idle');
  });
});
