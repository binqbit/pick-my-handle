/**
 * The mailbox agent's reader: new tab in the LIVE mailbox session (closed
 * afterwards), Gmail search, newest message, LLM extraction with a strict regex
 * fallback, timestamp check against the request, and polling.
 */
import type { BrowserContext } from 'playwright';
import { describe, expect, it } from 'vitest';
import {
  EMAIL_CODE_SYSTEM_PROMPT,
  EmailCodeReader,
  buildGmailQuery,
  extractCode,
  extractCodeWithLlm,
  maskCode,
  parseMailDate,
  pickVerificationLink,
  pollForEmailCode,
  type EmailCodeSource,
  type MailFetchResult,
} from './emailCode.js';
import type { LlmClient } from './decision/types.js';
import { ok } from './decision/pipeline.testkit.js';

const NOW = Date.parse('2025-12-04T14:43:00');

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('extractCode (regex fallback)', () => {
  it('picks the code next to a code word', () => {
    expect(extractCode("Hi kiroween_test, 482913 is your Instagram code. Don't share it.")).toBe(
      '482913',
    );
    expect(extractCode('Your confirmation code: 123 456')).toBe('123456');
    expect(extractCode('Verification code\n\nG7K2QX\n')).toBe('G7K2QX');
  });

  it('never picks years, dates, times, prices or phone numbers', () => {
    const mail =
      'Sent Thu, Dec 4, 2025 at 14:42. © 2025 Meta, 1601 Willow Road, Menlo Park CA 94025. ' +
      'Order total $1299. Call +1 650 543 4800. Date 04.12.2025.';
    expect(extractCode(mail)).toBeNull();
    expect(extractCode(`${mail}\nYour Instagram confirmation code is 739105.`)).toBe('739105');
    expect(extractCode('Your code was requested on 2025-12-04 at 14:42')).toBeNull();
  });

  it('returns null without a code word, and skips excluded codes', () => {
    expect(extractCode('Welcome! 482913 people joined today.')).toBeNull();
    expect(extractCode('code 111111 ... new code 222222', ['111111'])).toBe('222222');
  });
});

describe('extractCodeWithLlm', () => {
  const llm = (answer: string, calls: string[] = []): LlmClient => ({
    async send(system, msg) {
      calls.push(system, typeof msg.content === 'string' ? msg.content : '');
      return ok(answer);
    },
  });

  it('returns the code the model reads, with the dedicated prompt', async () => {
    const calls: string[] = [];
    const code = await extractCodeWithLlm(llm('482913', calls), {
      service: 'Instagram',
      text: 'Your code is 482913.',
    });
    expect(code).toBe('482913');
    expect(calls[0]).toBe(EMAIL_CODE_SYSTEM_PROMPT);
    expect(calls[1]).toContain('Instagram');
  });

  it('NONE, a hallucinated code, a year or a failure -> null', async () => {
    expect(await extractCodeWithLlm(llm('NONE'), { text: 'hello' })).toBeNull();
    expect(await extractCodeWithLlm(llm('999999'), { text: 'Your code is 482913.' })).toBeNull();
    expect(await extractCodeWithLlm(llm('2025'), { text: 'code 2025' })).toBeNull();
    const failing: LlmClient = { send: async () => ({ status: 500, body: '' }) };
    expect(await extractCodeWithLlm(failing, { text: 'code 482913' })).toBeNull();
  });
});

describe('small helpers', () => {
  it('maskCode', () => {
    expect(maskCode('482913')).toBe('48****');
    expect(maskCode('12')).toBe('**');
  });

  it('buildGmailQuery searches by sender/name after the request time minus the skew', () => {
    const q = buildGmailQuery({
      service: 'Instagram',
      serviceDomain: 'instagram.com',
      since: 1_000_000_000_000,
      skewMs: 60_000,
    });
    expect(q).toBe(`after:${1_000_000_000 - 60} (from:instagram.com OR Instagram)`);
  });

  it('parseMailDate reads Gmail titles and relative times', () => {
    expect(parseMailDate('Thu, Dec 4, 2025, 2:42 PM', null, NOW)).toBe(
      Date.parse('2025-12-04T14:42:00'),
    );
    expect(parseMailDate(null, '14:40 (3 minutes ago)', NOW)).toBe(NOW - 180_000);
    expect(parseMailDate(null, 'yesterday', NOW)).toBeNull();
  });

  it('pickVerificationLink prefers the service-domain verify link and skips unsubscribe', () => {
    const link = pickVerificationLink(
      [
        { href: 'https://www.instagram.com/emails/unsubscribe/?x=1', text: 'Unsubscribe' },
        {
          href: 'https://www.instagram.com/accounts/confirm_email/abc/',
          text: 'Confirm your email address',
        },
        { href: 'https://example.com/verify', text: 'Verify' },
      ],
      'instagram.com',
    );
    expect(link).toBe('https://www.instagram.com/accounts/confirm_email/abc/');
  });
});

