import {
  buildPipeline,
  generatePassword,
  getService,
  EMAIL_PROVIDERS,
  REGISTRARS,
  brandApplied,
  validateBrandInput,
  type AgentToUi,
  type BrandSetupInput,
  type Handle,
  type HumanReason,
  type PipelineNode,
  type PipelineNodeView,
  type PreparationConfig,
  type ServiceId,
  type SessionStatusKind,
  type StatusValue,
} from '@pmh/core';
import type { SandboxManager } from '../sandbox/manager.js';
import type { BrowserSandbox } from '../sandbox/browserSandbox.js';
import { analyzeEnvironment } from './decision/analysis.js';
import type { TraceLogger } from '../debug/trace.js';
import { DecisionPipelineAgent } from './decision/pipeline.js';
import { createDecisionLogger } from './decision/decisionLog.js';
import { humanCardText } from './decision/handoff.js';
import { canAttempt } from './decision/rateLimit.js';
import { parseAutoConsentCommand } from './autoConsentCommand.js';
import type {
  ConsentGrant,
  ConsentStep,
  DecisionPipelineOutcome,
  EmailCodeRequest,
  EnvironmentSnapshot,
  LlmClient,
} from './decision/types.js';
import { createOpenAiLlmClient } from './decision/llmClient.js';
import { SessionRegistry, type ResumeStage } from './sessionRegistry.js';
import { reconcileAccount } from '../debug/reconcile.js';
import {
  EmailCodeReader,
  maskCode,
  pollForEmailCode,
  type EmailCodeSource,
  type MailFetchResult,
  type PollOptions,
} from './emailCode.js';
import { hasAuthMarker } from '../sandbox/authProbe.js';
import { verifyAuthAfter } from '../sandbox/authCheck.js';
import { BRAND_RUN_TASK_ID, brandTaskId, selectBrandSettingsUrl } from './brandSettings.js';
import {
  SubmitGuard,
  sandboxPageState,
  type PageState,
  type SubmitGuardState,
  type SubmitGuardTimer,
} from '../sandbox/submitGuard.js';
import { SUBMIT_UNKNOWN_NOTE, isPhoneCodeContext, type SubmitGate } from './decision/pipeline.js';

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
function toAddress(login: string | undefined, provider: PreparationConfig['email']): string | undefined {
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
  return toAddress(prep.emailLogin, prep.email) ?? toAddress(emailNodeCredential?.login, prep.email);
}

/** Max time to open a sign-in page before the node is marked failed (Req 1.8). */
const SIGNIN_OPEN_TIMEOUT_MS = 30_000;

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
  const head = text.toLowerCase().replace(/[\u2018\u2019]/g, "'").slice(0, 1500);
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

/** Sign-in (NOT signup) URLs per email provider, used when goal=login. */
const EMAIL_SIGNIN_URL: Record<string, string> = {
  gmail: 'https://accounts.google.com/signin/v2/identifier?service=mail',
  microsoft: 'https://login.live.com/',
  proton: 'https://account.proton.me/login',
  custom: 'https://accounts.google.com/signin',
};

/**
 * The real human SIGN-UP / SIGN-IN pages per service. The service catalog's
 * checkProbe.urlTemplate is an API/profile URL (e.g. api.github.com/users/…),
 * which is NOT a page to register on — using it gave "Not Found". These are the
 * correct pages for the agent to open per goal.
 */
const SERVICE_URLS: Record<string, { signup: string; signin: string }> = {
  github: { signup: 'https://github.com/signup', signin: 'https://github.com/login' },
  gitlab: { signup: 'https://gitlab.com/users/sign_up', signin: 'https://gitlab.com/users/sign_in' },
  x: { signup: 'https://x.com/i/flow/signup', signin: 'https://x.com/i/flow/login' },
  telegram: { signup: 'https://my.telegram.org/auth', signin: 'https://my.telegram.org/auth' },
  reddit: { signup: 'https://www.reddit.com/register/', signin: 'https://www.reddit.com/login/' },
  instagram: { signup: 'https://www.instagram.com/accounts/emailsignup/', signin: 'https://www.instagram.com/accounts/login/' },
  facebook: { signup: 'https://www.facebook.com/r.php', signin: 'https://www.facebook.com/login/' },
  linkedin: { signup: 'https://www.linkedin.com/signup', signin: 'https://www.linkedin.com/login' },
  tiktok: { signup: 'https://www.tiktok.com/signup', signin: 'https://www.tiktok.com/login' },
  youtube: { signup: 'https://accounts.google.com/signup', signin: 'https://accounts.google.com/signin' },
  spotify: { signup: 'https://www.spotify.com/signup', signin: 'https://accounts.spotify.com/en/login' },
  twitch: { signup: 'https://www.twitch.tv/signup', signin: 'https://www.twitch.tv/login' },
  discord: { signup: 'https://discord.com/register', signin: 'https://discord.com/login' },
  pinterest: { signup: 'https://www.pinterest.com/', signin: 'https://www.pinterest.com/login/' },
  npm: { signup: 'https://www.npmjs.com/signup', signin: 'https://www.npmjs.com/login' },
  dockerhub: { signup: 'https://hub.docker.com/signup', signin: 'https://hub.docker.com/login' },
  pypi: { signup: 'https://pypi.org/account/register/', signin: 'https://pypi.org/account/login/' },
  medium: { signup: 'https://medium.com/m/signin', signin: 'https://medium.com/m/signin' },
  devto: { signup: 'https://dev.to/enter', signin: 'https://dev.to/enter' },
  producthunt: { signup: 'https://www.producthunt.com/', signin: 'https://www.producthunt.com/' },
};

/** Sender domain per service, for the mailbox search ("from:instagram.com"). */
const SERVICE_MAIL_DOMAIN: Record<string, string> = {
  github: 'github.com',
  gitlab: 'gitlab.com',
  x: 'x.com',
  telegram: 'telegram.org',
  reddit: 'reddit.com',
  instagram: 'instagram.com',
  facebook: 'facebook.com',
  linkedin: 'linkedin.com',
  tiktok: 'tiktok.com',
  youtube: 'google.com',
  spotify: 'spotify.com',
  twitch: 'twitch.tv',
  discord: 'discord.com',
  pinterest: 'pinterest.com',
  npm: 'npmjs.com',
  dockerhub: 'docker.com',
  pypi: 'pypi.org',
  medium: 'medium.com',
  devto: 'dev.to',
  producthunt: 'producthunt.com',
};

