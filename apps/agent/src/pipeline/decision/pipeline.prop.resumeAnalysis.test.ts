import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FormActionCmd } from '../../sandbox/browserSandbox.js';
import type { DriveExtra } from './pipeline.js';
import {
  CAPTCHA_CHALLENGE_SRC,
  DRIVE_EXTRA,
  brandProfile,
  buttonItem,
  fakeSandbox,
  inputItem,
  makeAgent,
  rawIframe,
  scriptedLlm,
  type PlannerStep,
} from './pipeline.testkit.js';

/**
 * **Feature: agent-decision-rework, Property 14: Resume always re-runs Environment Analysis before the next decision**
 *
 * **Validates: Requirements 5.7, 5.8**
 */

const actionArb: fc.Arbitrary<FormActionCmd> = fc.oneof(
  fc.record({ kind: fc.constant('scroll' as const), dy: fc.integer({ min: -600, max: 600 }) }),
  fc.record({ kind: fc.constant('click' as const), ref: fc.constantFrom('pmh1', 'pmh2') }),
  fc.record({
    kind: fc.constant('fill' as const),
    ref: fc.constant('pmh1'),
    value: fc.string({ maxLength: 10 }),
  }),
);

const stepArb = fc.record(
  {
    actions: fc.array(actionArb, { maxLength: 3 }),
    done: fc.boolean(),
    note: fc.string({ maxLength: 20 }),
  },
  { requiredKeys: ['actions'] },
);

const scriptArb = fc.array(stepArb, { minLength: 1, maxLength: 8 });

const resumeFromArb = fc.option(
  fc.record({
    blockerType: fc.constantFrom('captcha', 'code', 'deviceVerification', 'payment'),
    evidenceRef: fc.constantFrom('pmh-blk-0', 'pmh-blk-1'),
  }),
  { nil: undefined },
);

// "I did it" vs "You decide": same entry, differing hint / goal / extras.
const extraArb: fc.Arbitrary<DriveExtra> = fc
  .record({
    hint: fc.option(fc.string({ maxLength: 40 }), { nil: undefined }),
    goal: fc.option(fc.constantFrom('login' as const, 'register' as const), { nil: undefined }),
    resumeFrom: resumeFromArb,
    nodeId: fc.option(fc.string({ minLength: 1, maxLength: 8 }), { nil: undefined }),
  })
  .map((o) => {
    const extra: DriveExtra = { ...DRIVE_EXTRA, resuming: true };
    if (o.hint !== undefined) extra.hint = o.hint;
    if (o.goal !== undefined) extra.goal = o.goal;
    if (o.resumeFrom !== undefined) extra.resumeFrom = o.resumeFrom as DriveExtra['resumeFrom'];
    if (o.nodeId !== undefined) extra.nodeId = o.nodeId;
    return extra;
  });

describe('Property 14: resume re-runs analysis before the next decision', () => {
  it('analysis (describeInteractables + collector) precedes every planner call after a resume', async () => {
    await fc.assert(
      fc.asyncProperty(
        scriptArb,
        extraArb,
        fc.boolean(),
        fc.integer({ min: 1, max: 8 }),
        async (script, extra, withBlocker, maxTurns) => {
          const events: string[] = [];
          const fake = fakeSandbox({
            interactables: [
              inputItem('pmh1', 'Email', { inputType: 'email' }),
              buttonItem('pmh2', 'Continue'),
            ],
            raw: withBlocker ? [rawIframe('pmh-blk-0', CAPTCHA_CHALLENGE_SRC)] : [],
          });

          // Record analysis calls in a shared, ordered event log.
          const sb = fake.sandbox as unknown as {
            describeInteractables: () => Promise<unknown>;
            getPage: () => { evaluate: (...a: unknown[]) => Promise<unknown> };
          };
          const origDescribe = sb.describeInteractables.bind(sb);
          sb.describeInteractables = async () => {
            events.push('describe');
            return origDescribe();
          };
          const origGetPage = sb.getPage.bind(sb);
          sb.getPage = () => {
            const page = origGetPage();
            const origEval = page.evaluate.bind(page);
            return {
              ...page,
              evaluate: async (...a: unknown[]) => {
                events.push('collect');
                return origEval(...a);
              },
            };
          };

          const llm = scriptedLlm({
            planner: (call) => {
              events.push('planner');
              return script[Math.min(call.index, script.length - 1)] as PlannerStep;
            },
          });
          const { agent } = makeAgent({ llm });
          await agent.drive(fake.sandbox, brandProfile(), extra, maxTurns);

          const firstPlanner = events.indexOf('planner');
          expect(firstPlanner).toBeGreaterThan(-1);
          const before = events.slice(0, firstPlanner);
          expect(before).toContain('describe');
          expect(before).toContain('collect');

          // Every planner call is preceded by a fresh analysis.
          let describes = 0;
          let collects = 0;
          let planners = 0;
          for (const e of events) {
            if (e === 'describe') describes++;
            else if (e === 'collect') collects++;
            else {
              planners++;
              expect(describes).toBeGreaterThanOrEqual(planners);
              expect(collects).toBeGreaterThanOrEqual(planners);
            }
          }
          expect(describes).toBeGreaterThanOrEqual(llm.plannerCount);
          expect(collects).toBeGreaterThanOrEqual(llm.plannerCount);
        },
      ),
      { numRuns: 100 },
    );
  });
});
