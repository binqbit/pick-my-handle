import { describe, expect, it } from 'vitest';
import {
  PLANNER_SYSTEM_PROMPT,
  isPlannerFailure,
  parsePlannerOutput,
  planTurn,
} from './planner.js';
import type {
  DecisionTurnInput,
  LlmClient,
  RawResponse,
  UserMessage,
  VisibilityFacts,
} from './types.js';

const vis: VisibilityFacts = {
  rendered: true,
  visible: true,
  inViewport: true,
  nonZeroSize: true,
  ariaHiddenAncestor: false,
  isInvisibleRecaptchaBadge: false,
};

function makeInput(
  over: Partial<DecisionTurnInput> = {},
  shot: string | null = null,
): DecisionTurnInput {
  return {
    env: {
      url: 'https://example.com/signup',
      title: 'Sign up',
      interactables: {
        url: 'https://example.com/signup',
        title: 'Sign up',
        items: [{ ref: 'pmh1', kind: 'input', label: 'Email' }],
      },
      visibility: new Map([
        ['pmh1', vis],
        ['cand1', vis],
      ]),
      blockerCandidates: [
        { evidenceRef: 'cand1', type: 'captcha', evidence: 'captcha iframe', facts: vis },
      ],
      screenshotBase64: shot,
      pageSignature: 'sig',
      rateLimit: null,
      consent: null,
      nav: { status: 200 },
    },
    facts: { email: 'a@b.c' },
    ladderStep: 'click',
    goal: 'register',
    ...over,
  };
}

interface Call {
  system: string;
  message: UserMessage;
  opts: { reasoningEffort: string };
}

function fakeLlm(res: RawResponse | Error): { llm: LlmClient; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    llm: {
      async send(system, message, opts) {
        calls.push({ system, message, opts });
        if (res instanceof Error) throw res;
        return res;
      },
    },
  };
}

const ok = (content: unknown): RawResponse => ({
  status: 200,
  body: JSON.stringify({ choices: [{ message: { content } }] }),
});

describe('parsePlannerOutput', () => {
  it('extracts blockerClaim and credentialsRequest', () => {
    const out = parsePlannerOutput(
      JSON.stringify({
        actions: [],
        blockerClaim: { type: 'captcha', evidenceRef: 'cand1' },
        credentialsRequest: { service: ' GitHub ', note: 'need login' },
        done: true,
        say: 'hi',
        note: 'n',
      }),
      ['cand1'],
    );
    expect(out?.blockerClaim).toEqual({ type: 'captcha', evidenceRef: 'cand1' });
    expect(out?.credentialsRequest).toEqual({ service: 'GitHub', note: 'need login' });
    expect(out?.done).toBe(true);
    expect(out?.say).toBe('hi');
  });

  it('drops a blockerClaim with an unknown evidenceRef', () => {
    const out = parsePlannerOutput(
      '{"actions":[],"blockerClaim":{"type":"captcha","evidenceRef":"stale"}}',
      ['cand1'],
    );
    expect(out).not.toBeNull();
    expect(out?.blockerClaim).toBeUndefined();
  });

  it('drops a blockerClaim with a disallowed type', () => {
    const out = parsePlannerOutput(
      '{"actions":[],"blockerClaim":{"type":"password","evidenceRef":"cand1"}}',
      ['cand1'],
    );
    expect(out?.blockerClaim).toBeUndefined();
  });

  it('ignores a leftover needsHuman field', () => {
    const out = parsePlannerOutput('{"actions":[],"needsHuman":{"reason":"x"}}', []);
    expect(out).not.toBeNull();
    expect('needsHuman' in (out as object)).toBe(false);
  });

  it('tolerates code fences and prose', () => {
    const out = parsePlannerOutput(
      'Sure!\n```json\n{"actions":[{"kind":"click","ref":"pmh1"}]}\n```\nDone.',
      [],
    );
    expect(out?.actions).toEqual([{ kind: 'click', ref: 'pmh1' }]);
  });

  it('returns null for garbage', () => {
    expect(parsePlannerOutput('no json here', [])).toBeNull();
    expect(parsePlannerOutput('{not valid json}', [])).toBeNull();
  });

  it('sanitizes actions to fill/select/click/scroll', () => {
    const out = parsePlannerOutput(
      JSON.stringify({
        actions: [
          { kind: 'fill', ref: 'pmh1', value: 5 },
          { kind: 'scroll', dy: '300' },
          { kind: 'navigate', value: 'http://evil' },
          { kind: 'select', ref: 'pmh2', value: 'Other' },
          'junk',
          null,
        ],
      }),
      [],
    );
    expect(out?.actions).toEqual([
      { kind: 'fill', ref: 'pmh1', value: '5' },
      { kind: 'scroll', dy: 300 },
      { kind: 'select', ref: 'pmh2', value: 'Other' },
    ]);
  });
});

