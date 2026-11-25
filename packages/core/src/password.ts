/**
 * Strong random password generator. The agent creates one per account during
 * registration (the user does not pre-enter passwords). Generated credentials
 * are surfaced for export (login + password / password-manager reference).
 */

const LOWER = "abcdefghijkmnpqrstuvwxyz"; // no l/o to avoid confusion
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // no I/O
const DIGITS = "23456789"; // no 0/1
const SYMBOLS = "!@#$%^&*-_=+?";

/** Cryptographically-random int in [0, max). */
function randInt(max: number): number {
  const g = globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } };
  if (g.crypto?.getRandomValues) {
    const buf = new Uint32Array(1);
    g.crypto.getRandomValues(buf);
    return (buf[0] ?? 0) % max;
  }
  return Math.floor(Math.random() * max);
}

function pick(set: string): string {
  return set[randInt(set.length)] ?? set[0]!;
}

function shuffle(chars: string[]): string[] {
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars;
}

/**
 * Generate a strong password: at least one of each class, no ambiguous chars.
 * @param length total length (default 20, min 12).
 */
export function generatePassword(length = 20): string {
  const len = Math.max(12, length);
  const required = [pick(LOWER), pick(UPPER), pick(DIGITS), pick(SYMBOLS)];
  const all = LOWER + UPPER + DIGITS + SYMBOLS;
  const rest = Array.from({ length: len - required.length }, () => pick(all));
  return shuffle([...required, ...rest]).join("");
}
