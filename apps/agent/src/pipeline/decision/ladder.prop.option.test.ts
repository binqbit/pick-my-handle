import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { pickAnotherOption } from './ladder.js';
import type { InteractableSnapshot } from '../../sandbox/browserSandbox.js';

type Item = InteractableSnapshot['items'][number];

const EMAIL = /email/i;
const PROVIDER = /google|apple|phone/i;

const filler = fc.string({ minLength: 0, maxLength: 8 });

const emailLabel = fc
  .tuple(filler, fc.constantFrom('email', 'Email', 'EMAIL', 'e-mail email'), filler)
  .map(([a, b, c]) => `${a}${b}${c}`);

const providerLabel = fc
  .tuple(filler, fc.constantFrom('google', 'Google', 'apple', 'Apple', 'phone', 'PHONE'), filler)
  .map(([a, b, c]) => `${a}${b}${c}`)
  .filter((l) => !EMAIL.test(l));

const otherLabel = fc.string({ maxLength: 12 }).filter((l) => !EMAIL.test(l) && !PROVIDER.test(l));

function toItem(label: string, i: number): Item {
  return { ref: `r${i}`, kind: 'button', label, disabled: false };
}

function itemsFrom(labels: string[]): Item[] {
  return labels.map(toItem);
}

/** Shuffle-by-generation: labels in arbitrary order. */
const shuffled = (arb: fc.Arbitrary<string[]>) =>
  arb.chain((ls) => fc.shuffledSubarray(ls, { minLength: ls.length, maxLength: ls.length }));

describe('Feature: agent-decision-rework, Property 9', () => {
  it('**Feature: agent-decision-rework, Property 9: "Use another option" prefers email over external providers**', () => {
    // Validates: Requirements 2.3, 3.2
    fc.assert(
      fc.property(
        shuffled(
          fc
            .tuple(
              fc.array(emailLabel, { minLength: 1, maxLength: 3 }),
              fc.array(providerLabel, { maxLength: 4 }),
              fc.array(otherLabel, { maxLength: 3 }),
            )
            .map(([e, p, o]) => [...e, ...p, ...o]),
        ),
        (labels) => {
          const picked = pickAnotherOption(itemsFrom(labels));
          expect(picked).toBeDefined();
          expect(picked!.label).toMatch(EMAIL);
        },
      ),
      { numRuns: 200 },
    );

    // No email item, some provider item: result is a provider item.
    fc.assert(
      fc.property(
        shuffled(
          fc
            .tuple(
              fc.array(providerLabel, { minLength: 1, maxLength: 4 }),
              fc.array(otherLabel, { maxLength: 3 }),
            )
            .map(([p, o]) => [...p, ...o]),
        ),
        (labels) => {
          const picked = pickAnotherOption(itemsFrom(labels));
          expect(picked).toBeDefined();
          expect(picked!.label).toMatch(PROVIDER);
          expect(picked!.label).not.toMatch(EMAIL);
        },
      ),
      { numRuns: 200 },
    );

    // Neither: undefined.
    fc.assert(
      fc.property(fc.array(otherLabel, { maxLength: 6 }), (labels) => {
        expect(pickAnotherOption(itemsFrom(labels))).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });
});
