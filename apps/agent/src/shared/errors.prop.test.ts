import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { errorMessage } from './errors.js';

class CustomError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomError';
  }
}

const errorArb = fc.oneof(
  fc.string().map((m) => new Error(m)),
  fc.string().map((m) => new TypeError(m)),
  fc.string().map((m) => new RangeError(m)),
  fc.string().map((m) => new CustomError(m)),
);

// Ключі з префіксом, щоб згенерований об'єкт ніколи не перекривав `toString`/`valueOf`
// (інакше `String(obj)` кидає TypeError). Об'єкти з null-прототипом і з нефункціональним
// `toString` теж кидають у оригінальному виразі `e instanceof Error ? e.message : String(e)`,
// тому вони свідомо виключені з генератора: це поведінка оригіналу, а не дефект `errorMessage`.
const safeKey = fc.string().map((k) => `k_${k}`);
const objectArb = fc.dictionary(
  safeKey,
  fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null)),
);
const arrayArb = fc.array(
  fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null), fc.constant(undefined)),
);

const anyValueArb: fc.Arbitrary<unknown> = fc.oneof(
  errorArb,
  fc.string(),
  fc.double({ noNaN: false }),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.constant(undefined),
  objectArb,
  arrayArb,
);

const original = (e: unknown): string => (e instanceof Error ? e.message : String(e));

describe('errorMessage (property)', () => {
  // Feature: code-cleanup-and-bugfix, Property 1: errorMessage еквівалентна наявному шаблону перетворення помилки
  // **Validates: Requirements 4.4, 12.1, 12.4**
  it('дорівнює оригінальному виразу і завжди повертає рядок', () => {
    fc.assert(
      fc.property(anyValueArb, (e) => {
        const result = errorMessage(e);
        expect(typeof result).toBe('string');
        expect(result).toBe(original(e));
        if (e instanceof Error) expect(result).toBe(e.message);
      }),
      { numRuns: 200 },
    );
  });
});
