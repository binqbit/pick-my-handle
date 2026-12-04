import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyFailClosedGuard, runVerificationPass, VERIFIER_SYSTEM_PROMPT } from './verifier.js';
import type { LlmClient, VerifierRequest, VerifierResult, VisibilityFacts } from './types.js';

const goodFacts: VisibilityFacts = {
  rendered: true,
  visible: true,
  inViewport: true,
  nonZeroSize: true,
  ariaHiddenAncestor: false,
  isInvisibleRecaptchaBadge: false,
};

function makeReq(over: Partial<VerifierRequest> = {}): VerifierRequest {
  return {
    blockerClaim: { type: 'captcha', evidenceRef: 'e42' },
    freshScreenshotBase64: 'SHOT64',
    visibilityFacts: goodFacts,
    evidenceText: 'an hCaptcha checkbox iframe',
    ...over,
  };
}

const verdictJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    verdict: 'confirmed',
    type: 'captcha',
    whatIsVisible: 'a captcha box',
    reason: 'clearly visible',
    ...over,
  });

const completion = (content: unknown) => JSON.stringify({ choices: [{ message: { content } }] });

function fakeLlm(status: number, body: string) {
  const send = vi.fn<LlmClient['send']>(async () => ({ status, body }) as never);
  return { llm: { send } as LlmClient, send };
}

