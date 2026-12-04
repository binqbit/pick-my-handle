import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { brandProfile, buttonItem, fakeSandbox, inputItem, makeAgent } from './pipeline.testkit.js';

/**
 * **Feature: agent-decision-rework, Property 12: Credentials request emitted exactly when login needs are unmet**
 *
 * **Validates: Requirements 5.2**
 */

const serviceArb = fc.string({ minLength: 1, maxLength: 16 }).filter((s) => s.trim().length > 0);
const identArb = fc.string({ minLength: 1, maxLength: 20 });
const passwordArb = fc.string({ minLength: 1, maxLength: 20 });
const maybeIdentArb = fc.option(identArb, { nil: undefined });

function build() {
  return fakeSandbox({
    interactables: [
      inputItem('pmh1', 'Email', { inputType: 'email' }),
      buttonItem('pmh2', 'Continue'),
    ],
  });
}

describe('Property 12: credentials request iff login needs are unmet', () => {
  it('login without username/email or with an empty password -> credentialsRequest, no actions, no planner call', async () => {
    const unmetArb = fc.oneof(
      // no identity at all, any password (incl. empty)
      fc.record({
        username: fc.constantFrom(undefined, ''),
        email: fc.constantFrom(undefined, ''),
        password: fc.oneof(fc.constant(''), passwordArb),
      }),
      // identity present, empty password
      fc.record({ username: maybeIdentArb, email: identArb, password: fc.constant('') }),
      fc.record({ username: identArb, email: maybeIdentArb, password: fc.constant('') }),
    );
    await fc.assert(
      fc.asyncProperty(serviceArb, unmetArb, async (serviceName, creds) => {
        const fake = build();
        const { agent, llm } = makeAgent({});
        const outcome = await agent.drive(fake.sandbox, brandProfile(), {
          goal: 'login',
          serviceName,
          password: creds.password,
          ...(creds.username !== undefined ? { username: creds.username } : {}),
          ...(creds.email !== undefined ? { email: creds.email } : {}),
        });

        expect(outcome.status).toBe('credentialsRequest');
        if (outcome.status === 'credentialsRequest') {
          expect(outcome.message.chatText).toContain(serviceName);
        }
        expect(fake.actions).toEqual([]);
        expect(llm.plannerCount).toBe(0);
      }),
      { numRuns: 100 },
    );
  });

  it('login with identity and password does not return credentialsRequest unless the planner emits one', async () => {
    const metArb = fc
      .record({ username: maybeIdentArb, email: maybeIdentArb, password: passwordArb })
      .filter((c) => !!(c.username || c.email));
    await fc.assert(
      fc.asyncProperty(serviceArb, metArb, async (serviceName, creds) => {
        const fake = build();
        const { agent, llm } = makeAgent({ planner: [{ actions: [], done: true }] });
        const outcome = await agent.drive(
          fake.sandbox,
          brandProfile(),
          {
            goal: 'login',
            serviceName,
            password: creds.password,
            ...(creds.username ? { username: creds.username } : {}),
            ...(creds.email ? { email: creds.email } : {}),
          },
          3,
        );

        expect(outcome.status).not.toBe('credentialsRequest');
        expect(llm.plannerCount).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  });

  it('login with credentials returns credentialsRequest when the planner emits one', async () => {
    await fc.assert(
      fc.asyncProperty(serviceArb, identArb, passwordArb, async (serviceName, email, password) => {
        const fake = build();
        const { agent } = makeAgent({
          planner: [{ actions: [], credentialsRequest: { service: serviceName } }],
        });
        const outcome = await agent.drive(
          fake.sandbox,
          brandProfile(),
          { goal: 'login', serviceName, email, password },
          3,
        );
        expect(outcome.status).toBe('credentialsRequest');
      }),
      { numRuns: 100 },
    );
  });

  it('register without a planner credentialsRequest never returns credentialsRequest', async () => {
    await fc.assert(
      fc.asyncProperty(
        serviceArb,
        maybeIdentArb,
        maybeIdentArb,
        fc.oneof(fc.constant(''), passwordArb),
        async (serviceName, username, email, password) => {
          const fake = build();
          const { agent } = makeAgent({ planner: [{ actions: [], done: true }] });
          const outcome = await agent.drive(
            fake.sandbox,
            brandProfile(),
            {
              goal: 'register',
              serviceName,
              password,
              ...(username !== undefined ? { username } : {}),
              ...(email !== undefined ? { email } : {}),
            },
            3,
          );
          expect(outcome.status).not.toBe('credentialsRequest');
        },
      ),
      { numRuns: 100 },
    );
  });
});
