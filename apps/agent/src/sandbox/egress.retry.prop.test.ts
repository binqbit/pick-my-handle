import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { detectEgressIp } from './egress.js';

type Outcome =
  | { kind: 'ok'; ip: string }
  | { kind: 'timeout' }
  | { kind: 'invalid'; status: number; body: string };

const ipArb = fc.oneof(fc.ipV4(), fc.ipV6());

const outcomeArb: fc.Arbitrary<Outcome> = fc.oneof(
  ipArb.map((ip) => ({ kind: 'ok' as const, ip })),
  fc.constant({ kind: 'timeout' as const }),
  fc.oneof(
    // 2xx with a body that is not an IP
    fc
      .constantFrom('', 'not-an-ip', '{"ip":42}', '{broken', '999.1.1.1', '{"addr":"1.2.3.4"}')
      .map((body) => ({ kind: 'invalid' as const, status: 200, body })),
    // non-2xx with an otherwise valid IP body
    fc
      .constantFrom(404, 500, 502, 503)
      .map((status) => ({ kind: 'invalid' as const, status, body: '1.2.3.4' })),
  ),
);

function makeFakeFetch(outcomes: Outcome[]) {
  let calls = 0;
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    const outcome = outcomes[calls];
    calls++;
    if (!outcome) throw new Error('no more scripted responses');
    if (outcome.kind === 'timeout') {
      // Never resolves on its own; rejects when the caller aborts.
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    if (outcome.kind === 'ok') {
      return new Response(JSON.stringify({ ip: outcome.ip }), { status: 200 });
    }
    return new Response(outcome.body, { status: outcome.status });
  }) as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

describe('detectEgressIp retries', () => {
  // Feature: browser-session-reliability, Property 18: Перевірка Egress_IP — не більше 3 спроб, зупинка на першому успіху
  // **Validates: Requirements 7.3**
  it('makes at most 3 attempts, stops at first success, null iff first attempts all fail', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(outcomeArb, { minLength: 1, maxLength: 5 }), async (outcomes) => {
        const { fetchImpl, calls } = makeFakeFetch(outcomes);
        const result = await detectEgressIp(fetchImpl, { timeoutMs: 5, retries: 2 });

        const firstOk = outcomes.slice(0, 3).findIndex((o) => o.kind === 'ok');

        expect(calls()).toBeLessThanOrEqual(3);
        if (firstOk >= 0) {
          const expected = outcomes[firstOk] as { kind: 'ok'; ip: string };
          expect(result.ip).toBe(expected.ip);
          expect(calls()).toBe(firstOk + 1);
        } else {
          expect(result.ip).toBeNull();
          expect(calls()).toBe(3);
        }
        expect(Number.isNaN(Date.parse(result.checkedAt))).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});
