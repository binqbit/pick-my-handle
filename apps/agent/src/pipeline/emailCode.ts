import type { BrowserContext, Page } from 'playwright';
import type { LlmClient } from './decision/types.js';
import { sleep as defaultSleep } from '../shared/timing.js';

/**
 * The mailbox agent's read-only side: read a verification CODE (or LINK) that a
 * service just sent to the run's mailbox, so the requesting agent can enter it
 * itself instead of waiting or pausing for the user.
 *
 * It works inside the mailbox node's LIVE Workspace session (the same Chrome
 * profile the Gmail agent signed in with; a second Chrome on that profile is
 * impossible because of the Profile_Lock). It opens its OWN new tab so the
 * user's live view tab is never navigated, reads, and closes the tab again.
 *
 * Read-only: it never sends, deletes, archives or labels mail. The message body
 * is never logged; callers may log the code masked (see `maskCode`).
 */

/** Anything that exposes the mailbox session's browser context (a BrowserSandbox). */
export interface MailboxSession {
  getContext(): BrowserContext | null;
}

export interface EmailCodeQuery {
  /** Email provider id of the run (gmail | microsoft | proton | …). */
  providerId: string;
  /** Display name of the service that sent the mail (e.g. "Instagram"). */
  service?: string;
  /** Sender domain to search for (e.g. "instagram.com"). */
  serviceDomain?: string;
  kind: 'code' | 'link';
  /** Epoch ms of the request; only mail newer than `since - skewMs` is accepted. */
  since: number;
  /** Clock / minute-granularity tolerance. Default 2 min. */
  skewMs?: number;
  /** Codes already tried and rejected by the service; never returned again. */
  exclude?: readonly string[];
}

export type MailFetchFailure =
  'notSignedIn' | 'noMessage' | 'tooOld' | 'noCode' | 'unsupported' | 'error';

export type MailFetchResult =
  | { ok: true; kind: 'code'; code: string; sentAt: number | null; via: 'llm' | 'regex' }
  | { ok: true; kind: 'link'; link: string; sentAt: number | null }
  | { ok: false; reason: MailFetchFailure; detail?: string };

/** Minimal reader surface (lets the orchestrator be tested with a fake). */
export interface EmailCodeSource {
  readOnce(query: EmailCodeQuery): Promise<MailFetchResult>;
}

/** Gmail shows minute-granular times, and the mail is often sent just before the request. */
export const DEFAULT_SKEW_MS = 120_000;

const PROVIDER_INBOX: Record<string, string> = {
  gmail: 'https://mail.google.com/mail/u/0/#inbox',
  microsoft: 'https://outlook.live.com/mail/0/inbox',
  proton: 'https://mail.proton.me/u/0/inbox',
};

const SIGN_IN_URL =
  /accounts\.google\.com|workspace\.google\.com|\/signin|sign-in|\/login|login\.live\.com|account\.proton\.me/i;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Mask a code for logs/chat: "123456" -> "12****". */
export function maskCode(code: string): string {
  const c = code.trim();
  if (c.length <= 2) return '*'.repeat(c.length);
  return `${c.slice(0, 2)}${'*'.repeat(c.length - 2)}`;
}