// ---------------------------------------------------------------------------
// Reader on a fake mailbox context
// ---------------------------------------------------------------------------

interface FakeMail {
  id: string;
  subject: string;
  text: string;
  /** Gmail date title. */
  date: string;
  links?: { href: string; text: string }[];
}

function fakeMailbox(opts: { mails: FakeMail[]; signedOut?: boolean }) {
  const pages: { url: string; closed: boolean; gotos: string[] }[] = [];
  const liveTab = { url: 'https://mail.google.com/mail/u/0/#inbox', gotos: [] as string[] };
  const ctx = {
    async newPage() {
      const st = { url: 'about:blank', closed: false, gotos: [] as string[] };
      pages.push(st);
      const page = {
        url: () => st.url,
        async goto(u: string) {
          st.gotos.push(u);
          st.url = opts.signedOut
            ? 'https://accounts.google.com/v3/signin/identifier?continue=mail'
            : u;
        },
        async waitForTimeout() {},
        async close() {
          st.closed = true;
        },
        locator() {
          return { nth: () => ({ click: async () => undefined }) };
        },
        async evaluate(fn: { toString(): string }) {
          const src = fn.toString();
          if (src.includes('tr.zA')) {
            return {
              rows: opts.mails.map((m, index) => ({
                index,
                legacyId: m.id,
                dateTitle: m.date,
                dateText: '',
              })),
              empty: opts.mails.length === 0,
            };
          }
          if (src.includes('div.a3s')) {
            const id = st.url.split('/').pop();
            const m = opts.mails.find((x) => x.id === id);
            return m
              ? {
                  subject: m.subject,
                  text: m.text,
                  dateTitle: m.date,
                  dateText: '',
                  links: m.links ?? [],
                }
              : null;
          }
          return '';
        },
      };
      return page;
    },
    pages: () => [liveTab],
  };
  const session = { getContext: () => ctx as unknown as BrowserContext };
  return { session, pages, liveTab };
}

const query = {
  providerId: 'gmail',
  service: 'Instagram',
  serviceDomain: 'instagram.com',
  kind: 'code' as const,
};

