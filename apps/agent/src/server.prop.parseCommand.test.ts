import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { parseCommand } from './server.js';

// Feature: code-cleanup-and-bugfix, Property 3: parseCommand ніколи не кидає виняток і повертає null для невалідного JSON, обрізаного JSON, JSON-примітивів/масивів, об'єктів без `type` або з нерядковим `type`, та нерядкового входу
// **Validates: Requirements 5.5**
// Unknown string `type` values are intentionally out of scope: parseCommand does not
// reject them, the message handler's switch ignores them.

const nonStringType = fc.oneof(
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.integer(), { maxLength: 3 }),
  fc.dictionary(fc.string(), fc.integer(), { maxKeys: 3 }),
);

const primitives = fc.oneof(
  fc.integer(),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.string(),
  fc.boolean(),
  fc.constant(null),
);

/** Valid JSON that is not a command object with a string `type`. */
const jsonNotCommand = fc.oneof(
  primitives.map((v) => JSON.stringify(v)),
  fc
    .array(fc.anything({ withNullPrototype: false }), { maxLength: 5 })
    .map((v) => JSON.stringify(v)),
  // object without `type`
  fc
    .dictionary(
      fc.string().filter((k) => k !== 'type' && k !== '__proto__'),
      fc.jsonValue(),
      { maxKeys: 4 },
    )
    .map((o) => JSON.stringify(o)),
  // object with non-string `type`
  fc.tuple(nonStringType, fc.string()).map(([t, extra]) => JSON.stringify({ type: t, extra })),
);

/** Truncated JSON object: cut a valid serialization short, so it cannot parse. */
const truncatedJson = fc
  .tuple(fc.jsonValue(), fc.nat(1000))
  .map(([v, cut]) => {
    const text = JSON.stringify({ type: 'x', v });
    return text.slice(0, Math.min(cut, text.length - 1));
  })
  .filter((text) => {
    try {
      JSON.parse(text);
      return false;
    } catch {
      return true;
    }
  });

/** Arbitrary strings that are not valid JSON. */
const garbage = fc.string().filter((text) => {
  try {
    JSON.parse(text);
    return false;
  } catch {
    return true;
  }
});

describe('parseCommand (Property 3)', () => {
  it('never throws and returns null for non-JSON strings and truncated JSON', () => {
    fc.assert(
      fc.property(fc.oneof(garbage, truncatedJson), (text) => {
        expect(parseCommand(text)).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('never throws and returns null for valid JSON that is not a command object', () => {
    fc.assert(
      fc.property(jsonNotCommand, (text) => {
        expect(parseCommand(text)).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('returns null for non-string input', () => {
    fc.assert(
      fc.property(fc.anything(), (data) => {
        expect(parseCommand(data)).toBeNull();
      }),
      { numRuns: 100 },
    );
  });
});