/** Gmail search query for the service's newest mail after `sinceMs` (epoch). */
export function buildGmailQuery(
  q: Pick<EmailCodeQuery, 'service' | 'serviceDomain' | 'since' | 'skewMs'>,
): string {
  const after = Math.max(0, Math.floor((q.since - (q.skewMs ?? DEFAULT_SKEW_MS)) / 1000));
  const terms: string[] = [];
  if (q.serviceDomain) terms.push(`from:${q.serviceDomain}`);
  const name = (q.service ?? '').trim().replace(/["()]/g, '');
  if (name) terms.push(/\s/.test(name) ? `"${name}"` : name);
  const who = terms.length > 1 ? `(${terms.join(' OR ')})` : (terms[0] ?? '');
  return `after:${after}${who ? ` ${who}` : ''}`;
}

export function gmailSearchUrl(query: string): string {
  return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(query)}`;
}

/**
 * Parse a mail timestamp: the full date title (e.g. "Thu, Dec 4, 2025, 2:42 PM")
 * or a relative "(3 minutes ago)". Null when neither can be read.
 */
export function parseMailDate(
  title: string | null | undefined,
  text: string | null | undefined,
  now: number,
): number | null {
  if (title) {
    const t = Date.parse(title.replace(/\u202f|\u00a0/g, ' ').replace(/\s+at\s+/i, ' '));
    if (Number.isFinite(t)) return t;
  }
  const rel = /(\d+)\s*(minute|min|hour|second|sec)s?\s+ago/i.exec(text ?? '');
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const ms = unit.startsWith('h') ? 3_600_000 : unit.startsWith('s') ? 1_000 : 60_000;
    return now - n * ms;
  }
  if (/\bjust now\b|\bnow\b/i.test(text ?? '')) return now;
  return null;
}

const CODE_KEYWORD = /code|confirm|verif|otp|passcode|pin\b|one-?time|security/i;

/**
 * Stricter regex fallback: a 4–8 digit code (optionally split "123 456" /
 * "123-456"), or a 6–8 char letter+digit code, near a code/confirmation/
 * verification word. Years, times, dates, prices, phone numbers and parts of
 * longer numbers are never picked. Null when there is no such code.
 */
export function extractCode(text: string, exclude: readonly string[] = []): string | null {
  const t = text.replace(/[\u00a0\u202f]/g, ' ');
  const banned = new Set(exclude.map((c) => c.toUpperCase()));
  type Cand = { code: string; dist: number; numeric: boolean };
  const cands: Cand[] = [];

  const kwPositions: number[] = [];
  const kwRe = new RegExp(CODE_KEYWORD.source, 'gi');
  for (let m = kwRe.exec(t); m; m = kwRe.exec(t)) kwPositions.push(m.index);
  if (kwPositions.length === 0) return null;
  const distance = (start: number, end: number) =>
    Math.min(...kwPositions.map((p) => (p < start ? start - p : p > end ? p - end : 0)));

  const consider = (raw: string, start: number, numeric: boolean) => {
    const end = start + raw.length;
    const before = t.slice(Math.max(0, start - 3), start);
    const after = t.slice(end, end + 3);
    const code = raw.replace(/[\s-]/g, '');
    if (numeric) {
      if (code.length < 4 || code.length > 8) return;
      // Part of a longer (or spaced/dashed) number: phone, card, order id.
      if (/\d$/.test(before) || /^\d/.test(after)) return;
      if (/\d[ -]$/.test(before) || /^[ -]\d/.test(after)) return;
      // Dates and times: "04.12.2025", "2025-12-04", "12/04/2025", "14:42".
      if (/\d[:/.,]$/.test(before) || /^[:/.,]\d/.test(after)) return;
      // Prices, percentages, phone prefixes, ticket numbers.
      if (/[$€£₴+#]\s?$/.test(before) || /^\s?(%|usd|eur|uah)/i.test(after)) return;
      // Years.
      if (code.length === 4 && /^(19|20)\d\d$/.test(code)) return;
    }
    const dist = distance(start, end);
    if (dist > 80) return;
    if (banned.has(code.toUpperCase())) return;
    cands.push({ code, dist, numeric });
  };

  const numRe = /\d{3}[ -]\d{3}|\d{4,8}/g;
  for (let m = numRe.exec(t); m; m = numRe.exec(t)) consider(m[0], m.index, true);
  const alnumRe = /\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,8}\b/g;
  for (let m = alnumRe.exec(t); m; m = alnumRe.exec(t)) consider(m[0], m.index, false);

  if (cands.length === 0) return null;
  cands.sort((a, b) => a.dist - b.dist || Number(b.numeric) - Number(a.numeric));
  return cands[0]!.code;
}

export const EMAIL_CODE_SYSTEM_PROMPT =
  'You read ONE email for a sign-up agent. Return only the verification / confirmation ' +
  'code that this email gives for signing in or signing up to the named service, exactly ' +
  'as written but without spaces, or NONE when the email contains no such code. Ignore ' +
  'dates, times, years, prices, phone numbers, order and reference numbers. Reply with the ' +
  'code or NONE and nothing else.';

/** Ask the LLM for the code in one message. Null on NONE, failure, or an answer not in the text. */
export async function extractCodeWithLlm(
  llm: LlmClient,
  mail: { service?: string; subject?: string; text: string },
  exclude: readonly string[] = [],
): Promise<string | null> {
  try {
    const res = await llm.send(
      EMAIL_CODE_SYSTEM_PROMPT,
      {
        role: 'user',
        content: JSON.stringify({
          service: mail.service ?? '',
          subject: (mail.subject ?? '').slice(0, 200),
          text: mail.text.slice(0, 4000),
        }),
      },
      { reasoningEffort: 'low' },
    );
    if (res.status < 200 || res.status >= 300) return null;
    const data = JSON.parse(res.body) as { choices?: { message?: { content?: string } }[] };
    const content = (data.choices?.[0]?.message?.content ?? '')
      .trim()
      .replace(/^["'`]+|["'`.]+$/g, '');
    if (!content || /^none$/i.test(content)) return null;
    const code = content.replace(/[\s-]/g, '');
    if (!/^[A-Za-z0-9]{4,10}$/.test(code)) return null;
    // Never trust a code that is not in the mail (no hallucinated digits).
    const haystack = `${mail.subject ?? ''}\n${mail.text}`.replace(/[\s-]/g, '');
    if (!haystack.toUpperCase().includes(code.toUpperCase())) return null;
    if (exclude.some((c) => c.toUpperCase() === code.toUpperCase())) return null;
    if (/^(19|20)\d\d$/.test(code)) return null;
    return code;
  } catch {
    return null;
  }
}

