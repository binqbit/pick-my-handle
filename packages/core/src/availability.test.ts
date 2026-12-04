import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { resolveAvailability, withTimeout, type ServiceProvider } from './availability.js';
import type { AvailabilityState, ServiceDescriptor } from './types.js';

const ALL_STATES: readonly AvailabilityState[] = ['available', 'taken', 'invalid', 'unverified'];

function svc(overrides: Partial<ServiceDescriptor> = {}): ServiceDescriptor {
  return {
    id: 'demo',
    displayName: 'Demo',
    tier: 'mandatory',
    capability: 'api',
    mode: 'test',
    ...overrides,
  };
}

/** A provider whose behavior is driven by a scripted raw outcome. */
type Outcome =
  | { tag: 'available' }
  | { tag: 'taken' }
  | { tag: 'invalid' }
  | { tag: 'unverified' }
  | { tag: 'throw' }
  | { tag: 'timeout' };

function providerFor(outcome: Outcome): ServiceProvider {
  return {
    checkAvailability: async () => {
      switch (outcome.tag) {
        case 'available':
          return { kind: 'available' };
        case 'taken':
          return { kind: 'taken' };
        case 'invalid':
          return { kind: 'invalid', reason: 'scripted invalid' };
        case 'unverified':
          return { kind: 'unverified', reason: 'scripted ambiguous' };
        case 'throw':
          throw new Error('scripted provider failure');
        case 'timeout':
          // Never settles within the window -> withTimeout rejects.
          await new Promise(() => {});
          return { kind: 'available' };
      }
    },
  };
}

const outcomeArb: fc.Arbitrary<Outcome> = fc.constantFrom<Outcome>(
  { tag: 'available' },
  { tag: 'taken' },
  { tag: 'invalid' },
  { tag: 'unverified' },
  { tag: 'throw' },
  { tag: 'timeout' },
);

describe('resolveAvailability — Property 1: no error/timeout/ambiguous maps to available', () => {
  it("errors, timeouts, and ambiguous responses never produce 'available'", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Outcome>({ tag: 'throw' }, { tag: 'timeout' }, { tag: 'unverified' }),
        fc.string({ minLength: 1 }),
        async (outcome, name) => {
          // Small timeout so the "timeout" outcome resolves quickly under test.
          const r = await resolveAvailability(name, svc(), providerFor(outcome), 20);
          expect(r.state).toBe('unverified');
          expect(r.state).not.toBe('available');
          expect(r.reason).toBeTruthy();
        },
      ),
    );
  });
});

describe('resolveAvailability — Property 7: four-state totality', () => {
  it('every result is exactly one of the four states', async () => {
    await fc.assert(
      fc.asyncProperty(outcomeArb, fc.string({ minLength: 1 }), async (outcome, name) => {
        // Small timeout so the "timeout" outcome resolves quickly under test.
        const r = await resolveAvailability(name, svc(), providerFor(outcome), 20);
        expect(ALL_STATES).toContain(r.state);
      }),
    );
  });
});

describe('resolveAvailability — naming rules and sources', () => {
  it('a rule violation yields invalid with a reason, without calling the provider', async () => {
    let called = false;
    const provider: ServiceProvider = {
      checkAvailability: async () => {
        called = true;
        return { kind: 'available' };
      },
    };
    const descriptor = svc({
      namingRules: [
        {
          id: 'no-spaces',
          description: 'Handle must not contain spaces.',
          test: (n) => !/\s/.test(n),
        },
      ],
    });
    const r = await resolveAvailability('has space', descriptor, provider);
    expect(r.state).toBe('invalid');
    expect(r.reason).toBe('Handle must not contain spaces.');
    expect(called).toBe(false);
  });

  it('test-mode services are sourced as test; api live services as platform/api', async () => {
    const test = await resolveAvailability(
      'ok',
      svc({ mode: 'test' }),
      providerFor({ tag: 'available' }),
    );
    expect(test.source).toEqual({ kind: 'test' });

    const live = await resolveAvailability(
      'ok',
      svc({ mode: 'live', capability: 'api' }),
      providerFor({ tag: 'available' }),
    );
    expect(live.source).toEqual({ kind: 'platform', via: 'api' });
  });
});

describe('withTimeout', () => {
  it('resolves when the promise settles in time', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000)).resolves.toBe(42);
  });

  it('rejects when the promise exceeds the window', async () => {
    await expect(withTimeout(new Promise(() => {}), 10)).rejects.toThrow(/timed out/);
  });
});
