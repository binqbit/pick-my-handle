import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { REDACTED, redactLaunchArgs, redactScreenshot, redactText } from './redactor';

/**
 * Property 21: Redactor never leaks a secret and is always fail-closed.
 * **Validates: Requirements 11.9, 11.10, 14.3, 14.4, 14.5, 14.6**
 */

// Secret values start with "Zq" so they can never appear in the lowercase-only filler.
const secretToken = fc.stringMatching(/^[A-Za-z0-9]{8,24}$/).map((s) => `Zq${s}`);
const otpCode = fc.stringMatching(/^[0-9]{4,10}$/);

// Filler: lowercase letters and spaces only (no digits, no uppercase), so it cannot contain a secret.
const filler = fc.stringMatching(/^[a-z ]{0,30}$/);

type Embedded = { line: string; secret: string };

const embeddedSecret: fc.Arbitrary<Embedded> = fc.oneof(
  secretToken.map((s) => ({ line: `Cookie: sid=${s}; theme=dark`, secret: s })),
  secretToken.map((s) => ({ line: `set-cookie: token=${s}; Path=/; HttpOnly`, secret: s })),
  secretToken.map((s) => ({ line: `{"password":"${s}","user":"bob"}`, secret: s })),
  secretToken.map((s) => ({ line: `login?user=bob&password=${s}&next=home`, secret: s })),
  secretToken.map((s) => ({ line: `passwd: ${s}`, secret: s })),
  secretToken.map((s) => ({ line: `Authorization: Bearer ${s}`, secret: s })),
  secretToken.map((s) => ({ line: `authorization=Basic ${s}`, secret: s })),
  secretToken.map((s) => ({ line: `Proxy-Authorization: Basic ${s}`, secret: s })),
  secretToken.map((s) => ({ line: `proxy http://user:${s}@proxy.example:8080`, secret: s })),
  otpCode.map((c) => ({ line: `otp: ${c}`, secret: c })),
  otpCode.map((c) => ({ line: `Your verification code is ${c}`, secret: c })),
  otpCode.map((c) => ({ line: `{"security_code":"${c}"}`, secret: c })),
);

/** Text with secrets inserted at arbitrary positions among filler lines. */
const textWithSecrets = fc
  .array(fc.tuple(filler, embeddedSecret, filler), { minLength: 1, maxLength: 6 })
  .map((parts) => ({
    text: parts.map(([a, e, b]) => [a, e.line, b].join('\n')).join('\n'),
    secrets: parts.map(([, e]) => e.secret),
  }));

describe('Property 21: Redactor never leaks a secret and is fail-closed', () => {
  it('redactText removes every embedded secret and is idempotent', () => {
    // Feature: browser-session-reliability, Property 21: Redactor never leaks a secret and is fail-closed
    fc.assert(
      fc.property(textWithSecrets, ({ text, secrets }) => {
        const r = redactText(text);
        expect(r.ok).toBe(true);
        for (const s of secrets) expect(r.value).not.toContain(s);
        expect(r.value).toContain(REDACTED);
        const again = redactText(r.value);
        expect(again.ok).toBe(true);
        expect(again.value).toBe(r.value);
      }),
      { numRuns: 100 },
    );
  });

  it('redactText is idempotent on arbitrary text', () => {
    // Feature: browser-session-reliability, Property 21: Redactor never leaks a secret and is fail-closed
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (text) => {
        const once = redactText(text);
        expect(once.ok).toBe(true);
        expect(redactText(once.value).value).toBe(once.value);
      }),
      { numRuns: 100 },
    );
  });

  it('redactLaunchArgs masks secret values but keeps argument names', () => {
    // Feature: browser-session-reliability, Property 21: Redactor never leaks a secret and is fail-closed
    const secretFlag = fc.constantFrom(
      '--proxy-server',
      '--proxy-password',
      '--password',
      '--api-key',
      '--auth-token',
    );
    const plainArgs = fc.array(fc.constantFrom('--no-first-run', '--disable-gpu', '--lang=en-US'), {
      maxLength: 4,
    });
    fc.assert(
      fc.property(
        plainArgs,
        fc.array(fc.tuple(secretFlag, secretToken, fc.boolean()), { minLength: 1, maxLength: 4 }),
        plainArgs,
        (before, secrets, after) => {
          const secretArgs = secrets.flatMap(([flag, s, inline]) =>
            flag === '--proxy-server'
              ? inline
                ? [`${flag}=http://user:${s}@proxy.example:8080`]
                : [flag, `http://user:${s}@proxy.example:8080`]
              : inline
                ? [`${flag}=${s}`]
                : [flag, s],
          );
          const args = [...before, ...secretArgs, ...after];
          const r = redactLaunchArgs(args);
          expect(r.ok).toBe(true);
          const joined = r.value.join(' ');
          for (const [flag, s] of secrets) {
            expect(joined).not.toContain(s);
            expect(r.value.some((a) => a === flag || a.startsWith(`${flag}=`))).toBe(true);
          }
          for (const a of [...before, ...after]) expect(r.value).toContain(a);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('fail-closed: invalid input yields ok:false and never returns the original', async () => {
    // Feature: browser-session-reliability, Property 21: Redactor never leaks a secret and is fail-closed
    const badValue = fc.oneof(
      fc.integer(),
      fc.constant(null),
      fc.constant(undefined),
      fc.object(),
      fc.array(fc.string()),
    );
    await fc.assert(
      fc.asyncProperty(badValue, secretToken, async (bad, secret) => {
        const t = redactText(bad as unknown as string);
        expect(t.ok).toBe(false);
        expect(t.value).toBe('');

        const a = redactLaunchArgs([
          '--disable-gpu',
          `--password=${secret}`,
          bad as unknown as string,
        ]);
        expect(a.ok).toBe(false);
        expect(a.value).toEqual([]);

        const s = await redactScreenshot(bad as unknown as Buffer);
        expect(s.ok).toBe(false);
        expect(s.value).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('redactScreenshot returns a copy on success and null on empty input', async () => {
    // Feature: browser-session-reliability, Property 21: Redactor never leaks a secret and is fail-closed
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ minLength: 0, maxLength: 256 }), async (bytes) => {
        const png = Buffer.from(bytes);
        const r = await redactScreenshot(png);
        if (png.length === 0) {
          expect(r.ok).toBe(false);
          expect(r.value).toBeNull();
        } else {
          expect(r.ok).toBe(true);
          expect(r.value).not.toBe(png);
          expect(r.value?.equals(png)).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });
});