describe('EmailCodeReader.readOnce', () => {
  it('opens a NEW tab, searches Gmail, opens the newest mail, extracts the code, closes the tab', async () => {
    const mb = fakeMailbox({
      mails: [
        {
          id: 't2',
          subject: '482913 is your Instagram code',
          text: 'Confirm your email address. 482913',
          date: 'Thu, Dec 4, 2025, 2:42 PM',
        },
        { id: 't1', subject: 'old', text: 'code 111111', date: 'Thu, Dec 4, 2025, 9:00 AM' },
      ],
    });
    const reader = new EmailCodeReader({ openMailbox: async () => mb.session, now: () => NOW });

    const r = await reader.readOnce({ ...query, since: NOW - 60_000 });

    expect(r).toMatchObject({ ok: true, kind: 'code', code: '482913', via: 'regex' });
    expect(mb.pages).toHaveLength(1);
    expect(mb.pages[0]!.closed).toBe(true);
    expect(mb.pages[0]!.gotos[0]).toMatch(/^https:\/\/mail\.google\.com\/mail\/u\/0\/#search\//);
    expect(decodeURIComponent(mb.pages[0]!.gotos[0]!)).toContain('from:instagram.com');
    expect(mb.pages[0]!.gotos[1]).toBe('https://mail.google.com/mail/u/0/#all/t2');
    // The user's live view tab was never navigated.
    expect(mb.liveTab.gotos).toHaveLength(0);
  });

  it('prefers the LLM extraction when an LLM is given', async () => {
    const mb = fakeMailbox({
      mails: [
        {
          id: 't2',
          subject: 'Instagram',
          text: 'Use 2025 ... your code: 739105',
          date: 'Thu, Dec 4, 2025, 2:42 PM',
        },
      ],
    });
    const llm: LlmClient = { send: async () => ok('739105') };
    const reader = new EmailCodeReader({
      openMailbox: async () => mb.session,
      llm,
      now: () => NOW,
    });
    expect(await reader.readOnce({ ...query, since: NOW - 60_000 })).toMatchObject({
      ok: true,
      code: '739105',
      via: 'llm',
    });
  });

  it('ignores a message older than the request (minus skew)', async () => {
    const mb = fakeMailbox({
      mails: [
        {
          id: 't1',
          subject: 'Instagram code',
          text: 'Your code is 111111',
          date: 'Thu, Dec 4, 2025, 2:00 PM',
        },
      ],
    });
    const reader = new EmailCodeReader({ openMailbox: async () => mb.session, now: () => NOW });

    const r = await reader.readOnce({ ...query, since: NOW - 30_000, skewMs: 60_000 });

    expect(r).toEqual({ ok: false, reason: 'tooOld' });
    expect(mb.pages[0]!.closed).toBe(true);
    expect(mb.pages[0]!.gotos).toHaveLength(1); // never opened the old mail
  });

  it('reports a signed-out mailbox and still closes the tab', async () => {
    const mb = fakeMailbox({ mails: [], signedOut: true });
    const reader = new EmailCodeReader({ openMailbox: async () => mb.session, now: () => NOW });
    expect(await reader.readOnce({ ...query, since: NOW })).toEqual({
      ok: false,
      reason: 'notSignedIn',
    });
    expect(mb.pages[0]!.closed).toBe(true);
  });

  it('extracts a verification link for kind=link', async () => {
    const mb = fakeMailbox({
      mails: [
        {
          id: 't3',
          subject: 'Confirm your email',
          text: 'Tap the button to confirm.',
          date: 'Thu, Dec 4, 2025, 2:42 PM',
          links: [
            {
              href: 'https://www.instagram.com/accounts/confirm_email/xyz/',
              text: 'Confirm email address',
            },
          ],
        },
      ],
    });
    const reader = new EmailCodeReader({ openMailbox: async () => mb.session, now: () => NOW });
    expect(await reader.readOnce({ ...query, kind: 'link', since: NOW - 60_000 })).toMatchObject({
      ok: true,
      kind: 'link',
      link: 'https://www.instagram.com/accounts/confirm_email/xyz/',
    });
  });
});

describe('pollForEmailCode', () => {
  it('polls until the mail arrives', async () => {
    const answers: MailFetchResult[] = [
      { ok: false, reason: 'noMessage' },
      { ok: false, reason: 'tooOld' },
      { ok: true, kind: 'code', code: '482913', sentAt: NOW, via: 'llm' },
    ];
    let i = 0;
    const source: EmailCodeSource = { readOnce: async () => answers[i++]! };
    const sleeps: number[] = [];
    let t = 0;
    const r = await pollForEmailCode(
      source,
      { ...query, since: 0 },
      {
        intervalMs: 10_000,
        timeoutMs: 180_000,
        now: () => t,
        sleep: async (ms) => {
          sleeps.push(ms);
          t += ms;
        },
      },
    );
    expect(r).toMatchObject({ ok: true, code: '482913', attempts: 3 });
    expect(sleeps).toEqual([10_000, 10_000]);
  });

  it('gives up after the timeout, and at once when signed out', async () => {
    let t = 0;
    const clock = { now: () => t, sleep: async (ms: number) => void (t += ms) };
    const none: EmailCodeSource = { readOnce: async () => ({ ok: false, reason: 'noMessage' }) };
    const r = await pollForEmailCode(
      none,
      { ...query, since: 0 },
      { intervalMs: 10_000, timeoutMs: 180_000, ...clock },
    );
    // Checks at 0, 10, …, 180 s: never past the 3-minute window.
    expect(r).toMatchObject({ ok: false, reason: 'noMessage', attempts: 19 });
    expect(t).toBe(180_000);

    const out: EmailCodeSource = { readOnce: async () => ({ ok: false, reason: 'notSignedIn' }) };
    expect(await pollForEmailCode(out, { ...query, since: 0 }, clock)).toMatchObject({
      reason: 'notSignedIn',
      attempts: 1,
    });
  });
});
