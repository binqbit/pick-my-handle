import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BACKOFF_MS,
  MAX_BACKOFF_MS,
  MIN_BACKOFF_MS,
  canAttempt,
  clampBackoff,
  detectRateLimit,
  parseRetryAfter,
  parseTextDelay,
} from './rateLimit.js';

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

describe('parseRetryAfter', () => {
  it('reads delta-seconds', () => {
    expect(parseRetryAfter('600', NOW)).toBe(600_000);
    expect(parseRetryAfter(' 0 ', NOW)).toBe(0);
  });

  it('reads an HTTP-date relative to now', () => {
    const at = new Date(NOW + 120_000).toUTCString();
    expect(parseRetryAfter(at, NOW)).toBe(120_000);
  });

  it('a date in the past gives 0', () => {
    expect(parseRetryAfter(new Date(NOW - 60_000).toUTCString(), NOW)).toBe(0);
  });

  it('missing or garbage gives null', () => {
    expect(parseRetryAfter(undefined, NOW)).toBeNull();
    expect(parseRetryAfter('', NOW)).toBeNull();
    expect(parseRetryAfter('soon', NOW)).toBeNull();
    expect(parseRetryAfter('-5', NOW)).toBeNull();
    expect(parseRetryAfter('1.5', NOW)).toBeNull();
  });
});

describe('parseTextDelay', () => {
  it('reads seconds, minutes and hours', () => {
    expect(parseTextDelay(['Try again in 30 seconds'])).toBe(30_000);
    expect(parseTextDelay(['Too many attempts. Try again in 10 minutes'])).toBe(600_000);
    expect(parseTextDelay(['Please try again in 2 hours.'])).toBe(7_200_000);
  });

  it('no stated delay gives null', () => {
    expect(parseTextDelay(['Try again later'])).toBeNull();
    expect(parseTextDelay([])).toBeNull();
  });
});

describe('clampBackoff', () => {
  it('keeps the backoff within [60 s, 24 h]', () => {
    expect(clampBackoff(0)).toBe(MIN_BACKOFF_MS);
    expect(clampBackoff(5_000)).toBe(MIN_BACKOFF_MS);
    expect(clampBackoff(600_000)).toBe(600_000);
    expect(clampBackoff(10 * MAX_BACKOFF_MS)).toBe(MAX_BACKOFF_MS);
  });
});

describe('detectRateLimit', () => {
  it('no 429 and no rate-limit text: no signal', () => {
    expect(
      detectRateLimit({ texts: ['Create your account'], nav: { status: 200 }, now: NOW }),
    ).toBeNull();
    expect(detectRateLimit({ texts: [], nav: { status: null }, now: NOW })).toBeNull();
  });

  it('HTTP 429 with Retry-After uses the header', () => {
    const s = detectRateLimit({ texts: [], nav: { status: 429, retryAfter: '600' }, now: NOW });
    expect(s).toEqual({
      nodeStatus: 'unverified',
      reason: 'HTTP 429',
      retryAfterMs: 600_000,
      detectedAt: NOW,
    });
  });

  it('HTTP 429 without a delay uses the 15 min default', () => {
    const s = detectRateLimit({ texts: [], nav: { status: 429 }, now: NOW });
    expect(s?.retryAfterMs).toBe(DEFAULT_BACKOFF_MS);
  });

  it('visible text gives the delay and the reason', () => {
    const s = detectRateLimit({
      texts: ['Too many attempts. Try again in 10 minutes'],
      nav: { status: 200 },
      now: NOW,
    });
    expect(s?.nodeStatus).toBe('unverified');
    expect(s?.reason).toBe('Too many attempts. Try again in 10 minutes');
    expect(s?.retryAfterMs).toBe(600_000);
  });

  it('a short stated delay is clamped up to 60 s', () => {
    const s = detectRateLimit({
      texts: ['Slow down. Try again in 5 seconds'],
      nav: { status: 200 },
      now: NOW,
    });
    expect(s?.retryAfterMs).toBe(MIN_BACKOFF_MS);
  });

  it('an explicit refusal marks the node failed', () => {
    const s = detectRateLimit({
      texts: ['Too many sign-ups from your network', 'Sign ups are currently disabled'],
      nav: { status: 200 },
      now: NOW,
    });
    expect(s?.nodeStatus).toBe('failed');
    const s2 = detectRateLimit({
      texts: ["You can't create an account right now. Try again later"],
      nav: { status: 200 },
      now: NOW,
    });
    expect(s2?.nodeStatus).toBe('failed');
  });
});

describe('canAttempt', () => {
  it('allowed with no backoff', () => {
    expect(canAttempt(NOW, null)).toBe(true);
    expect(canAttempt(NOW, undefined)).toBe(true);
  });

  it('blocked inside the window, allowed at and after its end', () => {
    expect(canAttempt(NOW - 1, NOW)).toBe(false);
    expect(canAttempt(NOW, NOW)).toBe(true);
    expect(canAttempt(NOW + 1, NOW)).toBe(true);
  });
});