const LINK_WORDS = /verif|confirm|activat|validate|magic|sign.?in|login|continue/i;

/** Pick the verification link from a message's links (https only, service domain preferred). */
export function pickVerificationLink(
  links: readonly { href: string; text: string }[],
  serviceDomain?: string,
): string | null {
  let best: { href: string; score: number } | null = null;
  for (const l of links) {
    let u: URL;
    try {
      u = new URL(l.href);
    } catch {
      continue;
    }
    if (u.protocol !== 'https:') continue;
    if (/(^|\.)google\.com$|(^|\.)gmail\.com$/i.test(u.hostname)) continue;
    if (
      /unsubscribe|privacy|terms|help|support|report|not.?you|wasn.?t me/i.test(
        `${u.pathname} ${l.text}`,
      )
    )
      continue;
    const onDomain =
      !!serviceDomain && (u.hostname === serviceDomain || u.hostname.endsWith(`.${serviceDomain}`));
    let score = 0;
    if (LINK_WORDS.test(l.text)) score += 2;
    if (LINK_WORDS.test(u.pathname + u.search)) score += 2;
    // Off the service's domain (e.g. a mail tracking redirect) only with strong signals.
    if (serviceDomain && !onDomain && score < 4) continue;
    if (onDomain) score += 1;
    if (score < 2) continue;
    if (!best || score > best.score) best = { href: u.toString(), score };
  }
  return best?.href ?? null;
}

// ---------------------------------------------------------------------------
// In-page readers (serialized into the page: arrows and loops only, no nested
// named functions — tsx would inject a `__name` helper the page lacks)
// ---------------------------------------------------------------------------

interface RowInfo {
  /** Position among the visible result rows. */
  index: number;
  legacyId: string | null;
  dateTitle: string | null;
  dateText: string | null;
}

interface MessageInfo {
  subject: string;
  text: string;
  dateTitle: string | null;
  dateText: string | null;
  links: { href: string; text: string }[];
}

type El = {
  offsetParent: unknown;
  innerText?: string;
  getAttribute(n: string): string | null;
  querySelector(s: string): El | null;
  querySelectorAll(s: string): ArrayLike<El>;
  href?: string;
};

async function readGmailRows(page: Page): Promise<{ rows: RowInfo[]; empty: boolean }> {
  return page.evaluate(() => {
    const doc = (globalThis as unknown as { document: El }).document;
    const main = doc.querySelector('div[role="main"]') ?? doc;
    const rows: {
      index: number;
      legacyId: string | null;
      dateTitle: string | null;
      dateText: string | null;
    }[] = [];
    let index = -1;
    for (const tr of Array.from(main.querySelectorAll('tr.zA'))) {
      if (!tr.offsetParent) continue;
      index += 1;
      const idEl = tr.querySelector('[data-legacy-thread-id]');
      const dateEl = tr.querySelector('td.xW span[title]') ?? tr.querySelector('td.xW [title]');
      rows.push({
        index,
        legacyId: idEl ? idEl.getAttribute('data-legacy-thread-id') : null,
        dateTitle: dateEl ? dateEl.getAttribute('title') : null,
        dateText: dateEl ? (dateEl.innerText ?? '') : null,
      });
      if (rows.length >= 5) break;
    }
    const empty = /no messages matched|didn.t match any/i.test(main.innerText ?? '');
    return { rows, empty };
  });
}