describe('planTurn', () => {
  it('attaches the screenshot image part when present', async () => {
    const { llm, calls } = fakeLlm(ok('{"actions":[]}'));
    await planTurn(makeInput({}, 'AAAA'), llm);
    const content = calls[0]!.message.content;
    expect(Array.isArray(content)).toBe(true);
    const parts = content as { type: string }[];
    expect(parts.some((p) => p.type === 'image_url')).toBe(true);
  });

  it('sends plain text when the screenshot is null', async () => {
    const { llm, calls } = fakeLlm(ok('{"actions":[]}'));
    await planTurn(makeInput(), llm);
    expect(typeof calls[0]!.message.content).toBe('string');
  });

  it('includes all context in the JSON text', async () => {
    const { llm, calls } = fakeLlm(ok('{"actions":[]}'));
    await planTurn(
      makeInput({
        hint: 'use email option',
        ladderStep: 'scroll',
        goal: 'login',
        previousBlockerRejected: { type: 'captcha', reason: 'not visible' },
      }),
      llm,
    );
    const text = calls[0]!.message.content as string;
    const j = JSON.parse(text);
    expect(j.facts).toEqual({ email: 'a@b.c' });
    expect(j.elements[0].ref).toBe('pmh1');
    expect(j.elements[0].visibility).toEqual(vis);
    expect(j.blockerCandidates[0].evidenceRef).toBe('cand1');
    expect(j.ladderStep).toBe('scroll');
    expect(j.goal).toBe('login');
    expect(j.userInstruction).toBe('use email option');
    expect(j.previousBlockerRejected).toEqual({ type: 'captcha', reason: 'not visible' });
  });

  it('omits userInstruction and previousBlockerRejected when absent', async () => {
    const { llm, calls } = fakeLlm(ok('{"actions":[]}'));
    await planTurn(makeInput(), llm);
    const j = JSON.parse(calls[0]!.message.content as string);
    expect('userInstruction' in j).toBe(false);
    expect('previousBlockerRejected' in j).toBe(false);
  });

  it('uses the planner system prompt, high effort by default, and no temperature', async () => {
    const { llm, calls } = fakeLlm(ok('{"actions":[]}'));
    await planTurn(makeInput({}, 'AAAA'), llm);
    expect(calls[0]!.system).toBe(PLANNER_SYSTEM_PROMPT);
    expect(calls[0]!.opts).toEqual({ reasoningEffort: 'high' });
    expect(JSON.stringify(calls[0]!)).not.toContain('temperature');
  });

  it('honours an explicit reasoningEffort', async () => {
    const { llm, calls } = fakeLlm(ok('{"actions":[]}'));
    await planTurn(makeInput(), llm, { reasoningEffort: 'low' });
    expect(calls[0]!.opts.reasoningEffort).toBe('low');
  });

  it('returns a parsed plan on success', async () => {
    const { llm } = fakeLlm(ok('{"actions":[{"kind":"click","ref":"pmh1"}],"done":false}'));
    const r = await planTurn(makeInput(), llm);
    expect(isPlannerFailure(r)).toBe(false);
    expect((r as { actions: unknown[] }).actions).toHaveLength(1);
  });

  describe('failures return {ok:false} without a heuristic plan', () => {
    const cases: [string, RawResponse | Error][] = [
      ['thrown error', new Error('network down')],
      ['non-2xx', { status: 500, body: 'oops' }],
      ['no content', { status: 200, body: JSON.stringify({ choices: [] }) }],
      ['unparseable', ok('I cannot help with that')],
    ];
    for (const [name, res] of cases) {
      it(name, async () => {
        const { llm } = fakeLlm(res);
        const r = await planTurn(makeInput(), llm);
        expect(isPlannerFailure(r)).toBe(true);
        expect((r as { ok: boolean }).ok).toBe(false);
        expect('actions' in r).toBe(false);
      });
    }
  });
});

describe('PLANNER_SYSTEM_PROMPT', () => {
  it('does not mention needsHuman', () => {
    expect(PLANNER_SYSTEM_PROMPT).not.toContain('needsHuman');
  });
});
