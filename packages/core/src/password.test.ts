import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { generatePassword } from "./password.js";

describe("generatePassword", () => {
  it("honours the requested length with a floor of 12", () => {
    fc.assert(
      fc.property(fc.integer({ min: -5, max: 64 }), (len) => {
        const pw = generatePassword(len);
        expect(pw.length).toBe(Math.max(12, len));
      }),
    );
  });

  it("always contains at least one lower, upper, digit, and symbol", () => {
    fc.assert(
      fc.property(fc.integer({ min: 12, max: 48 }), (len) => {
        const pw = generatePassword(len);
        expect(/[a-z]/.test(pw)).toBe(true);
        expect(/[A-Z]/.test(pw)).toBe(true);
        expect(/[0-9]/.test(pw)).toBe(true);
        expect(/[!@#$%^&*\-_=+?]/.test(pw)).toBe(true);
      }),
    );
  });

  it("avoids ambiguous characters (0/1/l/o/I/O)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 12, max: 48 }), (len) => {
        const pw = generatePassword(len);
        expect(/[01loIO]/.test(pw)).toBe(false);
      }),
    );
  });

  it("produces distinct values across calls (effectively unique)", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(generatePassword(20));
    expect(seen.size).toBe(200);
  });
});