async function readGmailMessage(page: Page): Promise<MessageInfo | null> {
  return page.evaluate(() => {
    const doc = (globalThis as unknown as { document: El }).document;
    let body: El | null = null;
    for (const b of Array.from(doc.querySelectorAll('div.a3s'))) if (b.offsetParent) body = b;
    if (!body) return null;
    let dateTitle: string | null = null;
    let dateText: string | null = null;
    for (const d of Array.from(doc.querySelectorAll('span.g3[title]'))) {
      if (!d.offsetParent) continue;
      dateTitle = d.getAttribute('title');
      dateText = d.innerText ?? null;
    }
    const subjectEl = doc.querySelector('h2.hP');
    const links: { href: string; text: string }[] = [];
    for (const a of Array.from(body.querySelectorAll('a[href]'))) {
      links.push({
        href: a.href ?? a.getAttribute('href') ?? '',
        text: (a.innerText ?? '').slice(0, 80),
      });
      if (links.length >= 40) break;
    }
    return {
      subject: subjectEl ? (subjectEl.innerText ?? '') : '',
      text: (body.innerText ?? '').slice(0, 6000),
      dateTitle,
      dateText,
      links,
    };
  });
}

async function readBodyText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const doc = (globalThis as unknown as { document: { body?: { innerText?: string } } }).document;
    return (doc.body?.innerText ?? '').slice(0, 4000);
  });
}

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

export interface EmailCodeReaderDeps {
  /** The mailbox node's LIVE session (reconnect, or restore its Workspace profile). */
  openMailbox: () => Promise<MailboxSession>;
  /** LLM for code extraction; regex only when absent. */
  llm?: LlmClient;
  now?: () => number;
  /** Max time to wait for a Gmail view to render. Default 15 s. */
  renderTimeoutMs?: number;
}

export class EmailCodeReader implements EmailCodeSource {
  private readonly now: () => number;

