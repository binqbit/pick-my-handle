import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { PipelineNode } from '@pmh/core';
import { mapOutcomeToNodeUpdate } from './orchestrator.js';
import type { AllowedBlockerType, DecisionPipelineOutcome } from './decision/types.js';

const kindArb = fc.constantFrom<PipelineNode['kind']>('email', 'registrar', 'service');
const typeArb = fc.constantFrom<AllowedBlockerType>(
  'captcha',
  'code',
  'deviceVerification',
  'payment',
);
const noteArb = fc.option(fc.string(), { nil: undefined });

const outcomeArb: fc.Arbitrary<DecisionPipelineOutcome> = fc.oneof(
  fc
    .tuple(fc.constantFrom<'formDone' | 'exhausted'>('formDone', 'exhausted'), noteArb)
    .map(([completion, note]) => ({
      status: 'completed' as const,
      completion,
      ...(note !== undefined ? { note } : {}),
    })),
  fc.tuple(typeArb, fc.string(), fc.string()).map(([blockerType, whatIsVisible, chatText]) => ({
    status: 'handoff' as const,
    blockerType,
    message: {
      kind: 'handoff' as const,
      blockerType,
      whatIsVisible,
      reason: 'r',
      screenshotBase64: null,
      chatText,
    },
  })),
  fc.tuple(fc.string(), fc.string()).map(([service, chatText]) => ({
    status: 'credentialsRequest' as const,
    message: { kind: 'credentialsRequest' as const, service, chatText },
  })),
  fc.constant<DecisionPipelineOutcome>({ status: 'noKey', setting: 'OPENAI_API_KEY' }),
  noteArb.map((note) => ({
    status: 'stopped' as const,
    ...(note !== undefined ? { note } : {}),
  })),
);

describe('orchestrator status mapping', () => {
  /**
   * **Feature: agent-decision-rework, Property 17: Orchestrator status mapping is total and distinguishes noKey/handoff/done/failed**
   *
   * **Validates: Requirements 6.4, 7.1, 7.2, 7.4**
   */
  it('Property 17: Orchestrator status mapping is total and distinguishes noKey/handoff/done/failed', () => {
    fc.assert(
      fc.property(outcomeArb, kindArb, (outcome, kind) => {
        const update = mapOutcomeToNodeUpdate(outcome, kind);
        expect(update).toBeTruthy();

        // needsConfig only for noKey, and vice versa.
        expect(update.status === 'needsConfig').toBe(outcome.status === 'noKey');
        // needsHuman only for handoff/credentialsRequest/stopped, and vice versa.
        expect(update.status === 'needsHuman').toBe(
          outcome.status === 'handoff' ||
            outcome.status === 'credentialsRequest' ||
            outcome.status === 'stopped',
        );
        // check only for completed, never done directly.
        expect(update.status === 'check').toBe(outcome.status === 'completed');
        expect(['needsHuman', 'needsConfig', 'check']).toContain(update.status);

        if (outcome.status === 'noKey' && update.status === 'needsConfig') {
          expect(update.humanReason).toBe('noKey');
          expect(update.detail).toContain('OPENAI_API_KEY');
        }
        if (outcome.status === 'handoff' && update.status === 'needsHuman') {
          expect(update.humanReason).toBe(outcome.blockerType);
          expect(update.chatText).toBe(outcome.message.chatText);
        }
        if (outcome.status === 'credentialsRequest' && update.status === 'needsHuman') {
          expect(update.humanReason).toBe('credentials');
        }
        if (outcome.status === 'stopped' && update.status === 'needsHuman') {
          expect(update.humanReason).toBeUndefined();
        }
        if (outcome.status === 'completed' && update.status === 'check') {
          expect(update.exhausted).toBe(outcome.completion === 'exhausted');
          expect(update.mayContinue).toBe(kind === 'service');
        }
      }),
      { numRuns: 200 },
    );
  });
});
