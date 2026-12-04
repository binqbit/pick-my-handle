/**
 * Orchestrator: a service that needs an email code asks the mailbox agent,
 * which polls the mailbox; the code goes to the node's next drive as
 * `emailCode`. On failure the user is told what was tried and "You decide"
 * re-runs the node's role (asks the mailbox again). "You decide" on the
 * Gmail card is never silently ignored.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentToUi, PipelineNodeView, PreparationConfig } from '@pmh/core';
import { describe, expect, it } from 'vitest';
import type { SandboxManager } from '../sandbox/manager.js';
import type { EmailCodeQuery, EmailCodeSource, MailFetchResult } from './emailCode.js';
import { PipelineOrchestrator, mapOutcomeToNodeUpdate } from './orchestrator.js';
import { brandProfile } from './decision/pipeline.testkit.js';

const HANDLE = 'kiroween_test';
const EMAIL_NODE = 'foundation:email';
const IG = 'service:instagram';

const DONE = { status: 'completed', completion: 'formDone' };
const NEEDS_CODE = {
  status: 'emailCodeNeeded',
  request: { kind: 'code', service: 'Instagram', sentTo: 'kiroweentest@gmail.com' },
  reason: 'code sent',
};
const NEEDS_LINK = { ...NEEDS_CODE, request: { ...NEEDS_CODE.request, kind: 'link' } };
const STOPPED = { status: 'stopped', note: 'stopped by user' };

function harness(opts: { ig: unknown[]; email?: unknown[]; mail: MailFetchResult[] }) {
  const navigations: string[] = [];
  const mkSandbox = (name: string) => ({
    name,
    async run(a: { kind: string; url?: string }) {
      if (a.kind === 'navigate' && a.url) navigations.push(`${name}:${a.url}`);
      return { ok: true, url: a.url ?? '' };
    },
    async waitReady() {
      return true;
    },
    // Signed in: done after the usability check.
    async hasSelector(sel: string) {
      return sel.includes('logout');
    },
    currentUrl: () => 'https://example.test/home',
    async visibleText() {
      return '';
    },
    async snapshot() {
      return {
        sessionId: 's',
        service: name,
        storageState: { cookies: [], origins: [] },
        lastUrl: 'https://example.test/home',
      };
    },
    async describeInteractables() {
      return { url: 'https://example.test/home', title: 'Home', items: [] };
    },
    getPage: () => ({ evaluate: async () => [] }),
    async hasErrorState() {
      return { error: false };
    },
    async screenshotBase64() {
      return 'X';
    },
  });
  const sandboxes = new Map<string, ReturnType<typeof mkSandbox>>();
  const opened: string[] = [];
  const manager = {
    async reconnectOrRestore(ws: string) {
      opened.push(ws);
      if (!sandboxes.has(ws)) sandboxes.set(ws, mkSandbox(ws));
      return { sandbox: sandboxes.get(ws)!, kind: 'reconnect' as const };
    },
    get: (ws: string) => sandboxes.get(ws),
  } as unknown as SandboxManager;

  const views = new Map<string, PipelineNodeView>();
  const statuses: string[] = [];
  const chat: string[] = [];
  const send = (e: AgentToUi) => {
    if (e.type === 'pipelineNode') {
      views.set(e.node.nodeId, e.node);
      if (e.node.nodeId === IG) statuses.push(e.node.status);
    }
    if (e.type === 'agentMessage') chat.push(e.text);
  };
  const dataDir = mkdtempSync(join(tmpdir(), 'pmh-orch-emailcode-'));
  const orch = new PipelineOrchestrator(
    manager,
    send,
    { openAiApiKey: 'test-key', openAiModel: 'test' },
    dataDir,
  );

  const extras: Record<string, Record<string, unknown>[]> = { [EMAIL_NODE]: [], [IG]: [] };
  const stub = (id: string, outcomes: unknown[]) => ({
    async drive(_s: unknown, _p: unknown, extra: Record<string, unknown>) {
      extras[id]!.push(extra);
      return outcomes[Math.min(extras[id]!.length - 1, outcomes.length - 1)];
    },
    getLastHandoff: () => undefined,
  });
  const internals = orch as unknown as { agents: Map<string, unknown> };
  internals.agents.set(EMAIL_NODE, stub(EMAIL_NODE, opts.email ?? [DONE]));
  internals.agents.set(IG, stub(IG, opts.ig));

  const queries: EmailCodeQuery[] = [];
  let i = 0;
  const reader: EmailCodeSource = {
    async readOnce(q) {
      queries.push(q);
      return opts.mail[Math.min(i++, opts.mail.length - 1)]!;
    },
  };
  orch.mailReader = reader;
  let t = 0;
  orch.mailPoll = {
    intervalMs: 10_000,
    timeoutMs: 180_000,
    sleep: async (ms) => void (t += ms),
    now: () => t,
  };

  const prep: PreparationConfig = {
    email: 'gmail',
    profile: brandProfile(),
    emailLogin: 'kiroweentest',
    emailPassword: 'pw',
  };
  return {
    orch,
    prep,
    extras,
    queries,
    chat,
    views,
    statuses,
    navigations,
    opened,
    view: (id: string) => views.get(id),
  };
}

const CODE: MailFetchResult = {
  ok: true,
  kind: 'code',
  code: '482913',
  sentAt: Date.parse('2025-12-04T14:42:00'),
  via: 'llm',
};

describe('mapOutcomeToNodeUpdate: emailCodeNeeded', () => {
  it('maps to waitingForAgent, never needsHuman', () => {
    const u = mapOutcomeToNodeUpdate(NEEDS_CODE as never, 'service');
    expect(u.status).toBe('waitingForAgent');
  });
});

describe('orchestrator: email code from the mailbox agent', () => {
  it('waitingForAgent -> polls the mailbox -> passes the code to the next drive -> done', async () => {
    const h = harness({
      ig: [NEEDS_CODE, DONE],
      mail: [{ ok: false, reason: 'noMessage' }, { ok: false, reason: 'noMessage' }, CODE],
    });
    await h.orch.launch(HANDLE, h.prep, ['instagram'], []);

    expect(h.queries).toHaveLength(3);
    expect(h.queries[0]).toMatchObject({
      providerId: 'gmail',
      service: 'Instagram',
      serviceDomain: 'instagram.com',
      kind: 'code',
    });
    // Same request window on every poll of one request.
    expect(new Set(h.queries.map((q) => q.since)).size).toBe(1);
    expect(h.extras[IG]).toHaveLength(2);
    expect(h.extras[IG]![0]!.emailCode).toBeUndefined();
    expect(h.extras[IG]![1]!.emailCode).toBe('482913');
    expect(h.statuses).toContain('waitingForAgent');
    expect(h.statuses).not.toContain('needsHuman');
    expect(h.view(IG)?.status).toBe('done');
    expect(h.chat.some((m) => /Instagram asked the Gmail agent for the code/.test(m))).toBe(true);
    expect(
      h.chat.some((m) =>
        /Gmail agent found the code from Instagram \(sent 14:42\) — entering it\./.test(m),
      ),
    ).toBe(true);
    // The code itself never appears in the chat.
    expect(h.chat.join('\n')).not.toContain('482913');
  });

  it('a rejected code asks again and excludes the code already tried', async () => {
    const h = harness({
      ig: [NEEDS_CODE, { ...NEEDS_CODE, previousCodeRejected: true }, DONE],
      mail: [CODE, { ...CODE, code: '777111' }],
    });
    await h.orch.launch(HANDLE, h.prep, ['instagram'], []);
    expect(h.queries[1]!.exclude).toEqual(['482913']);
    expect(h.extras[IG]![2]!.emailCode).toBe('777111');
    expect(h.chat.some((m) => /didn't accept that code/.test(m))).toBe(true);
  });

  it('a link is opened in the REQUESTING node sandbox, then the node continues', async () => {
    const h = harness({
      ig: [NEEDS_LINK, DONE],
      mail: [
        {
          ok: true,
          kind: 'link',
          link: 'https://www.instagram.com/accounts/confirm_email/xyz/',
          sentAt: null,
        },
      ],
    });
    await h.orch.launch(HANDLE, h.prep, ['instagram'], []);
    expect(h.navigations).toContain(
      'instagram:https://www.instagram.com/accounts/confirm_email/xyz/',
    );
    expect(h.extras[IG]).toHaveLength(2);
    expect(h.view(IG)?.status).toBe('done');
  });

  it('a verified code hand-off also goes to the mailbox first', async () => {
    const handoff = {
      status: 'handoff',
      blockerType: 'code',
      message: {
        kind: 'handoff',
        blockerType: 'code',
        whatIsVisible: 'a code input',
        reason: 'r',
        screenshotBase64: null,
        chatText: 'enter the code',
      },
    };
    const h = harness({ ig: [handoff, DONE], mail: [CODE] });
    await h.orch.launch(HANDLE, h.prep, ['instagram'], []);
    expect(h.queries).toHaveLength(1);
    expect(h.extras[IG]![1]!.emailCode).toBe('482913');
    expect(h.view(IG)?.status).toBe('done');
  });

  it('nothing after ~3 min: explains in chat, pauses; "You decide" re-runs the role (asks the mailbox again)', async () => {
    const h = harness({
      ig: [NEEDS_CODE, DONE],
      mail: [
        ...Array.from(
          { length: 19 },
          () => ({ ok: false, reason: 'noMessage' }) as MailFetchResult,
        ),
        CODE,
      ],
    });
    await h.orch.launch(HANDLE, h.prep, ['instagram'], []);

    expect(h.queries).toHaveLength(19);
    expect(h.view(IG)?.status).toBe('needsHuman');
    expect(h.extras[IG]).toHaveLength(1);
    const failure = h.chat.find((m) => /couldn't get the code from Instagram/.test(m));
    expect(failure).toMatch(/no mail from Instagram arrived within 3 min/);
    expect(failure).toMatch(/checked 19 times/);

    await h.orch.userCompleted(IG, HANDLE, h.prep, 'letAgentDecide');

    expect(h.queries).toHaveLength(20); // the mailbox was asked again
    expect(h.queries[19]!.since).toBeGreaterThanOrEqual(h.queries[0]!.since);
    expect(h.extras[IG]).toHaveLength(2);
    expect(h.extras[IG]![1]!.emailCode).toBe('482913');
    expect(h.view(IG)?.status).toBe('done');
  });

  it('"You decide" on the Gmail card while Instagram waits for a code: the Gmail agent fetches it', async () => {
    const h = harness({
      ig: [NEEDS_CODE, DONE],
      mail: [{ ok: false, reason: 'notSignedIn' }, CODE],
    });
    await h.orch.launch(HANDLE, h.prep, ['instagram'], []);
    expect(h.view(IG)?.status).toBe('needsHuman');
    expect(h.chat.some((m) => /session is signed out/.test(m))).toBe(true);

    await h.orch.userCompleted(EMAIL_NODE, HANDLE, h.prep, 'letAgentDecide');

    expect(
      h.chat.some((m) =>
        /Gmail agent: Instagram is waiting for an email code — fetching it now/.test(m),
      ),
    ).toBe(true);
    expect(h.extras[IG]![1]!.emailCode).toBe('482913');
    expect(h.view(IG)?.status).toBe('done');
  });

  it('"You decide" on a finished Gmail node says so instead of doing nothing', async () => {
    const h = harness({ ig: [STOPPED], mail: [CODE] });
    await h.orch.launch(HANDLE, h.prep, ['instagram'], []);
    expect(h.view(EMAIL_NODE)?.status).toBe('done');
    const before = h.chat.length;

    await h.orch.userCompleted(EMAIL_NODE, HANDLE, h.prep, 'letAgentDecide');

    const said = h.chat.slice(before).join('\n');
    expect(said).toMatch(/Gmail is already done/);
    expect(h.extras[EMAIL_NODE]).toHaveLength(1); // no pointless re-drive
  });

  it('the mailbox is read through the email node workspace (live session), not a new profile', async () => {
    const h = harness({ ig: [NEEDS_CODE, DONE], mail: [CODE] });
    // Use the real reader wiring: only the manager seam is faked.
    (h.orch as unknown as { mailReader: undefined }).mailReader = undefined;
    const contexts: string[] = [];
    const internals = h.orch as unknown as {
      manager: { reconnectOrRestore: (ws: string) => Promise<{ sandbox: unknown }> };
    };
    const orig = internals.manager.reconnectOrRestore.bind(internals.manager);
    internals.manager.reconnectOrRestore = async (ws: string) => {
      const r = await orig(ws);
      if (ws === EMAIL_NODE) {
        (r.sandbox as { getContext?: () => unknown }).getContext = () => {
          contexts.push(ws);
          return null; // no browser in unit tests: the reader reports an error
        };
      }
      return r;
    };
    h.orch.mailPoll = { ...h.orch.mailPoll, timeoutMs: 0 };
    await h.orch.launch(HANDLE, h.prep, ['instagram'], []);
    expect(contexts).toEqual([EMAIL_NODE]);
    expect(h.chat.some((m) => /couldn't read the inbox/.test(m))).toBe(true);
  });
});
