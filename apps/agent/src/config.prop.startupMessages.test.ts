import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  formatMissingKeyMessage,
  formatStartupSummary,
  isKeyMissing,
  type AgentMode,
} from './config.js';

const NUM_RUNS = 100;

const modeArb = fc.constantFrom<AgentMode>('mock', 'playwright', 'debug');

// Key states: present, empty, whitespace-only, unset (undefined/null).
const keyArb: fc.Arbitrary<string | null | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(''),
  fc.stringMatching(/^[ \t\r\n]{1,5}$/),
  fc.string({ minLength: 1 }),
  fc.string({ minLength: 1 }).map((s) => `  ${s}  `),
);

const envPathArb: fc.Arbitrary<string | null> = fc.oneof(
  fc.constant(null),
  fc.string({ minLength: 1 }),
  fc.webPath().map((p) => `/home/user/project${p}/.env`),
);

describe('config startup messages (property-based)', () => {
  /**
   * Feature: repo-quickstart-docs, Property 2: Missing-key stderr message presence matches mode and key state exactly
   * **Validates: Requirements 3.1, 3.5, 1.9**
   */
  it('Property 2: missing-key message is non-null iff mode is playwright and key is missing', () => {
    fc.assert(
      fc.property(modeArb, keyArb, envPathArb, (mode, key, envFilePath) => {
        const keyMissing = isKeyMissing(key);
        const msg = formatMissingKeyMessage({ mode, keyMissing, envFilePath });
        if (mode === 'playwright' && keyMissing) {
          expect(msg).not.toBeNull();
          expect(msg).toContain('OPENAI_API_KEY');
          if (envFilePath === null) {
            expect(msg!.toLowerCase()).toContain('no .env file was found');
          } else {
            expect(msg).toContain(envFilePath);
          }
        } else {
          expect(msg).toBeNull();
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * Feature: repo-quickstart-docs, Property 3: Startup summary line always contains the four required tokens and is a single line
   * **Validates: Requirements 3.3**
   */
  it('Property 3: startup summary is a single line with mode, host, port and key presence', () => {
    fc.assert(
      fc.property(
        modeArb,
        fc.string({ minLength: 1 }).filter((s) => !/[\r\n]/.test(s)),
        fc.integer({ min: 0, max: 65535 }),
        fc.boolean(),
        (mode, host, port, openAiKeyPresent) => {
          const line = formatStartupSummary({ mode, host, port, openAiKeyPresent });
          expect(line).not.toContain('\n');
          expect(line).toContain(mode);
          expect(line).toContain(host);
          expect(line).toContain(String(port));
          expect(line).toContain(
            openAiKeyPresent ? 'OpenAI_API_Key: present' : 'OpenAI_API_Key: absent',
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * Feature: repo-quickstart-docs, Property 4: Startup message builders never leak the API key
   * **Validates: Requirements 3.4**
   */
  it('Property 4: outputs never contain the secret or any >3-char substring of it', () => {
    // Secrets use a symbol alphabet that the fixed message text and the
    // lowercase host/path generators below cannot produce by accident.
    const secretArb = fc.stringMatching(/^[#%&*+~^QXZ]{4,40}$/);
    const hostArb = fc.stringMatching(/^[a-z0-9.-]{1,20}$/);
    const pathArb = fc.oneof(fc.constant(null), fc.stringMatching(/^\/[a-z0-9/_-]{0,30}\/\.env$/));
    fc.assert(
      fc.property(
        secretArb,
        modeArb,
        pathArb,
        hostArb,
        fc.integer({ min: 0, max: 65535 }),
        (secret, mode, envFilePath, host, port) => {
          const keyMissing = isKeyMissing(secret);
          const outputs = [
            formatStartupSummary({ mode, host, port, openAiKeyPresent: !keyMissing }),
            formatMissingKeyMessage({ mode, keyMissing: true, envFilePath }),
            formatMissingKeyMessage({ mode, keyMissing, envFilePath }),
          ].filter((o): o is string => o !== null);
          for (const out of outputs) {
            for (let len = 4; len <= secret.length; len++) {
              for (let i = 0; i + len <= secret.length; i++) {
                expect(out).not.toContain(secret.slice(i, i + len));
              }
            }
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
