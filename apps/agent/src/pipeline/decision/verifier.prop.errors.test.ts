import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { runVerificationPass } from './verifier.js';
import type { BlockerType, LlmClient, VerifierRequest } from './types.js';

const blockerTypeArb = fc.constantFrom<BlockerType>(
  'captcha',
  'code',
  'deviceVerification',
  'payment',
);

const requestArb: fc.Arbitrary<VerifierRequest> = fc.record({
  blockerClaim: fc.record({ type: blockerTypeArb, evidenceRef: fc.string() }),
  freshScreenshotBase64: fc.option(fc.string(), { nil: null }),
  visibilityFacts: fc.record({
    rendered: fc.boolean(),
    visible: fc.boolean(),
    inViewport: fc.boolean(),
    nonZeroSize: fc.boolean(),
    ariaHiddenAncestor: fc.boolean(),
    isInvisibleRecaptchaBadge: fc.boolean(),
  }),
  evidenceText: fc.string(),
});

const nonSchemaJsonArb = fc.oneof(
  fc.jsonValue().map((v) => JSON.stringify(v)),
  fc.jsonValue().map((v) => JSON.stringify({ choices: [{ message: { content: v } }] })),
  fc.string().map((s) => JSON.stringify({ choices: [{ message: { content: s } }] })),
  fc.jsonValue().map((v) => JSON.stringify({ choices: v })),
  fc.constantFrom(
    '',
    '{',
    '{"choices":[{"message":{"content":"{\\"verdict\\":\\"conf',
    '{"choices":[{"message":{"content":"{\\"verdict\\":\\"confirmed\\"}"}}]}',
    '{"choices":[{"message":{"content":"{\\"verdict\\":1,\\"type\\":[],\\"whatIsVisible\\":2,\\"reason\\":null}"}}]}',
    '{"choices":[{"message":{"content":"{\\"verdict\\":\\"confirmed\\",\\"type\\":\\"bogus\\",\\"whatIsVisible\\":\\"x\\",\\"reason\\":\\"y\\"}"}}]}',
    '{"choices":[{"message":{"content":null}}]}',
    'null',
  ),
  fc
    .string()
    .chain((s) => fc.constantFrom(s, s.slice(0, Math.floor(s.length / 2)), JSON.stringify(s))),
);

const garbageBodyArb = fc.oneof(fc.string(), fc.fullUnicodeString(), nonSchemaJsonArb);

const thrownArb = fc.oneof(
  fc.string().map((m) => new Error(m)),
  fc.string(),
  fc.integer(),
  fc.constantFrom(null, undefined),
  fc.anything(),
);

function assertFailClosed(result: unknown, req: VerifierRequest): void {
  const r = result as { verdict: string; type: string };
  expect(r.verdict).toBe('not_confirmed');
  expect(r.type).toBe(req.blockerClaim.type);
}

describe('**Feature: agent-decision-rework, Property 5: Verifier errors and unparseable responses are not_confirmed**', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeAll(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterAll(() => {
    warn.mockRestore();
  });

  it('thrown errors resolve to not_confirmed with the claimed type (Validates: Requirements 4.8)', async () => {
    await fc.assert(
      fc.asyncProperty(requestArb, thrownArb, async (req, thrown) => {
        const llm: LlmClient = {
          send: async () => {
            throw thrown;
          },
        };
        assertFailClosed(await runVerificationPass(req, llm), req);
      }),
      { numRuns: 100 },
    );
  });

  it('non-2xx statuses resolve to not_confirmed regardless of body (Validates: Requirements 4.8)', async () => {
    const statusArb = fc.oneof(
      fc.integer({ min: 100, max: 199 }),
      fc.integer({ min: 300, max: 599 }),
    );
    await fc.assert(
      fc.asyncProperty(requestArb, statusArb, garbageBodyArb, async (req, status, body) => {
        const llm: LlmClient = { send: async () => ({ status, body }) as never };
        assertFailClosed(await runVerificationPass(req, llm), req);
      }),
      { numRuns: 100 },
    );
  });

  it('unparseable or non-schema bodies with 2xx resolve to not_confirmed (Validates: Requirements 4.8)', async () => {
    await fc.assert(
      fc.asyncProperty(requestArb, garbageBodyArb, async (req, body) => {
        const llm: LlmClient = { send: async () => ({ status: 200, body }) as never };
        assertFailClosed(await runVerificationPass(req, llm), req);
      }),
      { numRuns: 100 },
    );
  });
});
