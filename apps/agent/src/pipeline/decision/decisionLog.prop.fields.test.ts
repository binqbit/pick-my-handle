import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createDecisionLogger } from './decisionLog.js';
import type { TraceKind, TraceLogger } from '../../debug/trace.js';
import type {
  BlockerType,
  LadderStep,
  PlannerOutput,
  VerifierResult,
  VisibilityFacts,
} from './types.js';

interface Captured {
  kind: TraceKind;
  message: string;
  detail: Record<string, unknown>;
}

function fakeTrace(): { trace: TraceLogger; calls: Captured[] } {
  const calls: Captured[] = [];
  const trace = {
    async log(kind: TraceKind, message: string, extra: { detail?: Record<string, unknown> } = {}) {
      calls.push({ kind, message, detail: extra.detail ?? {} });
    },
  } as unknown as TraceLogger;
  return { trace, calls };
}

const text = fc.stringMatching(/^[a-zA-Z0-9 .,_-]{0,24}$/);
const idText = fc.stringMatching(/^[a-zA-Z0-9_-]{1,16}$/);
const blockerType = fc.constantFrom<BlockerType>(
  'captcha',
  'code',
  'deviceVerification',
  'payment',
);
const ladderStep = fc.constantFrom<LadderStep>(
  'click',
  'scroll',
  'wait',
  'tryAnotherPath',
  'useAnotherOption',
);
const facts: fc.Arbitrary<VisibilityFacts> = fc.record({
  rendered: fc.boolean(),
  visible: fc.boolean(),
  inViewport: fc.boolean(),
  nonZeroSize: fc.boolean(),
  ariaHiddenAncestor: fc.boolean(),
  isInvisibleRecaptchaBadge: fc.boolean(),
});
const plannerOutput: fc.Arbitrary<PlannerOutput> = fc.record(
  {
    actions: fc.array(fc.record({ type: fc.constant('click'), ref: idText }), {
      maxLength: 4,
    }) as unknown as fc.Arbitrary<PlannerOutput['actions']>,
    note: text,
    say: text,
    done: fc.boolean(),
  },
  { requiredKeys: ['actions'] },
);
const verifierResult: fc.Arbitrary<VerifierResult> = fc.record({
  verdict: fc.constantFrom('confirmed' as const, 'not_confirmed' as const),
  type: blockerType,
  whatIsVisible: text,
  reason: text,
});

const opts = { numRuns: 100 };

describe('**Feature: agent-decision-rework, Property 19: Every decision-pipeline event type produces the required Decision_Log fields**', () => {
  it('plannerDecision logs turn, nodeId, actions, ladderStep, url and reason as plan-decision', async () => {
    // **Validates: Requirements 8.1**
    await fc.assert(
      fc.asyncProperty(
        fc.nat(1000),
        idText,
        plannerOutput,
        ladderStep,
        idText,
        async (turn, nodeId, out, step, url) => {
          const { trace, calls } = fakeTrace();
          await createDecisionLogger(trace).plannerDecision(turn, nodeId, out, step, url);
          expect(calls).toHaveLength(1);
          const c = calls[0]!;
          expect(c.kind).toBe('plan-decision');
          expect(c.detail.turn).toBe(turn);
          expect(c.detail.nodeId).toBe(nodeId);
          expect(c.detail.actions).toEqual(out.actions);
          expect(c.detail.ladderStep).toBe(step);
          expect(c.detail.url).toBe(url);
          expect(c.detail).toHaveProperty('reason');
          expect(c.detail.reason).toBe(out.note ?? out.say ?? '');
        },
      ),
      opts,
    );
  });

  it('blockerClaimed logs type and visibility facts as blocker-claim', async () => {
    // **Validates: Requirements 8.2**
    await fc.assert(
      fc.asyncProperty(idText, blockerType, idText, facts, async (nodeId, type, ref, f) => {
        const { trace, calls } = fakeTrace();
        await createDecisionLogger(trace).blockerClaimed(nodeId, { type, evidenceRef: ref }, f);
        expect(calls).toHaveLength(1);
        const c = calls[0]!;
        expect(c.kind).toBe('blocker-claim');
        expect(c.detail.nodeId).toBe(nodeId);
        expect(c.detail.type).toBe(type);
        expect(c.detail.facts).toEqual(f);
      }),
      opts,
    );
  });

  it('verificationCompleted logs verdict, reason and type as verification', async () => {
    // **Validates: Requirements 8.3**
    await fc.assert(
      fc.asyncProperty(idText, verifierResult, async (nodeId, result) => {
        const { trace, calls } = fakeTrace();
        await createDecisionLogger(trace).verificationCompleted(nodeId, result);
        expect(calls).toHaveLength(1);
        const c = calls[0]!;
        expect(c.kind).toBe('verification');
        expect(c.detail.nodeId).toBe(nodeId);
        expect(c.detail.verdict).toBe(result.verdict);
        expect(c.detail.reason).toBe(result.reason);
        expect(c.detail.type).toBe(result.type);
      }),
      opts,
    );
  });

  it('handoffRequested logs the verified blocker and message as handoff', async () => {
    // **Validates: Requirements 8.4**
    await fc.assert(
      fc.asyncProperty(idText, blockerType, text, async (nodeId, verified, chatText) => {
        const { trace, calls } = fakeTrace();
        await createDecisionLogger(trace).handoffRequested(nodeId, verified, chatText);
        expect(calls).toHaveLength(1);
        const c = calls[0]!;
        expect(c.kind).toBe('handoff');
        expect(c.detail.nodeId).toBe(nodeId);
        expect(c.detail.verifiedBlocker).toBe(verified);
        expect(c.detail.message).toBe(chatText);
      }),
      opts,
    );
  });

  it('ladderAdvanced logs the new step as ladder-advance', async () => {
    // **Validates: Requirements 8.5**
    await fc.assert(
      fc.asyncProperty(
        idText,
        ladderStep,
        ladderStep,
        fc.constantFrom('repeatedSignature' as const, 'noProgress' as const, 'exhausted' as const),
        async (nodeId, from, to, cause) => {
          const { trace, calls } = fakeTrace();
          await createDecisionLogger(trace).ladderAdvanced(nodeId, from, to, cause);
          expect(calls).toHaveLength(1);
          const c = calls[0]!;
          expect(c.kind).toBe('ladder-advance');
          expect(c.detail.nodeId).toBe(nodeId);
          expect(c.detail.step).toBe(to);
          expect(c.detail.toStep).toBe(to);
        },
      ),
      opts,
    );
  });
});