/** Rounds of "ask the mailbox" per node before pausing (e.g. a code that never works). */
export const MAX_MAILBOX_ROUNDS = 4;

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** Pure: "14:42" in local time, or '' when unknown. */
function hhmm(at: number | null): string {
  if (at === null || !Number.isFinite(at)) return '';
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Pure: a plain-language explanation of why the mailbox agent found nothing. */
export function mailFailureText(r: MailFetchResult, mailbox: string, service: string, minutes: number): string {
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
function rateLimitDetail(retryAt: number, reason: string): string {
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
  if (env.blockerCandidates.length > 0) return { ok: false, reason: 'a verification step is required' };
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
  const signedIn = errorState || env.blockerCandidates.length > 0 ? false : await opts.looksSignedIn();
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
  const bounced = /login|signin|sign-in|signup|createaccount|lifecycle|challenge|verify|consent/.test(url);
  let after: UsableResult;
  if (bounced) {
    after = { ok: false, reason: 'it redirected back to sign-in / verification when I checked' };
  } else {
    try {
      const env2 = await analyzeEnvironment(sandbox, { vision });
      const err2 = (await sandbox.hasErrorState()).error;
      after = decideAccountUsable(env2, err2, true);
      if (!after.ok) after = { ok: false, reason: 'it redirected back to sign-in / verification when I checked' };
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

/**
 * Orchestrates the foundation-first registration pipeline:
 *   email  ->  registrar (if domains)  ->  services (priority order)
 *
 * Runs nodes SEQUENTIALLY. For each node it opens a backend sandbox (kept open
 * for live view / manual control), navigates to the node's URL, and performs
 * platform-allowed prep. When a human is needed it PAUSES the node ("needsHuman")
 * and waits for pipelineUserCompleted. Later foundation sessions (email) can be
 * reused by the agent to fetch verification codes.
 */
export class PipelineOrchestrator {
  private nodes: PipelineNode[] = [];
  private status = new Map<string, PipelineNodeView>();
  private cursor = 0;
  private running = false;
  private waiting: string | null = null; // nodeId currently awaiting the human
  /** Email provider id for this run (used to pick the readiness-probe URL). */
  private emailId: string | undefined;

  /** True while the user has paused the agent from the chat ("stop"). */
  private paused = false;
  /** nodeId currently being driven (for chat commands targeting it). */
  private activeNodeId: string | null = null;
  /**
   * Per-node override set from the chat, e.g. switch the goal to "login" with
   * provided credentials instead of registering. The agent reads this.
   */
  private override = new Map<string, { goal: 'login'; login?: string; password?: string; note?: string }>();
  /** A free-text hint from the chat to inject into the next agent turn. */
  private hint = new Map<string, string>();
  /** nodeId -> sign-in corrections made after landing on an account-creation page. */
  private correctionAttempts = new Map<string, number>();
  /** nodeId -> open "account doesn't exist, create one?" question. */
  private pendingCreate = new Map<string, { askedAt: number; timer: ReturnType<typeof setTimeout> }>();
  /** Nodes where the user explicitly said "yes" to creating a new account. */
  private createApproved = new Set<string>();
  /**
   * One DecisionPipelineAgent per node, so the agent remembers its last
   * hand-off across drives (resume re-verification, Req 5.9) without passing
   * `resumeFrom` explicitly.
   */
  private agents = new Map<string, DecisionPipelineAgent>();
  /**
   * Consent steps a node is paused on (nodeId -> step). In memory only: after
   * an agent restart the user confirms again.
   */
  private pendingConsent = new Map<string, ConsentStep>();

  /** nodeIds currently under Manual_Control: the agent issues no actions to them. */
  private manualControl = new Set<string>();
  /** Goal recorded at takeover, restored on hand-back. */
  private manualGoalAtTakeover = new Map<string, 'login' | 'signup'>();
  /** Override entry (identifier/password) recorded at takeover, restored on hand-back. */
  private manualOverrideAtTakeover = new Map<
    string,
    { goal: 'login'; login?: string; password?: string; note?: string } | undefined
  >();

  /**
   * One form-submit guard per node (= per Workspace), created on the node's
   * first submit and disposed when the node ends (Req 2.9, 5.11, 5.12).
   */
  private submitGuards = new Map<string, SubmitGuard>();
  /** Nodes paused until the user confirms an undetermined submission. */
  private awaitingSubmitConfirm = new Set<string>();
  /** Test seam: timer for the guards' 30 s result window. */
  submitGuardTimer: SubmitGuardTimer | undefined;

  /**
   * Test seam: the mailbox agent's reader. Default: an EmailCodeReader on the
   * email node's LIVE Workspace session (new tab, read-only).
   */
  mailReader: EmailCodeSource | undefined;
  /** Test seam: polling (timeout ~3 min, every ~10 s). */
  mailPoll: PollOptions = {};

  /**
   * Nodes waiting on the mailbox agent (or paused after it found nothing):
   * the request, when it was made, codes already tried, and how many rounds ran.
   */
  private mailRequests = new Map<
    string,
    { request: EmailCodeRequest; since: number; tried: string[]; rounds: number; state: 'asking' | 'unresolved' | 'answered' }
  >();
  /** Code handed to a node's next drive as `facts.emailCode`. */
  private pendingEmailCode = new Map<string, string>();

  private readonly registry: SessionRegistry;

  /** Where events go. Mutable so a RECONNECTED UI starts receiving them. */
  private send: (e: AgentToUi) => void;

  constructor(
    private readonly manager: SandboxManager,
    send: (e: AgentToUi) => void,
    private readonly llm: { openAiApiKey: string | null; openAiModel: string; reasoningEffort?: string; vision?: boolean } = {
      openAiApiKey: null,
      openAiModel: 'gpt-4o-mini',
    },
    private readonly dataDir = '.pmh',
    /** Debug trace; when present the Decision_Log is written to it. */
    private readonly trace?: TraceLogger,
  ) {
    this.send = send;
    this.registry = new SessionRegistry(dataDir);
  }

  /** nodeId -> the URL to open for that node. */
  private urlForNode(node: PipelineNode, prep: PreparationConfig, handle: Handle): string {
    // When the node's goal is LOGIN (user gave existing creds / asked to sign
    // in), open the provider's SIGN-IN page — not the signup page. Otherwise the
    // agent lands on the registration form and tries to create a new account.
    const loggingIn = this.override.get(node.id)?.goal === 'login';

    if (node.kind === 'email') {
      if (loggingIn) {
        const signIn = EMAIL_SIGNIN_URL[prep.email];
        if (signIn) return signIn;
      }
      return EMAIL_PROVIDERS.find((e) => e.id === prep.email)?.url || 'about:blank';
    }
    if (node.kind === 'registrar') {
      return REGISTRARS.find((r) => r.id === prep.registrar)?.url || 'about:blank';
    }
    // Service node: open the real signup/signin PAGE (not the API/profile URL
    // from the check probe, which is "Not Found" as a page).
    if (node.service && SERVICE_URLS[node.service]) {
      const urls = SERVICE_URLS[node.service]!;
      return loggingIn ? urls.signin : urls.signup;
    }
    // Fallback: derive the site origin from the probe URL (never the API host).
    const svc = node.service ? getService(node.service) : undefined;
    const tmpl = svc?.checkProbe?.urlTemplate ?? '';
    const base = tmpl.replace(/\{handle\}.*$/, '').replace('api.', 'www.');
    return base.startsWith('http') ? base : 'about:blank';
  }

  /** The key the UI uses to open a live view for this node. */
  private viewKey(node: PipelineNode): string {
    return node.kind === 'service' && node.service ? node.service : node.id;
  }

  /**
   * The SandboxManager Workspace (= one persistent Chrome profile) for a node.
   *
   * Decision: a Workspace is one user's browser identity for one pipeline slot
   * (a service, or a foundation role such as `foundation:email`). Each slot
   * keeps its own profile, so cookies never cross services (github vs
   * instagram), and the id is built only from stable inputs: the run's
   * `PreparationConfig.workspaceId` and the slot (the service id or the
   * foundation role). It never includes a run id, the node's queue position or
   * a timestamp, so the same user + slot gets the same profile across runs,
   * restarts and reorders (Req 1.1, 1.10).
   *
   * - No `workspaceId` (or "default"): the id is the bare slot, e.g. `github`.
   *   That is the same profile directory the agent used before Workspaces, so
   *   existing logged-in profiles on disk stay in use.
   * - Otherwise: `${workspaceId}__${slot}`, e.g. `alice__github`. Slots never
   *   contain `__`, so these ids cannot collide with the default ones.
   */
  private workspaceIdFor(node: PipelineNode): string {
    const slot = this.viewKey(node);
    const ws = this.workspace;
    return ws && ws !== DEFAULT_WORKSPACE ? `${ws}__${slot}` : slot;
  }

  /** The run's Workspace (user) id from PreparationConfig; undefined = default. */
  private workspace: string | undefined;

  /**
   * Map a UI view key to its Workspace id, for the server's live view and
   * navigation bar. `opened` is true once the node's session has been started
   * in this run (not still queued), so a Reconnect may Restore it (Req 2.7).
   * Returns null for an unknown view key.
   */
  workspaceForView(viewKey: string): { workspaceId: string; opened: boolean } | null {
    const node = this.nodes.find((n) => this.viewKey(n) === viewKey);
    if (!node) return null;
    const status = this.status.get(node.id)?.status;
    return { workspaceId: this.workspaceIdFor(node), opened: status !== undefined && status !== 'queued' };
  }

  /** Reconnect to the node's live sandbox, or Restore it from its Workspace profile. */
  private async openSandbox(node: PipelineNode, restoreFrom?: Parameters<SandboxManager['reconnectOrRestore']>[1]) {
    return (await this.manager.reconnectOrRestore(this.workspaceIdFor(node), restoreFrom)).sandbox;
  }

  /** The node's form-submit guard, created on first use. */
  private submitGuardFor(node: PipelineNode): SubmitGuard {
    let guard = this.submitGuards.get(node.id);
    if (guard) return guard;
    const viewKey = this.viewKey(node);
    const pageState = (): PageState | null => {
      const sandbox = this.manager.get(this.workspaceIdFor(node));
      return sandbox ? sandboxPageState(sandbox) : null;
    };
    guard = new SubmitGuard({
      getPageState: pageState,
      ...(this.submitGuardTimer ? { timer: this.submitGuardTimer } : {}),
      // Before a repeated submit is evaluated, the UI gets the page state (Req 2.9).
      onPageStateReport: (s) => {
        if (s && !this.reportingReconnect) this.sendPageState(viewKey, s, this.submitGuards.get(node.id)?.getState() ?? 'idle');
      },
      // No result within 30 s: never re-submit, ask the user (Req 5.12).
      onUndetermined: (s) => this.send(submitUnknownEvent(viewKey, s)),
    });
    this.submitGuards.set(node.id, guard);
    return guard;
  }

  /** The DecisionPipelineAgent's view of the node's guard. */
  private submitGateFor(node: PipelineNode): SubmitGate {
    return {
      allow: () => {
        const d = this.submitGuardFor(node).submit();
        if (d.allowed) return 'allowed';
        return d.reason === 'undetermined' ? 'blocked' : 'wait';
      },
      resolve: (outcome) => {
        this.submitGuards.get(node.id)?.resolve(outcome);
      },
    };
  }

  private disposeSubmitGuard(nodeId: string): void {
    this.submitGuards.get(nodeId)?.dispose();
    this.submitGuards.delete(nodeId);
    this.awaitingSubmitConfirm.delete(nodeId);
  }

  private reportingReconnect = false;

  private sendPageState(viewKey: string, s: PageState, submitState: SubmitGuardState): void {
    this.send({ type: 'sandboxPageState', service: viewKey, url: s.url, frame: s.frame, submitState });
  }

  /**
   * Reconnect of a live view: tell the node's guard (it never resets or
   * re-submits) and return the current page state + guard state for the UI
   * (Req 2.9). Null for an unknown view key or a node without a sandbox.
   */
  reconnectView(viewKey: string): (PageState & { submitState: SubmitGuardState }) | null {
    const node = this.nodes.find((n) => this.viewKey(n) === viewKey);
    if (!node) return null;
    const sandbox = this.manager.get(this.workspaceIdFor(node));
    const guard = this.submitGuards.get(node.id);
    let state: PageState | null = sandbox ? sandboxPageState(sandbox) : null;
    if (guard) {
      // The caller sends the report on its own connection.
      this.reportingReconnect = true;
      try {
        state = guard.reconnect() ?? state;
      } finally {
        this.reportingReconnect = false;
      }
    }
    if (!state) return null;
    return { ...state, submitState: guard?.getState() ?? 'idle' };
  }

  /**
   * The user's answer about an undetermined submission. Unblocks the guard and
   * resumes a node that was paused for this answer.
   */
  async confirmSubmitOutcome(
    viewKey: string,
    outcome: 'accepted' | 'rejected',
    handle: Handle,
    prep: PreparationConfig,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const node = this.nodes.find((n) => this.viewKey(n) === viewKey);
    if (!node) return { ok: false, error: `Unknown view ${viewKey}` };
    const guard = this.submitGuards.get(node.id);
    if (!guard || !guard.confirmByUser(outcome)) {
      return { ok: false, error: `No submission of ${node.displayName} is waiting for confirmation` };
    }
    this.sayToChat(
      outcome === 'accepted'
        ? `Thanks — the ${node.displayName} submission went through. Continuing from the current page.`
        : `Thanks — the ${node.displayName} submission didn't go through. I'll look at the page again before doing anything.`,
      viewKey,
    );
    if (this.awaitingSubmitConfirm.delete(node.id) && !this.paused && !this.manualControl.has(node.id)) {
      void this.resumeNode(node, handle, prep);
    }
    return { ok: true };
  }

  private setStatus(node: PipelineNode, status: SessionStatusKind, detail: string): void {
    // The node ended: its form-submit guard goes with it.
    if (status === 'done' || status === 'failed') this.disposeSubmitGuard(node.id);
    const view: PipelineNodeView = {
      nodeId: node.id,
      kind: node.kind,
      displayName: node.displayName,
      viewKey: this.viewKey(node),
      status,
      detail,
    };
    this.status.set(node.id, view);
    this.send({ type: 'pipelineNode', node: view });
    // Completion milestones get a friendly human line in the chat; per-field
    // working updates stay on the card only (no low-level noise in chat).
    if (status === 'done') {
      this.sayToChat(`✅ Finished with ${node.displayName}.`, this.viewKey(node));
    } else if (status === 'failed') {
      this.sayToChat(`⚠️ I hit a problem with ${node.displayName}: ${detail}`, this.viewKey(node));
    }
  }

  /** Send a human, first-person message to the chat sidebar. */
  private sayToChat(message: string, viewKey?: string): void {
    this.send({
      type: 'agentMessage',
      role: 'status',
      text: message,
      ...(viewKey ? { viewKey } : {}),
      at: Date.now(),
    });
  }

  private snapshot(): void {
    this.send({ type: 'pipeline', nodes: this.nodes.map((n) => this.status.get(n.id)!) });
  }

  async launch(
    handle: Handle,
    prep: PreparationConfig,
    services: ServiceId[],
    domains: string[],
  ): Promise<void> {
    this.emailId = prep.email;
    this.workspace = prep.workspaceId;
    // Persist the run params so the pipeline can be rebuilt after a restart.
    await this.registry.saveRun({ handle, preparation: prep, services, domains });
    const names: Record<ServiceId, string> = {};
    for (const s of services) names[s] = getService(s)?.displayName ?? s;

    this.nodes = buildPipeline(prep, services, names, domains.length > 0);

    // If the user provided existing mailbox credentials, set the email node's
    // goal to LOGIN UP FRONT — before any navigation — so urlForNode opens the
    // sign-in page instead of the signup page.
    const emailGoal = resolveEmailGoal(prep);
    if (emailGoal.goal === 'login') {
      const emailNode = this.nodes.find((n) => n.kind === 'email');
      if (emailNode) {
        this.override.set(emailNode.id, {
          goal: 'login',
          ...(emailGoal.identifier ? { login: emailGoal.identifier } : {}),
          ...(prep.emailLogin && prep.emailPassword ? { password: prep.emailPassword } : {}),
          note: 'existing mailbox from Preparation',
        });
      }
    }
    // Seed all nodes as queued.
    for (const n of this.nodes) {
      this.status.set(n.id, {
        nodeId: n.id,
        kind: n.kind,
        displayName: n.displayName,
        viewKey: this.viewKey(n),
        status: 'queued',
        detail: 'waiting its turn',
      });
    }
    this.snapshot();

    this.cursor = 0;
    this.running = true;
    await this.runFrom(handle, prep);
  }

  /** The URL store so resume can re-navigate; keyed by nodeId. */
  private nodeUrl = new Map<string, string>();

  /** In-memory cache of the password for each node (mirror of the registry). */
  private nodePassword = new Map<string, string>();

  /**
   * The STABLE password for this node's account. Resolution order:
   *   1) in-memory cache (this run),
   *   2) the persisted session on disk (previous run / restart),
   *   3) generate once, then persist it immediately.
   * This guarantees the SAME password is reused across retries/restarts, so we
   * never type a new password into an account that was created with the old one.
   */
  private async passwordFor(handle: Handle, node: PipelineNode): Promise<string> {
    const cached = this.nodePassword.get(node.id);
    if (cached) return cached;

    const saved = await this.registry.get(handle, node.id);
    if (saved?.password) {
      this.nodePassword.set(node.id, saved.password);
      return saved.password;
    }

    const pw = generatePassword(20);
    this.nodePassword.set(node.id, pw);
    // Persist right away so a crash before the next persistNode still keeps it.
    await this.registry.upsert(handle, node.id, {
      viewKey: this.viewKey(node),
      kind: node.kind,
      displayName: node.displayName,
      password: pw,
      login: handle,
    });
    return pw;
  }

  /** Surface the generated login + password to the UI for export (Registry). */
  private async emitCredential(node: PipelineNode, login: Handle): Promise<void> {
    this.send({
      type: 'pipelineCredential',
      nodeId: node.id,
      viewKey: this.viewKey(node),
      displayName: node.displayName,
      login,
      password: await this.passwordFor(login, node),
    });
  }

  /** The run's mailbox address (see `resolveAccountEmail`), using the email node's recorded login. */
  private async accountEmail(handle: Handle, prep: PreparationConfig): Promise<string | undefined> {
    const emailNode = this.nodes.find((n) => n.kind === 'email');
    let login = emailNode ? this.override.get(emailNode.id)?.login : undefined;
    if (!login && emailNode) login = (await this.registry.get(handle, emailNode.id))?.mailboxLogin;
    return resolveAccountEmail(prep, login ? { login } : undefined);
  }

  private async runFrom(handle: Handle, prep: PreparationConfig): Promise<void> {
    while (this.cursor < this.nodes.length) {
      const node = this.nodes[this.cursor]!;
      const viewKey = this.viewKey(node);

      // Backoff_Window: do not open, navigate or drive a rate-limited node.
      if (await this.backoffGate(node, handle)) {
        if (node.kind === 'service') {
          this.cursor += 1;
          continue;
        }
        this.waiting = node.id; // foundation: the run waits on it
        return;
      }

      // Manual_Control: the user drives this node; open/navigate nothing.
      if (this.manualControl.has(node.id)) {
        this.waiting = node.id;
        return;
      }

      // Goal is login but there is no account identifier: do not navigate, report,
      // and leave the node in its prior state (Req 1.9).
      if (this.blockedForNoIdentifier(node, prep)) {
        this.waiting = node.id;
        return;
      }

      this.setStatus(node, 'opening', 'opening isolated session…');
      const label =
        node.kind === 'email'
          ? `Setting up your mailbox (${node.displayName})`
          : node.kind === 'registrar'
            ? `Opening your domain registrar (${node.displayName})`
            : `Registering on ${node.displayName}`;
      this.sayToChat(`${label}…`, this.viewKey(node));

      // Restore a saved session (cookies/storageState) if we have one on disk,
      // so a restart/crash resumes the SAME authenticated session.
      const saved = await this.registry.get(handle, node.id);
      const sandbox = await this.openSandbox(
        node,
        saved?.storageState
          ? ({ sessionId: viewKey, service: viewKey, storageState: saved.storageState, lastUrl: saved.lastUrl ?? '' } as never)
          : undefined,
      );

      const url = this.urlForNode(node, prep, handle);
      this.nodeUrl.set(node.id, url);
      if (url.startsWith('http')) {
        this.setStatus(node, 'working', `opening ${url}`);
        if (this.override.get(node.id)?.goal === 'login') {
          if (!(await this.openSignInPage(node, url, sandbox))) {
            this.waiting = node.id;
            return;
          }
        } else {
          await sandbox.run({ kind: 'navigate', url });
          await sandbox.waitReady();
        }
      }

      // Reconcile the TRUE state before acting: does the account already exist
      // (maybe the user finished it, or a previous run did)? Are we logged in?
      // This lets the agent skip registration and avoids re-doing done work.
      await this.reconcileNode(node, handle, sandbox);

      const pause = await this.advanceNode(node, viewKey, handle, prep, sandbox);
      // Persist whatever state we reached (session + stage) for restart-safety.
      await this.persistNode(node, handle, sandbox);
      if (pause) return; // paused for a genuine human action
      this.cursor += 1;
    }

    this.running = false;
  }

  /**
   * True (after reporting an error) when the node's goal is `login` on the email
   * node but no account identifier is available. Does not touch node state.
   */
  private blockedForNoIdentifier(node: PipelineNode, prep: PreparationConfig): boolean {
    const ov = this.override.get(node.id);
    if (ov?.goal !== 'login' || node.kind !== 'email') return false;
    if (ov.login || resolveEmailGoal(prep).identifier) return false;
    this.sayToChat(
      `⚠️ No account identifier is available for ${node.displayName}, so I can't open its sign-in page. Give me the email address to sign in with.`,
      this.viewKey(node),
    );
    return true;
  }

  /**
   * Open a sign-in URL with a 30 s limit. On failure the node is marked failed
   * with a provider-named error; the `login` goal and override values are kept.
   */
  private async openSignInPage(
    node: PipelineNode,
    url: string,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          await sandbox.run({ kind: 'navigate', url });
          await sandbox.waitReady();
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), SIGNIN_OPEN_TIMEOUT_MS);
        }),
      ]);
      return true;
    } catch {
      this.setStatus(node, 'failed', `sign-in page unreachable: could not open the ${node.displayName} sign-in page`);
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Reconcile a node's true state before driving it. Updates the durable record
   * (authenticated / accountExists / resumeStage) and surfaces it to the UI, so
   * the agent continues intelligently instead of blindly re-registering.
   */
  private async reconcileNode(
    node: PipelineNode,
    handle: Handle,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<void> {
    const service = node.kind === 'service' && node.service ? node.service : node.id;
    let accountExists = false;
    let authenticated = false;
    let resumeStage: ResumeStage = 'registration';

    try {
      // A logged-in marker means we already have an authenticated session here.
      authenticated = await hasAuthMarker(sandbox);

      // For publicly-checkable services, reconcile against the real account.
      if (node.kind === 'service' && node.service) {
        const rec = await reconcileAccount(handle, node.service, { sandbox });
        accountExists = rec.accountExists || authenticated;
        resumeStage = rec.resumeStage as ResumeStage;
        if (rec.accountExists) {
          this.setStatus(node, 'working', 'account already exists — continuing from setup, not re-registering');
        }
      } else if (authenticated) {
        accountExists = true;
        resumeStage = 'brandSetup';
      }
    } catch {
      /* reconciliation is best-effort */
    }

    await this.registry.upsert(handle, node.id, {
      viewKey: this.viewKey(node),
      kind: node.kind,
      displayName: node.displayName,
      authenticated,
      accountExists,
      resumeStage,
      lastUrl: sandbox.currentUrl(),
    });

    // Reflect auth/account state on the node view.
    const prev = this.status.get(node.id);
    if (prev) {
      this.status.set(node.id, { ...prev, authenticated, accountExists, resumeStage });
      this.send({ type: 'pipelineNode', node: this.status.get(node.id)! });
    }
  }

  /** Persist the node's current session (storageState + url + stage). */
  private async persistNode(
    node: PipelineNode,
    handle: Handle,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<void> {
    try {
      const snap = await sandbox.snapshot();
      const authenticated =
        (await sandbox.hasSelector("a[href*='logout' i]")) ||
        (await sandbox.hasSelector("a[href*='signout' i]")) ||
        (await sandbox.hasSelector("[data-testid*='profile' i]"));
      const pw = this.nodePassword.get(node.id);
      await this.registry.upsert(handle, node.id, {
        viewKey: this.viewKey(node),
        kind: node.kind,
        displayName: node.displayName,
        storageState: snap.storageState,
        lastUrl: snap.lastUrl,
        authenticated,
        // A sign-in override's login is the account's real login; keep it.
        login: this.override.get(node.id)?.login ?? handle,
        ...(node.kind === 'email' && this.override.get(node.id)?.login
          ? { mailboxLogin: this.override.get(node.id)!.login }
          : {}),
        // Only persist the password when we have one — never overwrite a saved
        // password with undefined.
        ...(pw ? { password: pw } : {}),
      });
    } catch {
      /* snapshot can fail if the context closed; non-fatal */
    }
  }

  /**
   * Drive a single node as far as the agent can WITHOUT the user: fill known
   * non-secret fields, click Next/Continue, repeat. Only pause when there's a
   * genuine blocker — CAPTCHA, an SMS/OTP code, a password, or a required field
   * the agent has no data for and no Next to move past. Returns true if paused.
   */
  private async advanceNode(
    node: PipelineNode,
    viewKey: string,
    handle: Handle,
    prep: PreparationConfig,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
    resuming = false,
    /** One-shot consent grant from "✓ I did it"; lives for this drive only. */
    consentGrant?: ConsentGrant,
  ): Promise<boolean> {
    this.activeNodeId = node.id;

    // The user paused me from the chat — don't act until they say continue.
    if (this.paused) {
      this.setStatus(node, 'needsHuman', 'paused by you — say "continue" in chat to resume');
      this.waiting = node.id;
      return true;
    }

    // The user took over this node: the agent stays silent until hand-back.
    if (this.manualControl.has(node.id)) {
      this.waiting = node.id;
      return true;
    }

    await sandbox.waitReady();

    // If the user provided EXISTING mailbox credentials in Preparation, the
    // email node's goal is to SIGN IN (not create). Seed the override once.
    const emailGoal = node.kind === 'email' ? resolveEmailGoal(prep) : undefined;
    if (
      emailGoal?.goal === 'login' &&
      emailGoal.identifier &&
      !this.override.has(node.id) &&
      !this.createApproved.has(node.id)
    ) {
      const pw = prep.emailLogin && prep.emailPassword ? { password: prep.emailPassword } : {};
      this.override.set(node.id, {
        goal: 'login',
        login: emailGoal.identifier,
        ...pw,
        note: 'user provided existing mailbox in Preparation',
      });
      await this.registry.upsert(handle, node.id, {
        viewKey,
        kind: node.kind,
        displayName: node.displayName,
        login: emailGoal.identifier,
        mailboxLogin: emailGoal.identifier,
        ...pw,
      });
    }

    // A chat override: the user asked to SIGN IN with given credentials instead
    // of registering. Fill the login form with their creds and let the agent
    // drive it; this takes priority over the default "create account" goal.
    const ov = this.override.get(node.id);

    // Goal is login but we're on the provider's account-creation page: go back to
    // the sign-in page (counted), or pause for the user after too many tries.
    if (ov?.goal === 'login') {
      const provider = node.kind === 'email' ? prep.email : node.service;
      const signInUrl =
        node.kind === 'email' ? EMAIL_SIGNIN_URL[prep.email] : node.service ? SERVICE_URLS[node.service]?.signin : undefined;
      if (provider && signInUrl) {
        for (;;) {
          const attempts = this.correctionAttempts.get(node.id) ?? 0;
          const plan = planCorrection(ov.goal, sandbox.currentUrl(), provider, attempts);
          if (plan === 'none') {
            this.correctionAttempts.delete(node.id);
            break;
          }
          if (plan === 'pause') {
            this.setStatus(
              node,
              'needsHuman',
              `I couldn't reach the ${node.displayName} sign-in page — manual action is needed. Navigate to it, then continue.`,
            );
            this.waiting = node.id;
            return true;
          }
          this.correctionAttempts.set(node.id, attempts + 1);
          if (!(await this.openSignInPage(node, signInUrl, sandbox))) {
            this.waiting = node.id;
            return true;
          }
        }
      }
    }

    // The agent uses its STABLE per-account password (restored from disk if this
    // is a retry/restart, generated once otherwise) and surfaces it for export.
    // A chat override can replace the password with a user-provided one (login).
    const password = ov?.password ?? (await this.passwordFor(handle, node));
    if (!ov) await this.emitCredential(node, handle);

    // Pull any one-shot hint the user gave in chat for this node.
    const hint = this.hint.get(node.id);
    this.hint.delete(node.id);

    // Hand the page to the DecisionPipelineAgent: it analyses the real page,
    // plans actions, applies them, and only hands off after a verified blocker.
    // One agent instance per node so it remembers its last hand-off (resume
    // re-verification); it is reused across drives of the same node.
    let agent = this.agents.get(node.id);
    if (!agent) {
      agent = this.createAgent(node);
      this.agents.set(node.id, agent);
    }

    // The run's mailbox address for "Email" / "Mobile number or email" fields.
    // The email node itself uses its sign-in identifier (override) instead.
    const email = node.kind === 'email' ? prep.existingEmail : await this.accountEmail(handle, prep);
    // The code the mailbox agent read for this node, for this drive only.
    const emailCode = this.pendingEmailCode.get(node.id);
    this.pendingEmailCode.delete(node.id);

    const outcome = await agent.drive(
      sandbox,
      prep.profile,
      {
        password,
        nodeId: node.id,
        serviceName: node.displayName,
        resuming,
        ...(ov ? { goal: ov.goal, ...(ov.login ? { username: ov.login } : {}) } : {}),
        ...(hint ? { hint } : {}),
        ...(node.kind === 'service' && !ov?.login ? { username: handle } : {}),
        ...(email ? { email } : {}),
        ...(consentGrant ? { consentGrant } : {}),
        ...(prep.autoConsent === true ? { autoConsent: true } : {}),
        ...(emailCode ? { emailCode } : {}),
      },
    );

    // Sign-in failed because the provider says the account doesn't exist: pause
    // and ask the user; never create an account without an explicit "yes".
    if (ov?.goal === 'login' && outcome.status !== 'stopped' && outcome.status !== 'noKey') {
      if (isAccountMissingText(await sandbox.visibleText())) {
        this.askCreateAccount(node, viewKey);
        return true;
      }
    }

    // A drive that reached the page without a rate limit ends any old backoff.
    if (outcome.status !== 'rateLimited' && outcome.status !== 'noKey' && outcome.status !== 'stopped') {
      await this.clearBackoff(node, handle);
    }

    return await this.applyOutcome(node, viewKey, handle, prep, sandbox, outcome);
  }

  /** Pause the node and ask whether to create a new account (10 min to answer). */
  private askCreateAccount(node: PipelineNode, viewKey: string): void {
    const old = this.pendingCreate.get(node.id);
    if (old) clearTimeout(old.timer);
    const timer = setTimeout(() => {
      if (this.pendingCreate.get(node.id)?.timer !== timer) return;
      this.pendingCreate.delete(node.id);
      this.sayToChat(`No answer — I'll keep ${node.displayName} paused and won't create an account.`, viewKey);
    }, ACCOUNT_QUESTION_TIMEOUT_MS);
    timer.unref?.();
    this.pendingCreate.set(node.id, { askedAt: Date.now(), timer });
    this.setStatus(node, 'needsHuman', 'no such account — waiting for your answer: create a new one?');
    this.waiting = node.id;
    this.sayToChat(
      `${node.displayName} says this account doesn't exist. Do you want me to create a new account? Reply "yes" to create one; anything else keeps me paused.`,
      viewKey,
    );
  }

  /**
   * Backoff_Window gate. Returns true (and keeps the node's rate-limit status
   * and detail on the card) while `now < rateLimitedUntil`; the caller must
   * then not open, navigate or drive the node.
   */
  private async backoffGate(node: PipelineNode, handle: Handle): Promise<boolean> {
    const saved = await this.registry.get(handle, node.id);
    const until = saved?.rateLimitedUntil ?? null;
    if (canAttempt(Date.now(), until)) return false;
    const prev = this.status.get(node.id);
    const status: SessionStatusKind =
      prev?.status === 'failed' || prev?.status === 'unverified' ? prev.status : 'unverified';
    const detail = rateLimitDetail(until!, saved?.rateLimitReason || 'the site is rate-limiting requests');
    if (prev?.status !== status || prev?.detail !== detail) this.setStatus(node, status, detail);
    this.sayToChat(
      `${node.displayName} is still rate-limited — I won't open it before ${detail.match(/after (\d\d:\d\d)/)?.[1] ?? 'the backoff ends'}.`,
      this.viewKey(node),
    );
    return true;
  }

  /** Drop a stored backoff after a drive without a rate limit. */
  private async clearBackoff(node: PipelineNode, handle: Handle): Promise<void> {
    const saved = await this.registry.get(handle, node.id);
    if (saved?.rateLimitedUntil == null && saved?.rateLimitReason == null) return;
    await this.registry.upsert(handle, node.id, {
      viewKey: this.viewKey(node),
      kind: node.kind,
      displayName: node.displayName,
      rateLimitedUntil: null,
      rateLimitReason: null,
    });
  }

  private createAgent(node: PipelineNode): DecisionPipelineAgent {
    return new DecisionPipelineAgent({
      openAiApiKey: this.llm.openAiApiKey,
      openAiModel: this.llm.openAiModel,
      ...(this.llm.reasoningEffort ? { reasoningEffort: this.llm.reasoningEffort } : {}),
      ...(this.llm.vision !== undefined ? { vision: this.llm.vision } : {}),
      // Technical detail → card only. Human sentences → chat.
      onProgress: (line) => this.setStatus(node, 'working', line),
      onSay: (message) => this.sayToChat(message, this.viewKey(node)),
      shouldStop: () => this.paused || this.manualControl.has(node.id),
      submitGate: this.submitGateFor(node),
      ...(this.trace ? { decisionLogger: createDecisionLogger(this.trace) } : {}),
    });
  }

  /**
   * Apply a pipeline outcome to the node. Returns true when the node is paused
   * (the run must not advance past it). Status mapping is `mapOutcomeToNodeUpdate`.
   */
  private async applyOutcome(
    node: PipelineNode,
    viewKey: string,
    handle: Handle,
    prep: PreparationConfig,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
    outcome: DecisionPipelineOutcome,
  ): Promise<boolean> {
    const update = mapOutcomeToNodeUpdate(outcome, node.kind);
    // Any other outcome replaces an earlier consent pause on this node.
    if (outcome.status !== 'consentRequired') this.pendingConsent.delete(node.id);
    // A node that moved past the code step no longer needs its mailbox request.
    if (outcome.status !== 'emailCodeNeeded' && !(outcome.status === 'handoff' && outcome.blockerType === 'code')) {
      if (outcome.status !== 'stopped') this.mailRequests.delete(node.id);
    }

    // The node needs an email code/link: ask the mailbox agent (not the user).
    if (update.status === 'waitingForAgent' && outcome.status === 'emailCodeNeeded') {
      return await this.requestFromMailbox(node, viewKey, handle, prep, sandbox, outcome.request, {
        codeRejected: outcome.previousCodeRejected === true,
      });
    }

    if (update.status === 'needsConfig') {
      this.setStatus(node, 'needsConfig', update.detail);
      this.patchView(node, { humanReason: update.humanReason });
      this.waiting = node.id;
      return true;
    }

    if (update.status === 'rateLimited' && outcome.status === 'rateLimited') {
      // Never probe-navigate a rate-limited page (no checkAccountUsable). The
      // backoff is persisted; there is no retry timer: after it ends the node is
      // tried again only on a user action or in the next run.
      this.setStatus(node, update.nodeStatus, update.detail);
      await this.registry.upsert(handle, node.id, {
        viewKey,
        kind: node.kind,
        displayName: node.displayName,
        rateLimitedUntil: update.retryAt,
        rateLimitReason: outcome.reason,
      });
      if (!update.mayContinue) {
        this.waiting = node.id;
        return true;
      }
      return false;
    }

    if (update.status === 'needsHuman') {
      if (outcome.status === 'stopped' && outcome.note === SUBMIT_UNKNOWN_NOTE) {
        // The last submission's result is undetermined: no automatic re-submit;
        // the user confirms the outcome first (Req 5.12).
        this.setStatus(node, 'needsHuman', 'not sure the last submission went through — please confirm');
        this.awaitingSubmitConfirm.add(node.id);
        this.waiting = node.id;
        const s = this.manager.get(this.workspaceIdFor(node));
        this.send(submitUnknownEvent(viewKey, s ? sandboxPageState(s) : null));
        return true;
      }
      if (outcome.status === 'stopped') {
        this.setStatus(node, 'needsHuman', update.detail);
        this.waiting = node.id;
        return true;
      }
      // A verified CODE blocker: the code may well be in the run's mailbox. Ask
      // the mailbox agent first; only an SMS/phone code ends with the user.
      if (
        outcome.status === 'handoff' &&
        outcome.blockerType === 'code' &&
        (await this.canAskMailbox(node, handle)) &&
        !isPhoneCodeContext(await sandbox.visibleText(3_000), await this.accountEmail(handle, prep))
      ) {
        // Once per stretch on this code step: a code that came from the mailbox
        // and still ends on a verified code blocker goes to the user.
        if (this.mailRequests.get(node.id)?.state !== 'answered') {
          return await this.requestFromMailbox(
            node,
            viewKey,
            handle,
            prep,
            sandbox,
            { kind: 'code', service: node.displayName },
            { fromHandoff: true },
          );
        }
      }
      // Consent step: the user's decision. Remember exactly what would be
      // confirmed so "✓ I did it" can grant it (in memory only, never persisted).
      if (outcome.status === 'consentRequired') {
        this.pendingConsent.set(node.id, outcome.consent);
        this.pauseForHuman(node, viewKey, 'consent', false);
        return true;
      }
      // The agent already posted the hand-off / credentials message via onSay.
      this.pauseForHuman(node, viewKey, update.humanReason ?? 'credentials', false);
      return true;
    }
    if (update.status !== 'check') return true; // unreachable: every other update returned above

    // completed: DONE only after an active usability check of the current page.
    await sandbox.waitReady();
    this.setStatus(node, 'working', 'checking the account is really ready…');
    const ready = await this.checkUsable(node, handle, sandbox);
    if (ready.ok) {
      this.sayToChat(`✅ Confirmed: your ${node.displayName} account is ready to use.`, viewKey);
      this.setStatus(node, 'done', 'account verified — ready to use');
      return false;
    }

    // Not usable and no confirmed blocker: record "not done" with the reason and
    // NEVER pause for a human (Req 7.4). Foundation nodes must be usable, so the
    // run stops there (user can resume); service nodes let the run continue.
    const note = outcome.status === 'completed' && outcome.note ? ` (${outcome.note})` : '';
    const reason = `not done: ${ready.reason ?? 'unknown'}${note}`;
    this.setStatus(node, 'failed', reason);
    if (!update.mayContinue) {
      this.waiting = node.id;
      return true;
    }
    return false;
  }

  /** Merge extra fields into the stored node view and re-emit it. */
  private patchView(node: PipelineNode, patch: Partial<PipelineNodeView>): void {
    const prev = this.status.get(node.id);
    if (!prev) return;
    const next = { ...prev, ...patch };
    this.status.set(node.id, next);
    this.send({ type: 'pipelineNode', node: next });
  }

  /** Class wrapper: wires node-specific signals into the exported `checkAccountUsable`. */
  private checkUsable(
    node: PipelineNode,
    handle: Handle,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<UsableResult> {
    return checkAccountUsable(sandbox, {
      probeUrl: this.readyProbeUrl(node, handle),
      looksSignedIn: () => this.nodeLooksComplete(node, handle, sandbox),
      ...(this.llm.vision !== undefined ? { vision: this.llm.vision } : {}),
    });
  }

  /** Human name of the email provider for this run (for chat messages). */
  private emailDisplayName(): string {
    return EMAIL_PROVIDERS.find((e) => e.id === this.emailId)?.displayName ?? 'email';
  }

  /** The run's email node (the mailbox agent), if any. */
  private mailboxNode(): PipelineNode | undefined {
    return this.nodes.find((n) => n.kind === 'email');
  }

  /** True when another node may ask the mailbox agent (there is an email node and a provider). */
  private async canAskMailbox(node: PipelineNode, handle: Handle): Promise<boolean> {
    if (node.kind === 'email') return false; // the mailbox doesn't ask itself
    const mailbox = this.mailboxNode();
    if (!mailbox || !this.emailId) return false;
    if (this.manager.get(this.workspaceIdFor(mailbox))) return true;
    const saved = await this.registry.get(handle, mailbox.id);
    return saved?.authenticated === true || this.status.get(mailbox.id)?.status === 'done' || !!saved?.storageState;
  }

  /** The mailbox agent's reader on the email node's LIVE Workspace session. */
  private mailSource(mailbox: PipelineNode, handle: Handle): EmailCodeSource {
    if (this.mailReader) return this.mailReader;
    const key = (this.llm.openAiApiKey ?? '').trim();
    const llm: LlmClient | undefined = key ? createOpenAiLlmClient(key, this.llm.openAiModel) : undefined;
    return new EmailCodeReader({
      // Reconnect to the Gmail agent's own Chrome, or restore its Workspace
      // profile (plus its saved cookies) when it isn't running: never a second
      // Chrome on that profile.
      openMailbox: async () => {
        const live = this.manager.get(this.workspaceIdFor(mailbox));
        if (live) return (await this.manager.reconnectOrRestore(this.workspaceIdFor(mailbox))).sandbox;
        const saved = await this.registry.get(handle, mailbox.id);
        const viewKey = this.viewKey(mailbox);
        return await this.openSandbox(
          mailbox,
          saved?.storageState
            ? ({ sessionId: viewKey, service: viewKey, storageState: saved.storageState, lastUrl: saved.lastUrl ?? '' } as never)
            : undefined,
        );
      },
      ...(llm ? { llm } : {}),
    });
  }

  /**
   * Inter-agent email-code request. The requesting node (e.g. Instagram) does
   * not read the mailbox itself and does not wait on its own page: it ASKS the
   * mailbox agent (the email node), which reads the newest matching mail in a
   * new tab of its own live session and replies with the code or link.
   *   - code: handed to the node's next drive as `facts.emailCode`; the planner
   *     fills the code field(s) and submits, so any layout works;
   *   - link: opened in the REQUESTING node's sandbox (same session);
   *   - nothing after ~3 min of polling: the user is told what was tried and
   *     can ask for a retry ("You decide" / Continue / "retry" in chat).
   * SMS/phone codes never come here. Returns true when the node is paused.
   */
  private async requestFromMailbox(
    node: PipelineNode,
    viewKey: string,
    handle: Handle,
    prep: PreparationConfig,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
    request: EmailCodeRequest,
    opts: { fromHandoff?: boolean; codeRejected?: boolean } = {},
  ): Promise<boolean> {
    const mailbox = this.mailboxNode();
    const service = request.service?.trim() || node.displayName;
    const mailboxName = mailbox?.displayName ?? this.emailDisplayName();
    if (!mailbox || !(await this.canAskMailbox(node, handle))) {
      this.sayToChat(
        node.kind === 'email'
          ? `${service} sent a ${request.kind} to another address (not this mailbox), so I can't read it myself. Please enter it in the live view, then press “I did it”.`
          : `${service} sent an email ${request.kind}, but there is no signed-in mailbox agent in this run to read it. Please open the mail and enter it in the live view, then press “I did it”.`,
        viewKey,
      );
      this.pauseForHuman(node, viewKey, 'code', false);
      return true;
    }

    const prev = this.mailRequests.get(node.id);
    // A fresh request window on each ask (a resent code is newer than the last one).
    const since = Date.now();
    const tried = [...(prev?.tried ?? [])];
    const rounds = (prev?.rounds ?? 0) + 1;
    // Guard against a loop: the node asking again and again for codes that don't work.
    if (rounds > MAX_MAILBOX_ROUNDS) {
      this.mailRequests.set(node.id, { request, since, tried, rounds: 0, state: 'unresolved' });
      this.sayToChat(
        `${service} keeps asking for a new email ${request.kind} and the ones the ${mailboxName} agent found didn't work. I've paused here — check the page, then press “You decide” to let me try again.`,
        viewKey,
      );
      this.pauseForHuman(node, viewKey, 'code', false);
      return true;
    }
    this.mailRequests.set(node.id, { request, since, tried, rounds, state: 'asking' });

    // This node now WAITS ON ANOTHER AGENT, not the user.
    if (this.waiting === node.id) this.waiting = null;
    this.setStatus(node, 'waitingForAgent', `asked the ${mailboxName} agent for the email ${request.kind}…`);
    this.sayToChat(
      opts.codeRejected
        ? `${service} didn't accept that code — asked the ${mailboxName} agent for the newest one…`
        : `${service} asked the ${mailboxName} agent for the ${request.kind === 'link' ? 'verification link' : 'code'}${request.sentTo ? ` sent to ${request.sentTo}` : ''}…`,
      viewKey,
    );
    await this.trace?.log('think', `${node.id} asked ${mailbox.id} for the email ${request.kind}`, {
      detail: { nodeId: node.id, mailbox: mailbox.id, kind: request.kind, service, round: rounds },
    });

    const timeoutMs = this.mailPoll.timeoutMs ?? 180_000;
    const serviceDomain = node.service ? SERVICE_MAIL_DOMAIN[node.service] : undefined;
    const result = await pollForEmailCode(
      this.mailSource(mailbox, handle),
      {
        providerId: this.emailId!,
        service,
        ...(serviceDomain ? { serviceDomain } : {}),
        kind: request.kind,
        since,
        exclude: [...tried],
      },
      {
        ...this.mailPoll,
        timeoutMs,
        shouldStop: () => this.paused || this.manualControl.has(node.id),
        onAttempt: (n, r) => {
          if (!r.ok) this.setStatus(node, 'waitingForAgent', `${mailboxName} agent: no ${request.kind} yet (check ${n})…`);
        },
      },
    );
    const entry = this.mailRequests.get(node.id);
    if (entry) entry.state = result.ok ? 'answered' : 'unresolved';

    if (result.stopped) {
      // Stop / takeover while waiting: stay resumable; Continue re-runs the role.
      if (!this.manualControl.has(node.id)) this.setStatus(node, 'needsHuman', 'stopped — press Continue to resume');
      this.waiting = node.id;
      return true;
    }

    await this.trace?.log('observe', `${mailbox.id} reply for ${node.id}: ${result.ok ? 'found' : result.reason}`, {
      detail: {
        nodeId: node.id,
        attempts: result.attempts,
        ...(result.ok && result.kind === 'code' ? { code: maskCode(result.code), via: result.via } : {}),
        ...(result.ok && result.kind === 'link' ? { linkHost: safeHost(result.link) } : {}),
        ...(!result.ok ? { reason: result.reason } : {}),
      },
    });

    if (!result.ok) {
      const minutes = Math.max(1, Math.round(timeoutMs / 60_000));
      this.sayToChat(
        `The ${mailboxName} agent couldn't get the ${request.kind} from ${service}: ${mailFailureText(result, mailboxName, service, minutes)} (checked ${result.attempts} time${result.attempts === 1 ? '' : 's'}${request.sentTo ? ` for ${request.sentTo}` : ''}). Press “You decide” (or say "retry") and I'll ask again, or enter it yourself in the live view and press “I did it”.`,
        viewKey,
      );
      this.pauseForHuman(node, viewKey, 'code', false);
      this.patchView(node, { detail: `the ${mailboxName} agent found no ${request.kind} yet — “You decide” retries` });
      return true;
    }

    const at = hhmm(result.sentAt);
    if (result.kind === 'link') {
      this.sayToChat(
        `${mailboxName} agent found the verification link from ${service}${at ? ` (sent ${at})` : ''} — opening it.`,
        viewKey,
      );
      this.setStatus(node, 'working', 'opening the verification link from the mailbox…');
      try {
        await sandbox.run({ kind: 'navigate', url: result.link });
        await sandbox.waitReady();
      } catch {
        /* the next drive looks at whatever page is open */
      }
    } else {
      tried.push(result.code);
      this.mailRequests.set(node.id, { request, since, tried, rounds, state: 'answered' });
      this.pendingEmailCode.set(node.id, result.code);
      this.sayToChat(
        `${mailboxName} agent found the code from ${service}${at ? ` (sent ${at})` : ''} — entering it.`,
        viewKey,
      );
      this.setStatus(node, 'working', `got the code (${maskCode(result.code)}) from the mailbox agent — entering it…`);
    }
    return await this.advanceNode(node, viewKey, handle, prep, sandbox, true);
  }

  /** A known logged-in URL to probe for readiness, per node. */
  private readyProbeUrl(node: PipelineNode, handle: Handle): string | null {
    if (node.kind === 'email') {
      const email = EMAIL_PROVIDERS.find((e) => e.id === this.emailId);
      // Mail inbox / account home only loads when signed in.
      if (email?.id === 'gmail') return 'https://mail.google.com/mail/u/0/';
      if (email?.id === 'microsoft') return 'https://outlook.live.com/mail/';
      if (email?.id === 'proton') return 'https://mail.proton.me/u/0/inbox';
      return null;
    }
    if (node.kind === 'registrar') return null; // registrar dashboards vary; rely on signals
    // Service profile page: loads for a real account, 404/redirects otherwise.
    const svc = node.service ? getService(node.service) : undefined;
    const tmpl = svc?.checkProbe?.urlTemplate;
    if (tmpl && tmpl.includes('{handle}')) return tmpl.replace('{handle}', handle);
    return null;
  }

  /**
   * True ONLY when the current page shows a genuinely USABLE account: a strong
   * signed-in signal, an account-exists probe, or a clear success/welcome page.
   * Error and blocker state are NOT checked here; `decideAccountUsable` gates
   * those from a fresh environment analysis.
   */
  private async nodeLooksComplete(
    node: PipelineNode,
    handle: Handle,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<boolean> {
    // Require a STRONG signed-in signal. Loose substrings like aria-label
    // containing "account" caused false positives (e.g. Google's "...before
    // creating an account" page), so only explicit sign-out controls or an
    // account-switcher/avatar count.
    let authenticated = false;
    try {
      authenticated =
        (await sandbox.hasSelector("a[href*='logout' i]")) ||
        (await sandbox.hasSelector("a[href*='signout' i]")) ||
        (await sandbox.hasSelector("a[href*='sign-out' i]")) ||
        (await sandbox.hasSelector("button[aria-label*='sign out' i]")) ||
        (await sandbox.hasSelector("[data-testid='UserAvatar'], [data-testid*='account-switcher' i]"));
    } catch {
      /* ignore */
    }

    // A clear success / welcome page is also a positive "usable" signal.
    let successPage = false;
    try {
      const url = sandbox.currentUrl().toLowerCase();
      successPage =
        /myaccount\.|\/home\b|dashboard|welcome|feed|\/u\//.test(url) &&
        !/signup|signin|login|createaccount|lifecycle|challenge/.test(url);
    } catch {
      /* ignore */
    }

    if (node.kind === 'service' && node.service) {
      try {
        const rec = await reconcileAccount(handle, node.service, { sandbox });
        return authenticated || successPage || rec.accountExists;
      } catch {
        return authenticated || successPage;
      }
    }
    // Foundation node (email/registrar): "usable" only with a real signed-in
    // session or a success page — never on an unknown/intermediate page.
    return authenticated || successPage;
  }

  private pauseForHuman(node: PipelineNode, viewKey: string, reason: HumanReason, announce = true): void {
    const view: PipelineNodeView = {
      nodeId: node.id,
      kind: node.kind,
      displayName: node.displayName,
      viewKey,
      status: 'needsHuman',
      detail: humanCardText(reason),
      humanReason: reason,
    };
    this.status.set(node.id, view);
    this.send({ type: 'pipelineNode', node: view });
    // Only announce in chat when the caller hasn't already said something human
    // (the agent emits its own friendly explanation before pausing).
    if (announce) this.sayToChat(`⏸ I've paused on ${node.displayName}. ${view.detail}`, viewKey);
    this.waiting = node.id;
  }

  /**
   * Continue the node's ROLE. A node whose open request to the mailbox agent
   * ended without a code (or was stopped) asks the mailbox again, with a fresh
   * request window, before anything else; otherwise it is driven as usual.
   */
  private async runRole(
    node: PipelineNode,
    viewKey: string,
    handle: Handle,
    prep: PreparationConfig,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<boolean> {
    const req = this.mailRequests.get(node.id);
    if (req?.state === 'unresolved' && !this.pendingEmailCode.has(node.id)) {
      if (req.rounds >= MAX_MAILBOX_ROUNDS) req.rounds = 0; // the user explicitly asked to try again
      return await this.requestFromMailbox(node, viewKey, handle, prep, sandbox, req.request);
    }
    return await this.advanceNode(node, viewKey, handle, prep, sandbox, true);
  }

  /**
   * "You decide" on a node the run is NOT currently waiting on.
   * - The mailbox agent (email node): its role is to keep the mailbox signed
   *   in and answer other agents. If another node is waiting for a code, it
   *   fetches it for them now; otherwise it re-checks its own session (or says
   *   it is done).
   * - A node with an unfinished mailbox request: re-run that request.
   * - Anything else: say what it is doing instead of silently ignoring it.
   */
  private async letAgentDecideOffTurn(node: PipelineNode, handle: Handle, prep: PreparationConfig): Promise<void> {
    const viewKey = this.viewKey(node);
    const status = this.status.get(node.id)?.status;

    if (node.kind === 'email') {
      // A node blocked on an email code it couldn't get: the mailbox agent tries again now.
      const asking = [...this.mailRequests.entries()].find(([id, r]) => r.state === 'unresolved' && this.waiting === id);
      const requester = asking ? this.nodes.find((n) => n.id === asking[0]) : undefined;
      if (requester) {
        this.sayToChat(
          `${node.displayName} agent: ${requester.displayName} is waiting for an email ${asking![1].request.kind} — fetching it now.`,
          viewKey,
        );
        this.waiting = null;
        const sb = await this.openSandbox(requester);
        const paused = await this.requestFromMailbox(requester, this.viewKey(requester), handle, prep, sb, asking![1].request);
        await this.persistNode(requester, handle, sb);
        if (paused) return;
        this.cursor = Math.max(this.cursor, this.nodes.indexOf(requester) + 1);
        await this.runFrom(handle, prep);
        return;
      }
      const busy = [...this.mailRequests.values()].some((r) => r.state === 'asking');
      if (busy) {
        this.sayToChat(`${node.displayName} agent: already reading the inbox for another account — the code will be entered as soon as it arrives.`, viewKey);
        return;
      }
      if (status === 'done') {
        this.sayToChat(
          `${node.displayName} is already done: the mailbox is signed in and ready. I'll read verification mail from it whenever another account needs a code.`,
          viewKey,
        );
        return;
      }
      const activeStatus = this.activeNodeId ? this.status.get(this.activeNodeId)?.status : undefined;
      if (
        this.activeNodeId &&
        this.activeNodeId !== node.id &&
        (activeStatus === 'working' || activeStatus === 'opening' || activeStatus === 'waitingForAgent')
      ) {
        this.sayToChat(
          `${node.displayName} agent: the mailbox stays open and answers code requests; the run is busy on another account right now, so I'll get back to setting it up after that.`,
          viewKey,
        );
        return;
      }
      this.sayToChat(`${node.displayName} agent: checking the mailbox session and continuing…`, viewKey);
      await this.resumeNode(node, handle, prep);
      return;
    }

    if (this.mailRequests.get(node.id)?.state === 'unresolved') {
      this.waiting = null;
      const sb = await this.openSandbox(node);
      const paused = await this.runRole(node, viewKey, handle, prep, sb);
      await this.persistNode(node, handle, sb);
      if (paused) return;
      this.cursor = Math.max(this.cursor, this.nodes.indexOf(node) + 1);
      await this.runFrom(handle, prep);
      return;
    }

    const what =
      status === 'done'
        ? 'is already done'
        : status === 'waitingForAgent'
          ? 'is waiting for the mailbox agent; it will continue on its own'
          : status === 'working' || status === 'opening'
            ? 'is already running'
            : status === 'queued'
              ? 'is queued; it will start when its turn comes (or press “Start next”)'
              : 'has nothing for me to decide right now';
    this.sayToChat(`${node.displayName} ${what}.`, viewKey);
  }

  /**
   * The user resumed a paused node. Two modes:
   *  - "didItMyself": the user performed the step in the live view. The agent
   *    RECONCILES to see what actually changed (did the account get created? are
   *    we now logged in?) before continuing — it doesn't blindly trust the click.
   *  - "letAgentDecide": the user did nothing and handed the choice back. The
   *    agent proceeds and makes the most-likely decision itself.
   * On a consent pause only "didItMyself" is consent: it creates a one-shot
   * ConsentGrant for the listed elements. "letAgentDecide" there creates no
   * grant and starts no drive; the node stays needsHuman(consent).
   * After resuming it keeps auto-advancing; when the node completes, it moves on.
   */
  async userCompleted(
    nodeId: string,
    handle: Handle,
    prep: PreparationConfig,
    mode: 'didItMyself' | 'letAgentDecide' = 'didItMyself',
  ): Promise<void> {
    const node = this.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    if (this.waiting !== nodeId) {
      // Not the node the run waits on (e.g. "You decide" on the Gmail card while
      // Instagram is the active node). Never ignore it silently.
      if (mode === 'letAgentDecide') await this.letAgentDecideOffTurn(node, handle, prep);
      else this.sayToChat(`${node.displayName} isn't waiting for you right now — nothing to confirm there.`, this.viewKey(node));
      return;
    }
    await this.syncRunFlags(handle, prep);
    // Backoff_Window (both modes): no navigation, no drive; the node keeps
    // waiting with its rate-limit status until the user tries after the backoff.
    if (await this.backoffGate(node, handle)) return;

    const viewKey = this.viewKey(node);
    const consent = this.pendingConsent.get(node.id);

    // Consent pause + "You decide": that is not consent. No grant, no drive;
    // the node stays needsHuman(consent). With autoConsent the user has given
    // standing permission, so the agent drives on (see `letAgentDecide` below).
    if (consent && mode === 'letAgentDecide' && prep.autoConsent !== true) {
      this.pauseForHuman(node, viewKey, 'consent', false);
      this.sayToChat(
        'Accepting the terms / creating the account is your decision — press “✓ I did it” to confirm, or do it yourself in the live view.',
        viewKey,
      );
      return;
    }

    this.waiting = null;
    const sandbox = await this.openSandbox(node);
    const pausedView = this.status.get(node.id);
    const askedFor = pausedView?.detail ?? 'a manual step';

    if (mode === 'didItMyself' && consent) {
      // Explicit consent: a one-shot grant for exactly the listed elements on
      // this page, for the next drive only. If the user already pressed them in
      // the live view, the page has changed and the grant simply goes unused.
      this.pendingConsent.delete(node.id);
      const labels = consent.items.map((it) => it.label);
      const grant: ConsentGrant = { pageKey: consent.pageKey, labels, used: false };
      this.setStatus(node, 'working', 'thanks — continuing with what you confirmed…');
      await sandbox.waitReady();
      await this.registry.recordUserAction(handle, node.id, {
        at: Date.now(),
        askedFor,
        observed: `user confirmed: ${labels.join(', ')}`,
      });
      const paused = await this.advanceNode(node, viewKey, handle, prep, sandbox, true, grant);
      await this.persistNode(node, handle, sandbox);
      if (paused) return;
      this.cursor += 1;
      await this.runFrom(handle, prep);
      return;
    }

    if (mode === 'didItMyself') {
      // The user says they finished this step. Do not trust or dismiss it by
      // string matching: re-enter the pipeline loop with resuming=true. The
      // pipeline re-analyses the page and re-verifies a still-visible blocker
      // itself; otherwise the node goes through the normal completed ->
      // checkAccountUsable path.
      this.setStatus(node, 'working', 'thanks — checking what changed…');
      await sandbox.waitReady();
      await this.reconcileNode(node, handle, sandbox);
      await this.registry.recordUserAction(handle, node.id, {
        at: Date.now(),
        askedFor,
        observed: 'user confirmed they completed this step',
      });
      const paused = await this.advanceNode(node, viewKey, handle, prep, sandbox, true);
      await this.persistNode(node, handle, sandbox);
      if (paused) return; // blocker still there (re-verified) or not usable yet
      this.cursor += 1;
      await this.runFrom(handle, prep);
      return;
    }

    // letAgentDecide: the user handed the choice back — the agent carries on
    // with its ROLE (for a node waiting on an email code: ask the mailbox again).
    this.setStatus(node, 'working', "you handed this to me — I'll choose and continue…");
    await this.registry.recordUserAction(handle, node.id, {
      at: Date.now(),
      askedFor,
      observed: 'user deferred the decision to the agent',
    });

    const paused = await this.runRole(node, viewKey, handle, prep, sandbox);
    await this.persistNode(node, handle, sandbox);
    if (paused) return; // hit another blocker on the same node
    this.cursor += 1; // node finished; proceed to the next
    await this.runFrom(handle, prep);
  }

  // ---------------------------------------------------------------------------
  // Brand setup: fill PUBLIC profile fields of already registered accounts.
  // ---------------------------------------------------------------------------

  /** True while a Brand run is active (one run at a time). */
  private brandRunning = false;
  /** Brand taskId -> resolver of the pending wait for the user. */
  private brandWaiters = new Map<string, (r: 'completed' | 'abort') => void>();
  /** Brand taskIds the user aborted during this run. */
  private brandAborted = new Set<string>();

  private brandStatus(viewKey: string, value: StatusValue): void {
    this.send({
      type: 'status',
      service: viewKey,
      kind: 'brandSetup',
      value,
      source: { kind: 'platform', via: 'browser' },
    });
  }

  private brandAction(taskId: string, viewKey: string, description: string): void {
    this.send({ type: 'currentAction', taskId, service: viewKey, description });
  }

  /** Stop-and-ask: needsHuman event + brandSetup status. Never carries secrets. */
  private brandNeedsHuman(taskId: string, viewKey: string, reason: HumanReason, instructions: string): void {
    this.send({ type: 'needsHuman', taskId, reason, instructions });
    this.brandStatus(viewKey, 'needsHuman');
  }

  private waitForBrandUser(taskId: string): Promise<'completed' | 'abort'> {
    if (this.brandAborted.has(taskId)) return Promise.resolve('abort');
    return new Promise((resolve) => {
      this.brandWaiters.set(taskId, resolve);
    });
  }

  /** `userCompleted` for `brand:<viewKey>`. Returns true when a Brand run was waiting for it. */
  brandUserCompleted(taskId: string): boolean {
    const w = this.brandWaiters.get(taskId);
    if (!w) return false;
    this.brandWaiters.delete(taskId);
    w('completed');
    return true;
  }

  /** `abort` for `brand:<viewKey>`: stops that account only (it ends as `failed`). */
  brandAbort(taskId: string): boolean {
    if (!this.brandRunning) return false;
    this.brandAborted.add(taskId);
    const w = this.brandWaiters.get(taskId);
    if (w) {
      this.brandWaiters.delete(taskId);
      w('abort');
    }
    return true;
  }

  /**
   * A DecisionPipelineAgent for one Brand account. Progress goes to
   * `currentAction` (never to the node view, so `registration` stays as is).
   */
  private createBrandAgent(node: PipelineNode, taskId: string, viewKey: string): DecisionPipelineAgent {
    return new DecisionPipelineAgent({
      openAiApiKey: this.llm.openAiApiKey,
      openAiModel: this.llm.openAiModel,
      ...(this.llm.reasoningEffort ? { reasoningEffort: this.llm.reasoningEffort } : {}),
      ...(this.llm.vision !== undefined ? { vision: this.llm.vision } : {}),
      onProgress: (line) => this.brandAction(taskId, viewKey, line),
      onSay: (message) => this.sayToChat(message, viewKey),
      shouldStop: () => this.brandAborted.has(taskId),
      ...(this.trace ? { decisionLogger: createDecisionLogger(this.trace) } : {}),
    });
  }

  /**
   * Run Brand setup for the given accounts, one after another. Accounts that are
   * unknown or whose registration is not `done` are skipped without any event.
   * `done` is reported only after a reload shows the brand on the page.
   */
  async runBrandSetup(
    handle: Handle,
    prep: PreparationConfig,
    brand: BrandSetupInput,
    viewKeys: ServiceId[],
  ): Promise<void> {
    const problems = validateBrandInput(brand);
    if (problems.length > 0) {
      this.send({ type: 'error', taskId: BRAND_RUN_TASK_ID, reason: `Invalid brand input: ${problems.join('; ')}` });
      return;
    }
    if (!Array.isArray(viewKeys) || viewKeys.length === 0) {
      this.send({ type: 'error', taskId: BRAND_RUN_TASK_ID, reason: 'No accounts selected for Brand setup' });
      return;
    }
    if (this.brandRunning) {
      this.send({ type: 'error', taskId: BRAND_RUN_TASK_ID, reason: 'A Brand setup run is already in progress' });
      return;
    }

    this.brandRunning = true;
    this.brandAborted.clear();
    this.workspace = prep.workspaceId;
    try {
      for (const key of [...new Set(viewKeys)]) {
        const node = this.nodes.find((n) => this.viewKey(n) === key);
        if (!node || this.status.get(node.id)?.status !== 'done') continue;
        const taskId = brandTaskId(key);
        this.brandStatus(key, 'inProgress');
        try {
          await this.brandOneAccount(node, key, taskId, handle, prep, brand);
        } catch {
          // No exception text: it may carry page data. The account simply fails.
          this.send({ type: 'error', taskId, reason: `Brand setup failed for ${node.displayName}` });
          this.brandStatus(key, 'failed');
        }
      }
    } finally {
      this.brandRunning = false;
      this.brandWaiters.clear();
      this.brandAborted.clear();
    }
  }

  private async brandOneAccount(
    node: PipelineNode,
    key: string,
    taskId: string,
    handle: Handle,
    prep: PreparationConfig,
    brand: BrandSetupInput,
  ): Promise<void> {
    const fail = (reason: string): void => {
      this.send({ type: 'error', taskId, reason });
      this.brandStatus(key, 'failed');
    };

    this.brandAction(taskId, key, `Opening ${node.displayName}…`);
    const workspaceId = this.workspaceIdFor(node);
    const sandbox = await this.openSandbox(node);
    sandbox.attachAvatar(brand.avatar ?? null, this.dataDir);
    try {
      const saved = await this.registry.get(handle, node.id);
      const url = selectBrandSettingsUrl(key, saved?.lastUrl);
      if (!url) return fail(`No profile settings page is known for ${node.displayName}`);

      const nav = await sandbox.run({ kind: 'navigate', url });
      if (!nav.ok) return fail(`Could not open the ${node.displayName} profile settings`);
      await sandbox.waitReady();

      // Session check: the user signs in themselves; the agent never types credentials.
      const isAuthed = async (): Promise<boolean> =>
        (await verifyAuthAfter('reconnect', sandbox, { workspaceId, step: 'brand-auth' })) === 'preserved';
      while (!(await isAuthed())) {
        this.brandNeedsHuman(
          taskId,
          key,
          'credentials',
          `Sign in to ${node.displayName} in the live view yourself, then press Done.`,
        );
        if ((await this.waitForBrandUser(taskId)) === 'abort') return fail(`Stopped by you on ${node.displayName}`);
        this.brandStatus(key, 'inProgress');
        await sandbox.waitReady();
      }

      // No file input on the page: the user uploads the avatar by hand.
      let runBrand = brand;
      if (brand.avatar && !(await sandbox.hasSelector("input[type='file']"))) {
        this.brandNeedsHuman(
          taskId,
          key,
          'consent',
          `I can't find an upload control on the ${node.displayName} page. Upload the avatar manually in the live view, then press Done.`,
        );
        if ((await this.waitForBrandUser(taskId)) === 'abort') return fail(`Stopped by you on ${node.displayName}`);
        this.brandStatus(key, 'inProgress');
        const { avatar: _omit, ...withoutAvatar } = brand;
        runBrand = withoutAvatar;
      }

      const agent = this.createBrandAgent(node, taskId, key);
      this.brandAction(taskId, key, `Filling the ${node.displayName} profile…`);
      for (let round = 0, resuming = false; ; round++, resuming = true) {
        const outcome = await agent.drive(sandbox, prep.profile, {
          password: '', // Brand runs never type secrets
          nodeId: taskId,
          serviceName: node.displayName,
          goal: 'brand',
          brand: runBrand,
          resuming,
        });

        if (outcome.status === 'rateLimited') return fail(`${node.displayName} is rate-limiting requests: ${outcome.reason}`);
        if (this.brandAborted.has(taskId)) return fail(`Stopped by you on ${node.displayName}`);

        if (outcome.status === 'completed') {
          this.brandAction(taskId, key, 'Reloading the page to check the result…');
          const reloaded = await sandbox.navigate(sandbox.service, { kind: 'reload' });
          if (!reloaded.ok) return fail(`Could not reload the ${node.displayName} page to verify the result`);
          await sandbox.waitReady();
          const text = await sandbox.visibleText(20_000);
          if (brandApplied(text, runBrand)) {
            this.brandStatus(key, 'done');
          } else {
            fail(`I couldn't confirm the new profile is visible on ${node.displayName}`);
          }
          return;
        }

        if (outcome.status === 'stopped') return fail(`Stopped on ${node.displayName}`);
        if (round >= 4) return fail(`${node.displayName} still needs a manual step`);

        const reason: HumanReason =
          outcome.status === 'handoff'
            ? outcome.blockerType
            : outcome.status === 'credentialsRequest'
              ? 'credentials'
              : outcome.status === 'consentRequired'
                ? 'consent'
                : 'noKey';
        this.brandNeedsHuman(taskId, key, reason, humanCardText(reason));
        if ((await this.waitForBrandUser(taskId)) === 'abort') return fail(`Stopped by you on ${node.displayName}`);
        this.brandStatus(key, 'inProgress');
        await sandbox.waitReady();
      }
    } finally {
      sandbox.attachAvatar(null, this.dataDir);
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  current(): PipelineNodeView[] {
    return this.nodes.map((n) => this.status.get(n.id)!);
  }

  /**
   * Reorder the PENDING nodes (those at/after the cursor that aren't done).
   * `order` is the desired nodeId sequence for the remaining queue. Nodes before
   * the cursor (already handled) and any currently-waiting node stay put.
   */
  async reorderPending(order: string[], handle?: Handle, prep?: PreparationConfig): Promise<void> {
    // "done" nodes are fixed at the front; everything else is movable — INCLUDING
    // the node currently at the cursor (the active/awaiting one). Moving it down
    // pauses it (its session is kept) and lets the new top run next.
    const doneCount = this.nodes.filter((n) => this.status.get(n.id)?.status === 'done').length;
    const fixed = this.nodes.slice(0, doneCount);
    const movable = this.nodes.slice(doneCount);
    const byId = new Map(movable.map((n) => [n.id, n]));

    const prevTopId = movable[0]?.id;
    const reordered: PipelineNode[] = [];
    for (const id of order) {
      const n = byId.get(id);
      if (n) {
        reordered.push(n);
        byId.delete(id);
      }
    }
    for (const n of movable) if (byId.has(n.id)) reordered.push(n); // safety append

    this.nodes = [...fixed, ...reordered];
    this.cursor = fixed.length;
    this.snapshot();
    this.sayToChat('↕ Reordered the queue as you arranged it.');

    // If the node that WAS active got moved out of the top slot, requeue it and
    // start the new top node (when idle). The moved node keeps its saved session.
    const newTopId = reordered[0]?.id;
    if (prevTopId && newTopId && prevTopId !== newTopId && (this.waiting || !this.running) && handle && prep) {
      const movedAway = this.nodes.find((n) => n.id === prevTopId);
      if (movedAway) this.setStatus(movedAway, 'queued', 'moved down — will resume later from where it stopped');
      this.waiting = null;
      this.paused = false;
      await this.runFrom(handle, prep);
    }
  }

  /**
   * Move a pending node to the FRONT of the queue so it runs next. If nothing is
   * currently running, start it immediately.
   */
  async startNodeNext(nodeId: string, handle: Handle, prep: PreparationConfig): Promise<void> {
    const targetIdx = this.nodes.findIndex((n) => n.id === nodeId);
    if (targetIdx === -1) return;
    const target = this.nodes[targetIdx]!;
    const targetStatus = this.status.get(nodeId)?.status;
    if (targetStatus === 'done') return; // nothing to start

    // If a DIFFERENT node is currently active (running or awaiting a human),
    // preempt it: pause the agent, requeue that node (its session is kept), and
    // make the target run next. The running agent loop stops at its next
    // checkpoint because it polls shouldStop() === this.paused.
    const activeId = this.activeNodeId ?? this.waiting;
    if (activeId && activeId !== nodeId) {
      this.paused = true;
      const active = this.nodes.find((n) => n.id === activeId);
      if (active) this.setStatus(active, 'queued', 'paused — a node was promoted ahead; will resume later');
      // Give a running loop a moment to notice the stop flag.
      if (this.running) await new Promise((r) => setTimeout(r, 400));
    }

    // Move the target to the front of the pending region and run it.
    const [node] = this.nodes.splice(this.nodes.findIndex((n) => n.id === nodeId), 1);
    const doneCount = this.nodes.filter((n) => this.status.get(n.id)?.status === 'done').length;
    this.nodes.splice(doneCount, 0, node!);
    this.cursor = doneCount;
    this.snapshot();
    this.sayToChat(`▶ Starting ${node!.displayName} now.`, this.viewKey(node!));

    this.paused = false;
    this.waiting = null;
    this.running = false;
    await this.runFrom(handle, prep);
  }

  /** Explicit Stop button: halt the agent ASAP and wait. */
  stop(): void {
    this.paused = true;
    const node = this.nodes.find((n) => n.id === (this.activeNodeId ?? this.waiting));
    if (node) {
      this.setStatus(node, 'needsHuman', 'stopped — press Continue to resume');
      this.waiting = node.id;
    }
    this.sayToChat('⏸ Stopped. I won\'t do anything until you press Continue.');
  }

  /** Explicit Continue button: resume from where we stopped. */
  async resumeRun(handle: Handle, prep: PreparationConfig): Promise<void> {
    if (!this.paused) return;
    this.paused = false;
    await this.syncRunFlags(handle, prep);
    const node = this.nodes.find((n) => n.id === (this.waiting ?? this.activeNodeId ?? this.nodes[this.cursor]?.id));
    this.sayToChat('▶ Continuing…');
    if (node) await this.resumeNode(node, handle, prep);
  }

  /**
   * Re-emit the full pipeline + every known credential, so a reconnected UI
   * (e.g. after a page reload) rebuilds its view and resumes watching the SAME
   * backend sessions instead of losing them.
   */
  /**
   * Rebuild the pipeline nodes + statuses from a saved run and the persisted
   * per-node sessions, WITHOUT re-running anything. Used to restore the view (and
   * the ability to resume) after the agent process itself restarted and lost its
   * in-memory state. Returns the run params so the caller can resume.
   */
  async rebuildFromDisk(): Promise<{ handle: Handle; prep: PreparationConfig } | null> {
    if (this.nodes.length > 0) return this.pipelineCtxFromState();
    const run = await this.registry.loadRun();
    if (!run) return null;

    this.emailId = run.preparation.email;
    this.workspace = run.preparation.workspaceId;
    const names: Record<ServiceId, string> = {};
    for (const s of run.services) names[s] = getService(s)?.displayName ?? s;
    this.nodes = buildPipeline(run.preparation, run.services, names, run.domains.length > 0);

    let firstUnfinished = -1;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i]!;
      const saved = await this.registry.get(run.handle, n.id);
      const done = saved?.accountExists === true;
      const status: SessionStatusKind = done ? 'done' : 'queued';
      this.status.set(n.id, {
        nodeId: n.id,
        kind: n.kind,
        displayName: n.displayName,
        viewKey: this.viewKey(n),
        status,
        detail: done ? 'completed earlier' : 'waiting its turn',
        ...(saved?.authenticated ? { authenticated: true } : {}),
        ...(saved?.accountExists ? { accountExists: true } : {}),
      });
      if (!done && firstUnfinished === -1) firstUnfinished = i;
    }
    this.cursor = firstUnfinished === -1 ? this.nodes.length : firstUnfinished;
    this.running = false;
    this.waiting = null;
    this.rebuiltCtx = { handle: run.handle, prep: run.preparation };
    return this.rebuiltCtx;
  }

  private pipelineCtxFromState(): { handle: Handle; prep: PreparationConfig } | null {
    return this.rebuiltCtx;
  }
  private rebuiltCtx: { handle: Handle; prep: PreparationConfig } | null = null;

  /** Point future events at a (new) connection — call on reconnect. */
  setSend(send: (e: AgentToUi) => void): void {
    this.send = send;
  }

  async syncSnapshot(handle: Handle): Promise<void> {
    if (this.nodes.length === 0) return;
    this.snapshot();
    for (const n of this.nodes) {
      const rec = await this.registry.get(handle, n.id);
      if (rec?.password) {
        this.send({
          type: 'pipelineCredential',
          nodeId: n.id,
          viewKey: this.viewKey(n),
          displayName: n.displayName,
          login: rec.login ?? handle,
          password: rec.password,
        });
      }
    }
  }

  /**
   * Apply a chat command to the current (or paused) node. Returns a short human
   * reply for the chat. Recognizes: stop/pause, resume/continue, and an override
   * to log in with given credentials instead of registering; anything else is
   * treated as a hint to the agent for the next turn.
   */
  async applyChatCommand(
    text: string,
    handle: Handle,
    prep: PreparationConfig,
  ): Promise<{ reply: string; handled: boolean }> {
    const t = text.trim();
    const lower = t.toLowerCase();
    const nodeId = this.waiting ?? this.activeNodeId ?? this.nodes[this.cursor]?.id;
    const node = nodeId ? this.nodes.find((n) => n.id === nodeId) : undefined;
    const where = node ? ` on ${node.displayName}` : '';

    // AUTO-CONSENT switch: "accept terms for me" / "ask me before accepting terms".
    const autoConsent = parseAutoConsentCommand(t);
    if (autoConsent) return await this.setAutoConsent(autoConsent === 'on', handle, prep);

    // ANSWER to "account doesn't exist — create a new one?"
    const pending = node ? this.pendingCreate.get(node.id) : undefined;
    if (node && pending) {
      clearTimeout(pending.timer);
      this.pendingCreate.delete(node.id);
      if (decideAccountCreation(t, Date.now() - pending.askedAt) === 'create') {
        this.createApproved.add(node.id);
        this.override.delete(node.id);
        this.correctionAttempts.delete(node.id);
        this.paused = false;
        this.sayToChat(`Okay — creating a new account${where}.`, this.viewKey(node));
        try {
          const sandbox = await this.openSandbox(node);
          const url = this.urlForNode(node, prep, handle);
          if (url.startsWith('http')) {
            await sandbox.run({ kind: 'navigate', url });
            await sandbox.waitReady();
          }
        } catch {
          /* resumeNode drives whatever page is open */
        }
        void this.resumeNode(node, handle, prep);
        return { reply: `Creating a new account${where}.`, handled: true };
      }
      this.setStatus(node, 'needsHuman', 'no such account — paused; no account will be created');
      this.waiting = node.id;
      return { reply: `Okay, I won't create an account${where}. I'll stay paused.`, handled: true };
    }

    // STOP / PAUSE
    if (/^(stop|pause|wait|hold on|зупин|стоп|пауза|почекай)/.test(lower)) {
      this.paused = true;
      return { reply: `Okay, I'll stop acting${where} and wait. Tell me "continue" when you want me to resume.`, handled: true };
    }

    // RESUME / CONTINUE
    if (/^(resume|continue|retry|try again|go on|carry on|продовж|далі|продолжа|повтор|го)/.test(lower)) {
      this.paused = false;
      if (node) {
        this.sayToChat(`Resuming${where}…`, this.viewKey(node));
        void this.resumeNode(node, handle, prep);
      }
      return { reply: `Resuming${where}.`, handled: true };
    }

    // OVERRIDE: log in with credentials instead of registering.
    // Scoped to the affected node only: other nodes' overrides/goals are untouched.
    const parsedCreds = parseLoginCreds(t);
    const wantsSignIn = /log ?in|sign ?in|авториз|увійди|залог/.test(lower);
    const creds = parsedCreds ?? (wantsSignIn ? {} : null);
    if (creds && (wantsSignIn || creds.login)) {
      if (node) {
        const prior = this.override.get(node.id);
        this.override.set(node.id, {
          ...prior,
          goal: 'login',
          ...creds,
          note: 'user asked to sign in with provided credentials',
        });
        // No identifier anywhere: don't navigate or resume; report and keep state.
        if (this.blockedForNoIdentifier(node, prep)) {
          if (prior) this.override.set(node.id, prior);
          else this.override.delete(node.id);
          return { reply: `I have no account identifier for${where || ' this step'} — tell me the email/login to sign in with.`, handled: true };
        }
        // Persist the user-provided login so it flows to export/reuse.
        await this.registry.upsert(handle, node.id, {
          viewKey: this.viewKey(node),
          kind: node.kind,
          displayName: node.displayName,
          ...(creds.login ? { login: creds.login } : {}),
          ...(creds.login && node.kind === 'email' ? { mailboxLogin: creds.login } : {}),
          ...(creds.password ? { password: creds.password } : {}),
        });
        this.paused = false;
        this.sayToChat(`Got it — I'll SIGN IN${where} with the login you gave me instead of creating a new account.`, this.viewKey(node));
        void this.resumeNode(node, handle, prep);
        return { reply: `Switching to sign-in${where} with your credentials.`, handled: true };
      }
      return { reply: "I don't have an active step to apply that to yet.", handled: true };
    }

    // Otherwise: treat as a HINT for the agent's next turn on this node.
    if (node) {
      this.hint.set(node.id, t);
      if (!this.paused && this.waiting === node.id) {
        // If paused awaiting the human, a hint also nudges a resume attempt.
        void this.resumeNode(node, handle, prep);
      }
      return { reply: `Noted — I'll use that${where}: “${t}”.`, handled: true };
    }

    return { reply: '', handled: false };
  }

  /**
   * Turn `autoConsent` on/off for the running pipeline. Updates `prep` in place
   * (the driver and the orchestrator share it) and persists it in `_run.json`
   * so it survives a restart. Turning it on while a node is paused on a consent
   * step resumes that node.
   */
  async setAutoConsent(
    on: boolean,
    handle: Handle,
    prep: PreparationConfig,
  ): Promise<{ reply: string; handled: true }> {
    prep.autoConsent = on;
    if (this.rebuiltCtx && this.rebuiltCtx.prep !== prep) this.rebuiltCtx.prep.autoConsent = on;
    try {
      await this.registry.updateRunPreparation({ autoConsent: on });
    } catch (e) {
      console.warn('[pipeline] could not persist autoConsent:', e instanceof Error ? e.message : e);
    }
    await this.trace?.log('user-action', `autoConsent ${on ? 'on' : 'off'}`, { detail: { autoConsent: on } });

    if (!on) {
      return { reply: "Okay, I'll ask you before accepting any terms or creating an account.", handled: true };
    }
    const pausedId = [...this.pendingConsent.keys()].find((id) => id === this.waiting);
    const node = pausedId ? this.nodes.find((n) => n.id === pausedId) : undefined;
    if (node && !this.paused && !this.manualControl.has(node.id)) {
      this.pendingConsent.delete(node.id);
      this.sayToChat(`Okay — accepting ${node.displayName}'s terms on your behalf and continuing.`, this.viewKey(node));
      void this.resumeNode(node, handle, prep);
      return { reply: `I'll accept terms on your behalf from now on. Continuing on ${node.displayName}.`, handled: true };
    }
    return {
      reply: "I'll accept terms on your behalf from now on and tell you each time I do.",
      handled: true,
    };
  }

  /**
   * Pick up run-level switches persisted in `_run.json` (currently
   * `autoConsent`), so a change made there applies on the next resume without
   * restarting the agent. Only for the same handle.
   */
  private async syncRunFlags(handle: Handle, prep: PreparationConfig): Promise<void> {
    try {
      const run = await this.registry.loadRun();
      if (!run || run.handle !== handle) return;
      const saved = run.preparation.autoConsent === true;
      if ((prep.autoConsent === true) !== saved) prep.autoConsent = saved;
    } catch {
      /* keep the in-memory value */
    }
  }

  /** Is this node currently under Manual_Control? */
  isManual(nodeId: string): boolean {
    return this.manualControl.has(nodeId);
  }

  private emitControlState(nodeId: string, mode: 'agent' | 'manual'): void {
    this.send({ type: 'controlState', nodeId, mode });
  }

  /**
   * The user takes over a node. The agent stops acting on it (the in-flight drive
   * polls `shouldStop`, and `advanceNode`/`runFrom` return early). If the node's
   * Sandbox is unavailable, no control state changes and an error is returned.
   */
  takeoverNode(nodeId: string): { ok: true } | { ok: false; error: string } {
    const node = this.nodes.find((n) => n.id === nodeId);
    if (!node) return { ok: false, error: `Unknown node ${nodeId}` };
    if (!this.manager.get(this.workspaceIdFor(node))) {
      return { ok: false, error: `Sandbox unavailable for ${node.displayName}` };
    }
    if (this.manualControl.has(nodeId)) {
      this.emitControlState(nodeId, 'manual');
      return { ok: true };
    }
    const ov = this.override.get(nodeId);
    this.manualGoalAtTakeover.set(nodeId, ov?.goal === 'login' ? 'login' : 'signup');
    this.manualOverrideAtTakeover.set(nodeId, ov ? { ...ov } : undefined);
    this.manualControl.add(nodeId);
    this.setStatus(node, 'needsHuman', 'you have manual control — hand back to let the agent continue');
    this.waiting = nodeId;
    this.emitControlState(nodeId, 'manual');
    return { ok: true };
  }

  /**
   * Hand a node back to the agent. Restores the goal recorded at takeover, then
   * re-evaluates the current page (`reconcileNode`) before the agent drives again
   * (`advanceNode` analyses the page before any action). If the Sandbox is
   * unavailable, no control state changes and an error is returned.
   */
  async handBackNode(
    nodeId: string,
    handle: Handle,
    prep: PreparationConfig,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const node = this.nodes.find((n) => n.id === nodeId);
    if (!node) return { ok: false, error: `Unknown node ${nodeId}` };
    const sandbox = this.manager.get(this.workspaceIdFor(node));
    if (!sandbox) return { ok: false, error: `Sandbox unavailable for ${node.displayName}` };
    if (!this.manualControl.has(nodeId)) {
      this.emitControlState(nodeId, 'agent');
      return { ok: true };
    }

    // Restore the goal (and identifier/password) exactly as at takeover.
    const priorOverride = this.manualOverrideAtTakeover.get(nodeId);
    if (priorOverride) this.override.set(nodeId, priorOverride);
    else if (this.manualGoalAtTakeover.get(nodeId) === 'signup') this.override.delete(nodeId);
    this.manualGoalAtTakeover.delete(nodeId);
    this.manualOverrideAtTakeover.delete(nodeId);
    this.correctionAttempts.delete(nodeId);
    this.manualControl.delete(nodeId);
    this.emitControlState(nodeId, 'agent');

    // Evaluate the page the user left before the agent acts.
    this.setStatus(node, 'working', 'you handed control back — checking the current page…');
    try {
      await sandbox.waitReady();
      await this.reconcileNode(node, handle, sandbox);
    } catch {
      /* best effort; advanceNode re-analyses the page anyway */
    }
    void this.resumeNode(node, handle, prep);
    return { ok: true };
  }

  /** Resume driving a specific node after a chat command (pause/override/hint). */
  private async resumeNode(node: PipelineNode, handle: Handle, prep: PreparationConfig): Promise<void> {
    // Continue / chat commands do not bypass the Backoff_Window either.
    if (await this.backoffGate(node, handle)) return;
    if (this.waiting === node.id) this.waiting = null;
    const viewKey = this.viewKey(node);
    const sandbox = await this.openSandbox(node);
    // Continue the node's role: an unanswered mailbox request is asked again first.
    const paused = await this.runRole(node, viewKey, handle, prep, sandbox);
    await this.persistNode(node, handle, sandbox);
    if (paused) return;
    this.cursor = Math.max(this.cursor, this.nodes.indexOf(node) + 1);
    await this.runFrom(handle, prep);
  }
}

/** UI event asking the user to confirm an undetermined submission (Req 5.12). */
export function submitUnknownEvent(viewKey: string, s: PageState | null): AgentToUi {
  return {
    type: 'submitOutcomeUnknown',
    service: viewKey,
    message:
      "I couldn't tell whether the last form submission went through, so I won't submit it again. Check the page and confirm.",
    ...(s ? { url: s.url, frame: s.frame } : {}),
  };
}

/** Extract a login + password pair from a free-text chat message. */
function parseLoginCreds(text: string): { login?: string; password?: string } | null {
  // Patterns like: "login: x pass: y", "email x password y", "x / y".
  const login =
    text.match(/(?:login|email|user(?:name)?)\s*[:=]?\s*([^\s,;]+)/i)?.[1] ??
    text.match(/\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/)?.[1];
  const password = text.match(/(?:pass(?:word)?|pwd)\s*[:=]?\s*([^\s,;]+)/i)?.[1];
  if (!login && !password) return null;
  return { ...(login ? { login } : {}), ...(password ? { password } : {}) };
}
