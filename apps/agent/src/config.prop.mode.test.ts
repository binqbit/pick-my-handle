/**
 * Property 1: AGENT_MODE resolution is total and correctly partitioned.
 *
 * **Validates: Requirements 2.1, 2.5**
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveAgentMode } from './config.js';

const VALID = ['mock', 'playwright', 'debug'];
const CORPUS = ['', '   ', '\t', 'mock', 'playwright', 'debug', 'Playwright', 'playwright '];

const rawArb = fc.oneof(fc.constantFrom(...CORPUS), fc.string(), fc.stringMatching(/^[ \t\n]*$/));

function check(raw: string): void {
  const { mode, warning } = resolveAgentMode(raw);
  expect(VALID).toContain(mode);
  const isValid = VALID.includes(raw);
  const isBlank = raw.trim() === '';
  if (isValid) {
    expect(mode).toBe(raw);
  } else {
    expect(mode).toBe('playwright');
  }
  if (!isValid && !isBlank) {
    expect(warning).not.toBeNull();
    expect(warning).toContain(raw);
    expect(warning).toContain('playwright');
  } else {
    expect(warning).toBeNull();
  }
}

describe('Property 1: resolveAgentMode', () => {
  it('is total and correctly partitioned for arbitrary strings', () => {
    fc.assert(fc.property(rawArb, check), { numRuns: 200 });
  });

  it.each(CORPUS)('boundary corpus value %j', (raw) => {
    check(raw);
  });

  it('treats undefined as playwright without a warning', () => {
    expect(resolveAgentMode(undefined)).toEqual({ mode: 'playwright', warning: null });
  });
});
