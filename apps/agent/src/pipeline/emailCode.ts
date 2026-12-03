import type { SandboxManager } from '../sandbox/manager.js';
import type { NodeSession } from './sessionRegistry.js';

/**
 * Reads a verification CODE from a saved, authenticated mailbox session so the
 * agent can enter it itself instead of pausing for the user.
 *
 * It opens a SHORT-LIVED sandbox (own profile dir) restored from the mailbox's storageState (the
 * cookies saved when the mailbox was created/signed in), navigates to the inbox,
 * and scans the newest messages for a one-time code. Read-only: it never sends
 * mail or changes anything. Falls back to null (→ the caller pauses for the
 * human) when the session isn't authenticated or no code is found.
 */

const PROVIDER_INBOX: Record<string, string> = {
  gmail: 'https://mail.google.com/mail/u/0/#inbox',
  microsoft: 'https://outlook.live.com/mail/0/inbox',
  proton: 'https://mail.proton.me/u/0/inbox',
};

/** Extract the most plausible verification code from a blob of email text. */
export function extractCode(text: string): string | null {
  const t = text.replace(/\u00a0/g, ' ');
  // Prefer a number that appears right after a "code"-ish word.
  const labelled = t.match(/(?:code|verification|otp|pin|passcode)[^0-9]{0,20}(\d[\d\s-]{3,8}\d)/i);
  if (labelled?.[1]) {
    const digits = labelled[1].replace(/[\s-]/g, '');
    if (digits.length >= 4 && digits.length <= 8) return digits;
  }
  // Otherwise the first standalone 4–8 digit run (common OTP lengths).
  const bare = t.match(/\b(\d{4,8})\b/);
  return bare?.[1] ?? null;
}

export class EmailCodeReader {
  constructor(private readonly manager: Pick<SandboxManager, 'openTransient'>) {}

  /**
   * Try to fetch a fresh verification code from the mailbox described by `email`
   * (a stored NodeSession with storageState). Returns the code or null.
   */
  async fetchCode(email: NodeSession, opts: { providerId: string } ): Promise<string | null> {
    if (!email.authenticated || !email.storageState) return null;
    const inbox = PROVIDER_INBOX[opts.providerId];
    if (!inbox) return null;

    let sb: Awaited<ReturnType<SandboxManager['openTransient']>> | null = null;
    try {
      sb = await this.manager.openTransient(`codereader_${email.nodeId}`, {
        sessionId: 'codereader',
        service: 'codereader',
        storageState: email.storageState,
        lastUrl: inbox,
        capturedAt: new Date().toISOString(),
      });
      await sb.run({ kind: 'navigate', url: inbox });
      await sb.waitReady();

      // If we got bounced to a sign-in page, the session isn't usable.
      const url = sb.currentUrl().toLowerCase();
      if (/signin|sign-in|login|accounts\.google\.com\/(v3\/)?signin/.test(url)) return null;

      const page = sb.getPage();
      if (!page) return null;

      // Read the top of the inbox / newest message text. We scan the whole
      // visible body text; the newest verification mail is near the top.
      const bodyText = await page.evaluate(() => {
        const doc = (globalThis as { document?: { body?: { innerText?: string } } }).document;
        return (doc?.body?.innerText || '').slice(0, 4000);
      });
      return extractCode(bodyText);
    } catch {
      return null;
    } finally {
      await sb?.close();
    }
  }
}
