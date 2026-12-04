import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { buildProbeUrl, interpretProbe, type CheckProbe, type ProbeResponse } from './checks.js';

const statusProbe: CheckProbe = { urlTemplate: 'https://x.test/{handle}', detect: 'status' };

function res(over: Partial<ProbeResponse>): ProbeResponse {
  return { status: 200, finalUrl: 'https://x.test/u', redirected: false, body: '', ...over };
}

describe('buildProbeUrl', () => {
  it('encodes the handle into the template', () => {
    expect(buildProbeUrl('https://x.test/{handle}', 'a b')).toBe('https://x.test/a%20b');
  });
});

describe('interpretProbe — status detection', () => {
  it('200 => taken', () => {
    expect(interpretProbe(statusProbe, res({ status: 200 })).kind).toBe('taken');
  });
  it('404 => available', () => {
    expect(interpretProbe(statusProbe, res({ status: 404 })).kind).toBe('available');
  });
  it('429 => unverified (rate limited), never a confident answer', () => {
    const v = interpretProbe(statusProbe, res({ status: 429 }));
    expect(v.kind).toBe('unverified');
  });
  it('403 => unverified (blocked/auth)', () => {
    expect(interpretProbe(statusProbe, res({ status: 403 })).kind).toBe('unverified');
  });
  it('5xx => unverified (server error)', () => {
    expect(interpretProbe(statusProbe, res({ status: 503 })).kind).toBe('unverified');
  });
  it('unexpected status => unverified', () => {
    expect(interpretProbe(statusProbe, res({ status: 302 })).kind).toBe('unverified');
  });
});

describe('interpretProbe — errorMessage detection', () => {
  const probe: CheckProbe = {
    urlTemplate: 'https://x.test/{handle}',
    detect: 'errorMessage',
    availableWhenBodyIncludes: 'not found',
    takenWhenBodyIncludes: 'profile',
  };
  it('available marker => available', () => {
    expect(interpretProbe(probe, res({ body: 'user not found' })).kind).toBe('available');
  });
  it('taken marker => taken', () => {
    expect(interpretProbe(probe, res({ body: '<h1>profile</h1>' })).kind).toBe('taken');
  });
  it('no marker => unverified', () => {
    expect(interpretProbe(probe, res({ body: 'something else' })).kind).toBe('unverified');
  });

  it('absenceMeans=available: taken marker present => taken, absent => available', () => {
    // Telegram-style: `tgme_page_extra` present exactly when taken.
    const tg: CheckProbe = {
      urlTemplate: 'https://t.me/{handle}',
      detect: 'errorMessage',
      takenWhenBodyIncludes: 'tgme_page_extra',
      absenceMeans: 'available',
    };
    expect(interpretProbe(tg, res({ body: '<div class="tgme_page_extra">' })).kind).toBe('taken');
    expect(interpretProbe(tg, res({ body: '<div class="tgme_page_icon">' })).kind).toBe(
      'available',
    );
  });

  it('absenceMeans unset still defaults to unverified (safe)', () => {
    const safe: CheckProbe = {
      urlTemplate: 'https://x.test/{handle}',
      detect: 'errorMessage',
      takenWhenBodyIncludes: 'profile',
    };
    expect(interpretProbe(safe, res({ body: 'nothing here' })).kind).toBe('unverified');
  });
});

describe('interpretProbe — redirect detection', () => {
  const probe: CheckProbe = { urlTemplate: 'https://x.test/{handle}', detect: 'redirect' };
  it('redirect away => available', () => {
    expect(interpretProbe(probe, res({ redirected: true, status: 200 })).kind).toBe('available');
  });
  it('200 no redirect => taken', () => {
    expect(interpretProbe(probe, res({ redirected: false, status: 200 })).kind).toBe('taken');
  });
});

describe('interpretProbe — safety property', () => {
  // Anti-bot / rate-limit / server errors are NEVER a confident answer.
  it('property: 429, 401, 403, and 5xx always yield unverified', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(401, 403, 429, 500, 502, 503, 504),
        fc.boolean(),
        (status, redirected) => {
          const v = interpretProbe(statusProbe, res({ status, redirected }));
          return v.kind === 'unverified';
        },
      ),
    );
  });
});
