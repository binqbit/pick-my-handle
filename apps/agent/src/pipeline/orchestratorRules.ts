import {
  EMAIL_PROVIDERS,
  type HumanReason,
  type PipelineNode,
  type PreparationConfig,
} from '@pmh/core';
import type { BrowserSandbox } from '../sandbox/browserSandbox.js';
import { analyzeEnvironment } from './decision/analysis.js';
import { humanCardText } from './decision/handoff.js';
import type {
  DecisionPipelineOutcome,
  EmailCodeRequest,
  EnvironmentSnapshot,
} from './decision/types.js';
import type { MailFetchResult } from './emailCode.js';

/** Workspace id used when the run config does not name one. */
export const DEFAULT_WORKSPACE = 'default';

/**
 * Pure: pick the Email_Node goal. `emailLogin` > `existingEmail` > signup.
 */
export function resolveEmailGoal(prep: PreparationConfig): {
  goal: 'login' | 'signup';
  identifier?: string;
} {
  const identifier = prep.emailLogin || prep.existingEmail;
  return identifier ? { goal: 'login', identifier } : { goal: 'signup' };
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Pure: a full address from `login`, appending the provider's domain to a bare login. */
function toAddress(
  login: string | undefined,
  provider: PreparationConfig['email'],
): string | undefined {
  const v = login?.trim();
  if (!v) return undefined;
  if (v.includes('@')) return EMAIL_SHAPE.test(v) ? v : undefined;
  const domain = EMAIL_PROVIDERS.find((p) => p.id === provider)?.domain;
  if (!domain) return undefined;
  const addr = `${v}@${domain}`;
  return EMAIL_SHAPE.test(addr) ? addr : undefined;
}

/**
 * Pure: the run's mailbox address, used to fill "Email" / "Mobile number or email"
 * fields on other nodes. Priority: `existingEmail` → `emailLogin` (provider
 * domain appended when it has no "@") → the login recorded for the email node
 * after it signed in / created the mailbox. Undefined when unknown; never invented.
 */
export function resolveAccountEmail(
  prep: PreparationConfig,
  emailNodeCredential?: { login?: string },
): string | undefined {
  const existing = prep.existingEmail?.trim();
  if (existing && EMAIL_SHAPE.test(existing)) return existing;
  return (
    toAddress(prep.emailLogin, prep.email) ?? toAddress(emailNodeCredential?.login, prep.email)
  );
}

/** Max sign-in corrections per node before it is paused for the user (Req 2.3). */
export const MAX_CORRECTION_ATTEMPTS = 2;

const ACCOUNT_CREATION_PATH =
  /sign[-_ ]?up|register|registration|create[-_ ]?account|createaccount|emailsignup|\/join(\/|$)|\/r\.php/i;

/**
 * Pure: is `url` the provider's account-creation page? Looks only at host/path/hash,
 * so a sign-in URL that merely carries "signup" in its query is not misclassified.
 */
export function isAccountCreationPage(url: string, provider: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const target = `${u.pathname}${u.hash}`;
  if (ACCOUNT_CREATION_PATH.test(target)) return true;
  // Google/Gmail: the signup flow lives under accounts.google.com/(lifecycle/steps/)signup.
  if ((provider === 'gmail' || provider === 'youtube') && u.hostname === 'accounts.google.com') {
    return /signup/i.test(target);
  }
  return false;
}

/**
 * Pure: what the correction step does for a drive turn. `correct` means navigate to the
 * sign-in URL and count one attempt; `pause` means attempts are exhausted.
 */
export function planCorrection(
  goal: 'login' | 'signup' | undefined,
  url: string,
  provider: string,
  attempts: number,
): 'none' | 'correct' | 'pause' {
  if (goal !== 'login' || !isAccountCreationPage(url, provider)) return 'none';
  return attempts >= MAX_CORRECTION_ATTEMPTS ? 'pause' : 'correct';
}

/** How long the "create a new account?" question stays open (Req 2.5). */
export const ACCOUNT_QUESTION_TIMEOUT_MS = 10 * 60_000;

const ACCOUNT_MISSING_PATTERNS: RegExp[] = [
  /couldn.?t find (your|an?|that|this) [\w\s]{0,30}account/,
  /could not find (your|an?|that|this) [\w\s]{0,30}account/,
  /no account (found|exists|with|matches|associated)/,
  /(account|user|email|username)[^.\n]{0,40}(does ?n.?t|does not|do not|don.?t) exist/,
  /(isn.?t|is not) (registered|associated with an account)/,
  /we (can.?t|cannot|couldn.?t) find an account/,
];

/** Pure: does the page text say the account being signed in to does not exist? */
export function isAccountMissingText(text: string): boolean {
  const head = text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .slice(0, 1500);
  return ACCOUNT_MISSING_PATTERNS.some((re) => re.test(head));
}

/**
 * Pure: the user's answer to "create a new account?". An account is created only
 * on an exact "yes" (trimmed, case-insensitive) given within the timeout;
 * everything else, including no answer, keeps the node paused.
 */
export function decideAccountCreation(
  answer: string | null | undefined,
  elapsedMs = 0,
): 'create' | 'keepPaused' {
  if (answer == null || elapsedMs > ACCOUNT_QUESTION_TIMEOUT_MS) return 'keepPaused';
  return answer.trim().toLowerCase() === 'yes' ? 'create' : 'keepPaused';
}

/** Rounds of "ask the mailbox" per node before pausing (e.g. a code that never works). */
export const MAX_MAILBOX_ROUNDS = 4;

/** Pure: a plain-language explanation of why the mailbox agent found nothing. */
export function mailFailureText(
  r: MailFetchResult,
  mailbox: string,
  service: string,
  minutes: number,
): string {
  if (r.ok) return '';
  switch (r.reason) {
    case 'notSignedIn':
      return `the ${mailbox} session is signed out, so it couldn't open the inbox`;
    case 'unsupported':
      return `reading codes from this mailbox provider isn't supported yet`;
    case 'tooOld':
      return `it only found older mail from ${service}, nothing sent after the request`;
    case 'noCode':
      return `it opened the newest ${service} mail but couldn't find a code or link in it`;
    case 'error':
      return `it couldn't read the inbox (${r.detail ?? 'unknown error'})`;
    case 'noMessage':
    default:
      return `no mail from ${service} arrived within ${minutes} min`;
  }
}

/** What the orchestrator should do for a pipeline outcome (pure; see `applyOutcome`). */
export type NodeUpdate =
  | {
      /** Ask the mailbox agent for an email code/link; not a user step. */
      status: 'waitingForAgent';
      detail: string;
      request: EmailCodeRequest;
    }
  | {
      status: 'needsHuman';
      humanReason?: HumanReason;
      detail: string;
      /** Hand-off / credentials text for the chat (already posted by the agent via onSay). */
      chatText?: string;
    }
  | { status: 'needsConfig'; humanReason: HumanReason; detail: string }
  | {
      /** Stopped by a rate limit: no usability check, no probe navigation. */
      status: 'rateLimited';
      nodeStatus: 'unverified' | 'failed';
      detail: string;
      retryAt: number;
      mayContinue: boolean;
    }
  | {
      /** Go through the usability check. */
      status: 'check';
      /** True when the agent ran out of turns with no confirmed blocker (Req 7.4: never pause). */
      exhausted: boolean;
      /** Service nodes may continue when not usable; foundation nodes must be usable. */
      mayContinue: boolean;
    };

/** Pure mapping from a DecisionPipelineOutcome to the node status update. */
export function mapOutcomeToNodeUpdate(
  outcome: DecisionPipelineOutcome,
  nodeKind: PipelineNode['kind'],
): NodeUpdate {
  switch (outcome.status) {
    case 'handoff':
      return {
        status: 'needsHuman',
        humanReason: outcome.blockerType,
        detail: humanCardText(outcome.blockerType),
        chatText: outcome.message.chatText,
      };
    case 'credentialsRequest':
      return {
        status: 'needsHuman',
        humanReason: 'credentials',
        detail: humanCardText('credentials'),
        chatText: outcome.message.chatText,
      };
    case 'emailCodeNeeded':
      return {
        status: 'waitingForAgent',
        detail: `asking the mailbox agent for the email ${outcome.request.kind}…`,
        request: outcome.request,
      };
    case 'noKey':
      return {
        status: 'needsConfig',
        humanReason: 'noKey',
        detail: humanCardText('noKey'),
      };
    case 'stopped':
      return { status: 'needsHuman', detail: 'stopped — press Continue to resume' };
    case 'consentRequired':
      return {
        status: 'needsHuman',
        humanReason: 'consent',
        detail: humanCardText('consent'),
        chatText: outcome.message.chatText,
      };
    case 'rateLimited':
      return {
        status: 'rateLimited',
        nodeStatus: outcome.nodeStatus,
        detail: rateLimitDetail(outcome.retryAt, outcome.reason),
        retryAt: outcome.retryAt,
        mayContinue: nodeKind === 'service',
      };
    case 'completed':
      return {
        status: 'check',
        exhausted: outcome.completion === 'exhausted',
        mayContinue: nodeKind === 'service',
      };
  }
}

/** Card detail for a rate-limited node: local retry time and the reason. */
export function rateLimitDetail(retryAt: number, reason: string): string {
  const at = new Date(retryAt);
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  return `rate-limited, retry after ${hhmm} — ${reason}`;
}

export interface UsableResult {
  ok: boolean;
  reason?: string;
}

/**
 * Pure decision core of the completion check. Never ok under an error state or
 * a visible blocker candidate; otherwise ok only when the page looks signed in.
 */
export function decideAccountUsable(
  env: Pick<EnvironmentSnapshot, 'url' | 'blockerCandidates'>,
  errorState: boolean,
  looksSignedIn: boolean,
): UsableResult {
  if (errorState) return { ok: false, reason: 'the page shows an error' };
  if (env.blockerCandidates.length > 0)
    return { ok: false, reason: 'a verification step is required' };
  if (!looksSignedIn) {
    const onAuthFlow =
      /signup|createaccount|create-account|\/signin|login|lifecycle|challenge|verify|consent|gmail\.com\/?$|about\.?/.test(
        env.url.toLowerCase(),
      );
    return {
      ok: false,
      reason: onAuthFlow
        ? 'the signup/verification flow is still open'
        : "I couldn't confirm you're signed in on this page",
    };
  }
  return { ok: true };
}

/**
 * Confirm an account is usable WITHOUT destroying an in-progress registration.
 * A fresh `analyzeEnvironment()` always runs before any ok:true result. We only
 * NAVIGATE AWAY to probe a logged-in URL when the current page already looks
 * signed in; an unfinished flow is never navigated away from.
 */
export async function checkAccountUsable(
  sandbox: BrowserSandbox,
  opts: {
    probeUrl: string | null;
    looksSignedIn: () => Promise<boolean>;
    vision?: boolean;
  },
): Promise<UsableResult> {
  const vision = opts.vision ?? false;
  let env: EnvironmentSnapshot;
  try {
    env = await analyzeEnvironment(sandbox, { vision: false });
  } catch {
    return { ok: false, reason: "I couldn't analyse the page to confirm the account" };
  }
  const errorState = (await sandbox.hasErrorState()).error;
  const signedIn =
    errorState || env.blockerCandidates.length > 0 ? false : await opts.looksSignedIn();
  const first = decideAccountUsable(env, errorState, signedIn);
  if (!first.ok || !opts.probeUrl) return first;

  const before = sandbox.currentUrl();
  try {
    await sandbox.run({ kind: 'navigate', url: opts.probeUrl });
    await sandbox.waitReady();
  } catch {
    return first;
  }
  const url = sandbox.currentUrl().toLowerCase();
  const bounced =
    /login|signin|sign-in|signup|createaccount|lifecycle|challenge|verify|consent/.test(url);
  let after: UsableResult;
  if (bounced) {
    after = { ok: false, reason: 'it redirected back to sign-in / verification when I checked' };
  } else {
    try {
      const env2 = await analyzeEnvironment(sandbox, { vision });
      const err2 = (await sandbox.hasErrorState()).error;
      after = decideAccountUsable(env2, err2, true);
      if (!after.ok)
        after = {
          ok: false,
          reason: 'it redirected back to sign-in / verification when I checked',
        };
    } catch {
      return first;
    }
  }
  if (!after.ok) {
    // Probe says NOT really signed in. Go back so the user isn't stranded.
    try {
      await sandbox.run({ kind: 'navigate', url: before });
      await sandbox.waitReady();
    } catch {
      /* best effort */
    }
  }
  return after;
}