  constructor(private readonly deps: EmailCodeReaderDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  /** One read attempt in a new tab of the mailbox session. The tab is always closed. */
  async readOnce(q: EmailCodeQuery): Promise<MailFetchResult> {
    if (!PROVIDER_INBOX[q.providerId])
      return { ok: false, reason: 'unsupported', detail: q.providerId };
    let page: Page | null = null;
    try {
      const session = await this.deps.openMailbox();
      const ctx = session.getContext();
      if (!ctx) return { ok: false, reason: 'error', detail: 'mailbox session is not open' };
      page = await ctx.newPage();
      return q.providerId === 'gmail'
        ? await this.readGmail(page, q)
        : await this.readInbox(page, q);
    } catch (e) {
      return {
        ok: false,
        reason: 'error',
        detail: e instanceof Error ? e.message.split('\n')[0] : String(e),
      };
    } finally {
      await page?.close().catch(() => undefined);
    }
  }

  private signedOut(page: Page): boolean {
    const url = page.url();
    return (
      !/mail\.google\.com|outlook\.live\.com|mail\.proton\.me/i.test(url) || SIGN_IN_URL.test(url)
    );
  }

  private async pause(page: Page, ms: number): Promise<void> {
    await page.waitForTimeout(ms).catch(() => undefined);
  }

  private async readGmail(page: Page, q: EmailCodeQuery): Promise<MailFetchResult> {
    const since = q.since - (q.skewMs ?? DEFAULT_SKEW_MS);
    const url = gmailSearchUrl(buildGmailQuery(q));
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    if (this.signedOut(page)) return { ok: false, reason: 'notSignedIn' };

    const deadline = this.now() + (this.deps.renderTimeoutMs ?? 15_000);
    let list = await readGmailRows(page);
    while (list.rows.length === 0 && !list.empty && this.now() < deadline) {
      await this.pause(page, 500);
      if (this.signedOut(page)) return { ok: false, reason: 'notSignedIn' };
      list = await readGmailRows(page);
    }
    if (list.rows.length === 0) return { ok: false, reason: 'noMessage' };

    let sawFresh = false;
    for (const row of list.rows.slice(0, 3)) {
      const rowAt = parseMailDate(row.dateTitle, row.dateText, this.now());
      if (rowAt !== null && rowAt < since) break; // newest first: the rest is older
      if (row.legacyId) {
        await page.goto(`https://mail.google.com/mail/u/0/#all/${row.legacyId}`, {
          waitUntil: 'domcontentloaded',
          timeout: 30_000,
        });
      } else {
        // No thread id: open the row itself (opening a mail only marks it read).
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await this.pause(page, 1_000);
        const opened = await page
          .locator('div[role="main"] tr.zA:visible')
          .nth(row.index)
          .click({ timeout: 5_000 })
          .then(() => true)
          .catch(() => false);
        if (!opened) continue;
      }
      let msg = await readGmailMessage(page);
      const msgDeadline = this.now() + (this.deps.renderTimeoutMs ?? 15_000);
      while (!msg && this.now() < msgDeadline) {
        await this.pause(page, 500);
        msg = await readGmailMessage(page);
      }
      if (!msg) continue;
      const sentAt = parseMailDate(msg.dateTitle, msg.dateText, this.now()) ?? rowAt;
      if (sentAt !== null && sentAt < since) continue;
      sawFresh = true;
      const found = await this.extract(msg, q, sentAt);
      if (found) return found;
    }
    return { ok: false, reason: sawFresh ? 'noCode' : 'tooOld' };
  }

  /** Outlook / Proton: no search integration; read the inbox top (no timestamp check). */
  private async readInbox(page: Page, q: EmailCodeQuery): Promise<MailFetchResult> {
    await page.goto(PROVIDER_INBOX[q.providerId]!, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    await this.pause(page, 3_000);
    if (this.signedOut(page)) return { ok: false, reason: 'notSignedIn' };
    const text = await readBodyText(page);
    const found = await this.extract(
      { subject: '', text, dateTitle: null, dateText: null, links: [] },
      q,
      null,
    );
    return found ?? { ok: false, reason: 'noCode' };
  }

  private async extract(
    msg: MessageInfo,
    q: EmailCodeQuery,
    sentAt: number | null,
  ): Promise<MailFetchResult | null> {
    const exclude = q.exclude ?? [];
    if (q.kind === 'link') {
      const link = pickVerificationLink(msg.links, q.serviceDomain);
      if (link) return { ok: true, kind: 'link', link, sentAt };
      // A "link" mail may still carry a code; fall through.
    }
    if (this.deps.llm) {
      const code = await extractCodeWithLlm(
        this.deps.llm,
        { ...(q.service ? { service: q.service } : {}), subject: msg.subject, text: msg.text },
        exclude,
      );
      if (code) return { ok: true, kind: 'code', code, sentAt, via: 'llm' };
    }
    const code = extractCode(`${msg.subject}\n${msg.text}`, exclude);
    return code ? { ok: true, kind: 'code', code, sentAt, via: 'regex' } : null;
  }
}

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

export interface PollOptions {
  /** Total time to keep looking. Default 3 min. */
  timeoutMs?: number;
  /** Delay between attempts. Default 10 s. */
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Abort early (user pressed Stop / took over). */
  shouldStop?: () => boolean;
  onAttempt?: (attempt: number, result: MailFetchResult) => void;
}

export type PollResult = MailFetchResult & { attempts: number; stopped?: boolean };

/**
 * Ask the mailbox repeatedly until the mail arrives (mail is often delayed).
 * Gives up early when the mailbox is signed out or the provider is unsupported.
 */
export async function pollForEmailCode(
  source: EmailCodeSource,
  query: EmailCodeQuery,
  opts: PollOptions = {},
): Promise<PollResult> {
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const intervalMs = opts.intervalMs ?? 10_000;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? (() => Date.now());
  const start = now();
  let attempts = 0;
  let last: MailFetchResult = { ok: false, reason: 'noMessage' };
  for (;;) {
    if (opts.shouldStop?.()) return { ...last, attempts, stopped: true };
    attempts += 1;
    last = await source.readOnce(query);
    opts.onAttempt?.(attempts, last);
    if (last.ok) return { ...last, attempts };
    if (last.reason === 'notSignedIn' || last.reason === 'unsupported')
      return { ...last, attempts };
    if (now() - start + intervalMs > timeoutMs) return { ...last, attempts };
    await sleep(intervalMs);
  }
}
