import type { BrandProfile } from '@pmh/core';
import type { FormActionCmd, InteractableSnapshot } from '../../sandbox/browserSandbox.js';
import type { NavInfo } from '../../sandbox/types.js';
import type { RawResponse, UserMessage } from '../visionRequest.js';

export type { NavInfo, RawResponse, UserMessage };

/**
 * Human steps the Planner may claim and the Verifier may confirm. Each one is
 * handed to the user as soon as it is confirmed; the agent never tries to
 * solve or work around any of them.
 */
export type BlockerType =
  'captcha' | 'challenge' | 'code' | 'phone' | 'deviceVerification' | 'payment';
export type AllowedBlockerType = BlockerType;

/** Platform challenges (CAPTCHA, bot-check, unusual-activity / lock screens). */
export const PLATFORM_CHALLENGE_TYPES: readonly BlockerType[] = ['captcha', 'challenge'];

/** A visible rate-limit signal (HTTP 429 or rate-limit wording on screen). */
export interface RateLimitSignal {
  /** `failed` on an explicit refusal, else `unverified`. */
  nodeStatus: 'unverified' | 'failed';
  /** Short visible snippet or "HTTP 429". */
  reason: string;
  retryAfterMs: number;
  detectedAt: number;
}

/** One element whose activation means agreeing to terms or creating the account. */
export interface ConsentItem {
  ref: string;
  label: string;
  kind: 'button' | 'checkbox';
}

/** A consent step on the current page: what pressing "✓ I did it" would confirm. */
export interface ConsentStep {
  /** origin + pathname of the page. */
  pageKey: string;
  items: ConsentItem[];
  /** Visible "By clicking …, you agree …" notice, when present. */
  notice?: string;
}

/** One-shot permission from the user to perform a specific consent step. */
export interface ConsentGrant {
  pageKey: string;
  labels: string[];
  used: boolean;
}

/** Per-element visibility data computed inside the page. */
export interface VisibilityFacts {
  /** No display:none / visibility:hidden|collapse on the element or any ancestor. */
  rendered: boolean;
  /** rendered, opacity > 0 and no aria-hidden ancestor. */
  visible: boolean;
  /** Bounding rect intersects the viewport. */
  inViewport: boolean;
  /** Bounding rect width and height are both > 0. */
  nonZeroSize: boolean;
  /** The element or an ancestor has aria-hidden="true". */
  ariaHiddenAncestor: boolean;
  /** Matches the invisible reCAPTCHA corner badge pattern. */
  isInvisibleRecaptchaBadge: boolean;
}

/** A blocker candidate found on the visible page, with evidence for later verification. */
export interface BlockerCandidate {
  evidenceRef: string;
  type: BlockerType;
  evidence: string;
  facts: VisibilityFacts;
}

export interface EnvironmentSnapshot {
  url: string;
  title: string;
  interactables: InteractableSnapshot;
  /** Keyed by ref; covers every interactable and every blocker candidate. */
  visibility: Map<string, VisibilityFacts>;
  blockerCandidates: BlockerCandidate[];
  /** null when vision is off or capture failed. */
  screenshotBase64: string | null;
  pageSignature: string;
  /** Rate-limit signal on this page, or null. */
  rateLimit: RateLimitSignal | null;
  /** Consent step on this page, or null. */
  consent: ConsentStep | null;
  /** Last main-frame navigation response. */
  nav: NavInfo;
}

/**
 * The page says a verification code (or link) was sent to the run's mailbox.
 * The requesting agent never waits for it and never hands it to the user: it
 * asks the mailbox agent, which reads the mail and replies.
 */
export interface EmailCodeRequest {
  /** Service that sent the mail, as named on the page (e.g. "Instagram"). */
  service?: string;
  /** Address the page says the mail went to (may be masked, e.g. "k***t@gmail.com"). */
  sentTo?: string;
  kind: 'code' | 'link';
}

export interface PlannerOutput {
  actions: FormActionCmd[];
  blockerClaim?: { type: BlockerType; evidenceRef: string };
  credentialsRequest?: { service: string; note?: string };
  emailCodeRequest?: EmailCodeRequest;
  done?: boolean;
  note?: string;
  say?: string;
}

export interface VerifierRequest {
  blockerClaim: { type: BlockerType; evidenceRef: string };
  freshScreenshotBase64: string | null;
  visibilityFacts: VisibilityFacts;
  /** The BlockerCandidate.evidence description. */
  evidenceText: string;
}

export interface VerifierResult {
  verdict: 'confirmed' | 'not_confirmed';
  type: BlockerType;
  whatIsVisible: string;
  reason: string;
}

export type LadderStep = 'click' | 'scroll' | 'wait' | 'tryAnotherPath' | 'useAnotherOption';

export interface DecisionTurnInput {
  env: EnvironmentSnapshot;
  facts: Record<string, string>;
  ladderStep: LadderStep;
  goal: 'login' | 'register' | 'brand';
  hint?: string;
  previousBlockerRejected?: { type: BlockerType; reason: string };
  /** The user allowed the agent to accept terms on their behalf for this run. */
  autoConsent?: boolean;
}

export interface HandoffMessage {
  kind: 'handoff';
  blockerType: AllowedBlockerType;
  whatIsVisible: string;
  reason: string;
  screenshotBase64: string | null;
  chatText: string;
}

export interface CredentialsRequestMessage {
  kind: 'credentialsRequest';
  service: string;
  chatText: string;
}

export interface ConsentRequestMessage {
  kind: 'consentRequest';
  items: ConsentItem[];
  chatText: string;
}

export type DecisionPipelineOutcome =
  | { status: 'completed'; completion: 'formDone' | 'exhausted'; note?: string }
  | { status: 'handoff'; blockerType: AllowedBlockerType; message: HandoffMessage }
  | { status: 'credentialsRequest'; message: CredentialsRequestMessage }
  | {
      /** The node needs a code/link from the run's mailbox: ask the mailbox agent. */
      status: 'emailCodeNeeded';
      request: EmailCodeRequest;
      /** Short technical reason (card / trace only). */
      reason: string;
      /** The code given in facts.emailCode was not accepted (or expired). */
      previousCodeRejected?: boolean;
    }
  | { status: 'noKey'; setting: 'OPENAI_API_KEY' }
  | { status: 'stopped'; note?: string }
  | {
      status: 'rateLimited';
      nodeStatus: 'unverified' | 'failed';
      reason: string;
      retryAfterMs: number;
      /** Epoch ms before which the node must not be attempted again. */
      retryAt: number;
    }
  | { status: 'consentRequired'; consent: ConsentStep; message: ConsentRequestMessage };

/** Injectable seam for every LLM call (Planner and Verifier). */
export interface LlmClient {
  send(
    systemPrompt: string,
    userMessage: UserMessage,
    opts: { reasoningEffort: string },
  ): Promise<RawResponse>;
}

/** Re-exported for modules that need them alongside the decision types. */
export type { BrandProfile, FormActionCmd, InteractableSnapshot };