describe('runVerificationPass parsing', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('parses confirmed JSON', async () => {
    const { llm } = fakeLlm(200, completion(verdictJson()));
    const r = await runVerificationPass(makeReq(), llm);
    expect(r).toEqual({
      verdict: 'confirmed',
      type: 'captcha',
      whatIsVisible: 'a captcha box',
      reason: 'clearly visible',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('parses not_confirmed JSON', async () => {
    const { llm } = fakeLlm(200, completion(verdictJson({ verdict: 'not_confirmed' })));
    expect((await runVerificationPass(makeReq(), llm)).verdict).toBe('not_confirmed');
  });

  it('parses JSON inside code fences', async () => {
    const { llm } = fakeLlm(200, completion('```json\n' + verdictJson() + '\n```'));
    expect((await runVerificationPass(makeReq(), llm)).verdict).toBe('confirmed');
  });

  it('parses JSON with surrounding prose', async () => {
    const { llm } = fakeLlm(200, completion(`Here is my answer: ${verdictJson()} Thanks!`));
    expect((await runVerificationPass(makeReq(), llm)).verdict).toBe('confirmed');
  });

  const failCases: [string, number, string][] = [
    ['malformed JSON', 200, completion('{not json}')],
    ['no JSON object', 200, completion('I think so')],
    ['non-JSON body', 200, 'garbage'],
    [
      'missing reason',
      200,
      completion(JSON.stringify({ verdict: 'confirmed', type: 'captcha', whatIsVisible: 'x' })),
    ],
    [
      'missing whatIsVisible',
      200,
      completion(JSON.stringify({ verdict: 'confirmed', type: 'captcha', reason: 'x' })),
    ],
    ['invalid verdict', 200, completion(verdictJson({ verdict: 'maybe' }))],
    ['invalid type', 200, completion(verdictJson({ type: 'puzzle' }))],
    ['non-2xx status', 500, completion(verdictJson())],
    ['empty choices', 200, JSON.stringify({ choices: [] })],
    ['non-string content', 200, completion(null)],
  ];
  it.each(failCases)('%s => not_confirmed, warns, does not throw', async (_n, status, body) => {
    const { llm } = fakeLlm(status, body);
    const r = await runVerificationPass(
      makeReq({ blockerClaim: { type: 'payment', evidenceRef: 'e1' } }),
      llm,
    );
    expect(r.verdict).toBe('not_confirmed');
    expect(r.type).toBe('payment');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('thrown error from llm.send => not_confirmed', async () => {
    const llm: LlmClient = {
      send: async () => {
        throw new Error('network down');
      },
    };
    const r = await runVerificationPass(makeReq(), llm);
    expect(r.verdict).toBe('not_confirmed');
    expect(r.reason).toContain('network down');
    expect(warn).toHaveBeenCalled();
  });

  it('non-Error throw does not escape', async () => {
    const llm: LlmClient = {
      send: async () => {
        throw 'boom';
      },
    };
    await expect(runVerificationPass(makeReq(), llm)).resolves.toMatchObject({
      verdict: 'not_confirmed',
    });
  });

  it('thrown object with a throwing toString does not escape', async () => {
    const hostile = { toString: [] } as unknown;
    expect(() => String(hostile)).toThrow();
    const llm: LlmClient = {
      send: async () => {
        throw hostile;
      },
    };
    const r = await runVerificationPass(makeReq(), llm);
    expect(r.verdict).toBe('not_confirmed');
    expect(r.type).toBe('captcha');
  });

  it('thrown Symbol does not escape', async () => {
    const llm: LlmClient = {
      send: async () => {
        throw Symbol('boom');
      },
    };
    const r = await runVerificationPass(makeReq(), llm);
    expect(r.verdict).toBe('not_confirmed');
    expect(r.type).toBe('captcha');
  });
});

describe('applyFailClosedGuard', () => {
  const confirmed: VerifierResult = {
    verdict: 'confirmed',
    type: 'captcha',
    whatIsVisible: 'box',
    reason: 'ok',
  };
  const disqualifiers: Partial<VisibilityFacts>[] = [
    { rendered: false },
    { visible: false },
    { inViewport: false },
    { nonZeroSize: false },
    { ariaHiddenAncestor: true },
    { isInvisibleRecaptchaBadge: true },
  ];

  it.each(disqualifiers)('overrides confirmed when %o', (over) => {
    const r = applyFailClosedGuard(confirmed, { ...goodFacts, ...over });
    expect(r.verdict).toBe('not_confirmed');
    expect(r.reason).toContain('overridden');
    expect(r.reason).toContain('ok');
  });

  it('keeps confirmed when all facts are good', () => {
    expect(applyFailClosedGuard(confirmed, goodFacts)).toEqual(confirmed);
  });

  it.each([{}, ...disqualifiers])('never flips not_confirmed to confirmed (%o)', (over) => {
    const nc: VerifierResult = { ...confirmed, verdict: 'not_confirmed' };
    expect(applyFailClosedGuard(nc, { ...goodFacts, ...over }).verdict).toBe('not_confirmed');
  });

  it('applies the guard end to end in runVerificationPass', async () => {
    const { llm } = fakeLlm(200, completion(verdictJson()));
    const r = await runVerificationPass(
      makeReq({ visibilityFacts: { ...goodFacts, inViewport: false } }),
      llm,
    );
    expect(r.verdict).toBe('not_confirmed');
  });
});

describe('runVerificationPass request shape', () => {
  it('sends claim, evidence, facts, image, high effort and system prompt', async () => {
    const { llm, send } = fakeLlm(200, completion(verdictJson()));
    await runVerificationPass(makeReq(), llm);
    expect(send).toHaveBeenCalledTimes(1);
    const [system, msg, opts] = send.mock.calls[0]!;
    expect(system).toBe(VERIFIER_SYSTEM_PROMPT);
    expect(opts).toEqual({ reasoningEffort: 'high' });
    expect(Array.isArray(msg.content)).toBe(true);
    const parts = msg.content as { type: string; text?: string; image_url?: { url: string } }[];
    const text = parts.find((p) => p.type === 'text')!.text!;
    expect(text).toContain('captcha');
    expect(text).toContain('e42');
    expect(text).toContain('an hCaptcha checkbox iframe');
    expect(text).toContain(JSON.stringify(goodFacts));
    const img = parts.find((p) => p.type === 'image_url');
    expect(img?.image_url?.url).toContain('SHOT64');
  });

  it('has no image part when screenshot is null', async () => {
    const { llm, send } = fakeLlm(200, completion(verdictJson()));
    await runVerificationPass(makeReq({ freshScreenshotBase64: null }), llm);
    const msg = send.mock.calls[0]![1];
    expect(typeof msg.content).toBe('string');
    expect(msg.content as string).toContain('an hCaptcha checkbox iframe');
  });

  it('never sends a temperature', async () => {
    const { llm, send } = fakeLlm(200, completion(verdictJson()));
    await runVerificationPass(makeReq(), llm);
    await runVerificationPass(makeReq({ freshScreenshotBase64: null }), llm);
    for (const call of send.mock.calls) {
      expect(JSON.stringify(call)).not.toMatch(/temperature/i);
    }
  });
});
