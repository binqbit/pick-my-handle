import type { NavInfo } from '../../sandbox/types.js';
import { RATE_LIMIT_TEXT } from './analysis.js';
import type { RateLimitSignal } from './types.js';

/**
 * Rate_Limit_Signal detection and the backoff rule. Pure functions.
 *
 * A rate limit stops the node: the agent does not retry, wait it out or work
 * around it. The backoff only says when the user (or the next run) may try
 * again; nothing here schedules a retry.
 */

/** Backoff when neither a Retry-After header nor a visible delay is given. */
export const DEFAULT_BACKOFF_MS = 15 * 60_000;
export const MIN_BACKOFF_MS = 60_000;
export const MAX_BACKOFF_MS = 24 * 60 * 60_000;

/** Explicit refusal: the node is `failed`, not just `unverified`. */
export const REFUSAL_TEXT =
  /sign ?-?ups? (are|is) (currently )?(disabled|closed)|you (can't|can’t|cannot) (create|sign up|register)/i;

const TEXT_DELAY =
  /(?:try again|wait)(?: again)?(?: in)? (\d+) ?(seconds?|secs?|s\b|minutes?|mins?|m\b|hours?|hrs?|h\b)/i;

/**
 * Parse a Retry-After header value: delta-seconds or an HTTP-date. Returns ms
 * from `now` (0 for a date in the past) or null when missing or unparseable.
 */
export function parseRetryAfter(value: string | undefined, now: number): number | null {
  const v = (value ?? '').trim();
  if (!v) return null;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  // HTTP-date: must contain a letter (bare numbers are handled above).
  if (!/[a-z]/i.test(v)) return null;
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - now);
}

/** Delay stated in visible text ("Try again in 10 minutes"), in ms, or null. */
export function parseTextDelay(texts: readonly string[]): number | null {
  for (const t of texts) {
    const m = TEXT_DELAY.exec(t);
    if (!m) continue;
    const n = Number(m[1]);
    const unit = m[2]!.toLowerCase();
    const mult = unit.startsWith('h') ? 3_600_000 : unit.startsWith('m') ? 60_000 : 1000;
    return n * mult;
  }
  return null;
}

export function clampBackoff(ms: number): number {
  return Math.min(MAX_BACKOFF_MS, Math.max(MIN_BACKOFF_MS, ms));
}

/**
 * A Rate_Limit_Signal from the main-frame status (429) or visible rate-limit
 * wording. `texts` must be visible text only (never title or URL).
 */
export function detectRateLimit(input: {
  texts: readonly string[];
  nav: NavInfo;
  now: number;
}): RateLimitSignal | null {
  const { texts, nav, now } = input;
  const limitTexts = texts.filter((t) => RATE_LIMIT_TEXT.test(t));
  const http429 = nav.status === 429;
  if (!http429 && limitTexts.length === 0) return null;

  const raw =
    parseRetryAfter(nav.retryAfter, now) ?? parseTextDelay(limitTexts) ?? DEFAULT_BACKOFF_MS;
  const retryAfterMs = clampBackoff(raw);
  const nodeStatus = texts.some((t) => REFUSAL_TEXT.test(t)) ? 'failed' : 'unverified';
  const snippet = limitTexts[0]?.trim();
  const reason = snippet ? snippet.slice(0, 120) : 'HTTP 429';
  return { nodeStatus, reason, retryAfterMs, detectedAt: now };
}

/** Whether the node may be opened / driven at `now`. The boundary `now = until` is allowed. */
export function canAttempt(now: number, rateLimitedUntil: number | null | undefined): boolean {
  return rateLimitedUntil == null || now >= rateLimitedUntil;
}
