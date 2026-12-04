import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createDecisionLogger, redactSecrets } from './decisionLog.js';
import type { TraceLogger } from '../../debug/trace.js';
import type { PlannerOutput } from './types.js';

const alnum = (min: number, max: number) =>
  fc.stringMatching(new RegExp(`^[A-Za-z0-9]{${min},${max}}$`));

const SECRET_RE = /SECRETVAL_[A-Za-z0-9]{12,}/g;
const IMAGE_RE = /IMGB64[A-Za-z0-9+/]{24,}/g;
const PLAIN_RE = /plain_[A-Za-z0-9]{4,}/g;

const secretKey = fc
  .tuple(
    fc.constantFrom(
      'apiKey',
      'password',
      'openAiApiKey',
      'token',
      'secret',
      'userPassword',
      'clientSecret',
    ),
    fc.boolean(),
  )
  .chain(([k, upper]) =>
    fc.constantFrom(
      k,
      k.toLowerCase(),
      k.toUpperCase(),
      upper ? k : k[0]!.toUpperCase() + k.slice(1),
    ),
  );

const plainKey = alnum(1, 8)
  .map((s) => `f_${s}`)
  .filter((k) => !/password|apikey|secret|^token$/i.test(k));

const secretValue = alnum(12, 24).map((s) => `SECRETVAL_${s}`);
const plainValue = alnum(4, 12).map((s) => `plain_${s}`);
const imageValue = alnum(24, 60).map((s) => `data:image/jpeg;base64,IMGB64${s}`);

const secretEntry = fc.tuple(
  secretKey,
  fc.oneof(
    secretValue,
    secretValue.map((s) => ({ nested: s })),
    secretValue.map((s) => [s]),
  ),
);

const tree: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
  node: fc.oneof(
    { depthSize: 'small', maxDepth: 4 },
    plainValue,
    imageValue,
    fc.integer(),
    fc.array(tie('node'), { maxLength: 3 }),
    fc
      .tuple(
        fc.array(fc.tuple(plainKey, tie('node')), { maxLength: 3 }),
        fc.array(secretEntry, { maxLength: 2 }),
      )
      .map(([plain, secrets]) => Object.fromEntries([...plain, ...secrets])),
  ),
})).node;

// Always contains at least one secret entry and one image at the top.
const input = fc
  .tuple(tree, fc.array(secretEntry, { minLength: 1, maxLength: 3 }), imageValue, plainValue)
  .map(([t, secrets, img, plain]) => ({
    tree: t,
    shot: img,
    label: plain,
    ...Object.fromEntries(secrets),
  }));

function collect(json: string, re: RegExp): string[] {
  return [...new Set(json.match(re) ?? [])];
}

function fakeTrace() {
  const calls: Array<{ kind: string; message: string; opts: unknown }> = [];
  const trace = {
    log: async (kind: string, message: string, opts: unknown) => {
      calls.push({ kind, message, opts });
    },
  } as unknown as TraceLogger;
  return { trace, calls };
}

describe('decisionLog redaction properties', () => {
  it('**Feature: agent-decision-rework, Property 20: Decision_Log never contains keys, credentials, or raw image bytes** (redactSecrets)', () => {
    // **Validates: Requirements 8.7**
    fc.assert(
      fc.property(input, (obj) => {
        const before = JSON.stringify(obj);
        const secrets = collect(before, SECRET_RE);
        const payloads = collect(before, IMAGE_RE);
        const plains = collect(before, PLAIN_RE);
        expect(secrets.length).toBeGreaterThan(0);
        expect(payloads.length).toBeGreaterThan(0);

        const out = JSON.stringify(redactSecrets(obj));
        for (const s of secrets) expect(out).not.toContain(s);
        for (const p of payloads) expect(out).not.toContain(p);
        expect(out).not.toContain('data:image');
        for (const p of plains) expect(out).toContain(p);
        expect(out).toContain('[redacted]');
        // input not mutated
        expect(JSON.stringify(obj)).toBe(before);
      }),
      { numRuns: 200 },
    );
  });

  it('**Feature: agent-decision-rework, Property 20: Decision_Log never contains keys, credentials, or raw image bytes** (logger)', async () => {
    // **Validates: Requirements 8.7**
    await fc.assert(
      fc.asyncProperty(
        secretValue,
        secretValue,
        imageValue,
        plainValue,
        async (pw, key, img, plain) => {
          const { trace, calls } = fakeTrace();
          const log = createDecisionLogger(trace);
          const facts = { username: plain, password: pw, openAiApiKey: key, shot: img };
          const out: PlannerOutput = {
            actions: [],
            note: plain,
            blockerClaim: { type: 'captcha', evidenceRef: 'r1' },
            // extra field a careless caller might attach; must never leak even if logged
            ...({ facts } as object),
          } as PlannerOutput;

          await log.plannerDecision(1, 'n1', out, 'primary' as never, 'https://example.com');
          await log.blockerClaimed('n1', { type: 'captcha', evidenceRef: 'r1' }, facts);

          expect(calls.length).toBe(2);
          const dump = JSON.stringify(calls);
          expect(dump).not.toContain(pw);
          expect(dump).not.toContain(key);
          expect(dump).not.toContain(img.slice(img.indexOf(',') + 1));
          expect(dump).toContain(plain);
        },
      ),
      { numRuns: 100 },
    );
  });
});
