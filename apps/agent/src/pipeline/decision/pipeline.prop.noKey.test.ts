import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { BrowserSandbox } from '../../sandbox/browserSandbox.js';
import type { RawElement } from './analysis.js';
import {
  CAPTCHA_CHALLENGE_SRC,
  DRIVE_EXTRA,
  brandProfile,
  buttonItem,
  fakeSandbox,
  inputItem,
  makeAgent,
  rawBadgeIframe,
  rawHiddenText,
  rawIframe,
} from './pipeline.testkit.js';

/**
 * **Feature: agent-decision-rework, Property 16: No key means no planning, no heuristic actions, no hand-off**
 *
 * **Validates: Requirements 6.1, 6.2, 6.3**
 */

const keyArb = fc.oneof(
  fc.constant(null),
  fc.constant(''),
  fc.stringOf(fc.constantFrom(' ', '\t', '\n', '\r'), { minLength: 1, maxLength: 6 }),
);

const itemArb = fc.oneof(
  fc
    .record({
      label: fc.string({ maxLength: 12 }),
      type: fc.constantFrom('text', 'email', 'password'),
    })
    .map((r) => inputItem('pmh', r.label, { inputType: r.type })),
  fc.string({ maxLength: 12 }).map((l) => buttonItem('pmhb', l)),
);

const interactablesArb = fc
  .array(itemArb, { maxLength: 6 })
  .map((items) => items.map((it, i) => ({ ...it, ref: `pmh${i}` })));

const rawArb: fc.Arbitrary<RawElement[]> = fc
  .record({ visible: fc.boolean(), badge: fc.boolean(), hidden: fc.boolean() })
  .map(({ visible, badge, hidden }) => {
    const raw: RawElement[] = [];
    if (visible) raw.push(rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC));
    if (badge) raw.push(rawBadgeIframe());
    if (hidden) raw.push(rawHiddenText());
    return raw;
  });

const extraArb = fc.record(
  {
    goal: fc.constantFrom('login' as const, 'register' as const),
    username: fc.string({ maxLength: 8 }),
    email: fc.string({ maxLength: 8 }),
    hint: fc.string({ maxLength: 20 }),
    resuming: fc.boolean(),
    resumeFrom: fc.record({
      blockerType: fc.constantFrom('captcha' as const, 'code' as const),
      evidenceRef: fc.constant('pmh-blk-0'),
    }),
  },
  { requiredKeys: [] },
);

describe('Property 16: no key means no planning', () => {
  it('returns noKey and touches nothing (sandbox, LLM) for a null/empty/whitespace key', async () => {
    await fc.assert(
      fc.asyncProperty(
        keyArb,
        interactablesArb,
        rawArb,
        extraArb,
        fc.integer({ min: 1, max: 10 }),
        async (key, items, raw, extra, maxTurns) => {
          const fake = fakeSandbox({ interactables: items, raw });
          let describeCalls = 0;
          let evaluateCalls = 0;
          const inner = fake.sandbox as unknown as Record<string, (...a: unknown[]) => unknown>;
          const spied = {
            ...inner,
            describeInteractables: (...a: unknown[]) => {
              describeCalls++;
              return inner.describeInteractables!(...a);
            },
            getPage: () => {
              evaluateCalls++;
              return (inner.getPage as () => unknown)();
            },
          } as unknown as BrowserSandbox;

          const { agent, llm, said, records } = makeAgent({ options: { openAiApiKey: key } });
          const outcome = await agent.drive(
            spied,
            brandProfile(),
            { ...DRIVE_EXTRA, ...extra },
            maxTurns,
          );

          expect(outcome).toEqual({ status: 'noKey', setting: 'OPENAI_API_KEY' });
          expect(fake.actions).toEqual([]);
          expect(describeCalls).toBe(0);
          expect(evaluateCalls).toBe(0);
          expect(fake.screenshotCalls).toBe(0);
          expect(llm.calls.length).toBe(0);
          expect(records).toEqual([]);
          expect(said.some((m) => m.includes('OPENAI_API_KEY'))).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});
