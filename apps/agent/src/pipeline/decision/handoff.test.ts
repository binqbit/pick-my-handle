import { describe, expect, it } from 'vitest';
import {
  BLOCKER_HUMAN_NAMES,
  buildCredentialsRequest,
  buildHandoff,
  humanCardText,
  type HumanReason,
} from './handoff.js';
import type { BlockerType, VerifierResult } from './types.js';

const TYPES: BlockerType[] = ['captcha', 'code', 'deviceVerification', 'payment'];
const REASONS: HumanReason[] = [
  'captcha',
  'code',
  'deviceVerification',
  'payment',
  'credentials',
  'noKey',
];

const confirmed = (type: BlockerType): VerifierResult => ({
  verdict: 'confirmed',
  type,
  whatIsVisible: `visible ${type} widget`,
  reason: `reason for ${type}`,
});

describe('buildHandoff', () => {
  for (const type of TYPES) {
    it(`builds a ${type} message with name, whatIsVisible and reason`, () => {
      const msg = buildHandoff(confirmed(type), 'SCREENSHOT');
      expect(msg.kind).toBe('handoff');
      expect(msg.blockerType).toBe(type);
      expect(msg.chatText).toContain(BLOCKER_HUMAN_NAMES[type]);
      expect(msg.chatText).toContain(`visible ${type} widget`);
      expect(msg.chatText).toContain(`reason for ${type}`);
      expect(msg.whatIsVisible).toBe(`visible ${type} widget`);
      expect(msg.reason).toBe(`reason for ${type}`);
      expect(msg.screenshotBase64).toBe('SCREENSHOT');
      expect(msg.chatText).not.toContain('Solve the CAPTCHA');
    });
  }

  it('passes a null screenshot through', () => {
    expect(buildHandoff(confirmed('code'), null).screenshotBase64).toBeNull();
  });

  it('throws for a not_confirmed result', () => {
    expect(() => buildHandoff({ ...confirmed('captcha'), verdict: 'not_confirmed' }, null)).toThrow(
      /not_confirmed/,
    );
  });
});

describe('buildCredentialsRequest', () => {
  it('mentions the service and includes the note', () => {
    const msg = buildCredentialsRequest({ service: 'GitHub', note: ' Needs SSO. ' });
    expect(msg.kind).toBe('credentialsRequest');
    expect(msg.service).toBe('GitHub');
    expect(msg.chatText).toContain('GitHub');
    expect(msg.chatText).toContain('Needs SSO.');
  });

  it('works without a note', () => {
    const msg = buildCredentialsRequest({ service: 'X' });
    expect(msg.chatText).toContain('X');
    expect(msg.chatText).not.toContain('undefined');
  });
});

describe('humanCardText', () => {
  it('returns non-empty text for every reason', () => {
    for (const r of REASONS) expect(humanCardText(r).length).toBeGreaterThan(0);
  });

  it('"Solve the CAPTCHA" appears only in the captcha card', () => {
    for (const r of REASONS) {
      expect(humanCardText(r).includes('Solve the CAPTCHA')).toBe(r === 'captcha');
    }
  });

  it('noKey mentions OPENAI_API_KEY', () => {
    expect(humanCardText('noKey')).toContain('OPENAI_API_KEY');
  });
});
