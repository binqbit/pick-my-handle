import type { BrandProfile } from '@pmh/core';
import type { FormActionCmd, InteractableSnapshot } from '../../sandbox/browserSandbox.js';
import type { RawResponse, UserMessage } from '../visionRequest.js';

export type { RawResponse, UserMessage };

/** Blocker types the Planner may claim and the Verifier may confirm. */
export type BlockerType = 'captcha' | 'code' | 'deviceVerification' | 'payment';
export type AllowedBlockerType = BlockerType;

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
}

export interface PlannerOutput {
  actions: FormActionCmd[];
  blockerClaim?: { type: BlockerType; evidenceRef: string };
  credentialsRequest?: { service: string; note?: string };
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
  goal: 'login' | 'register';
  hint?: string;
  previousBlockerRejected?: { type: BlockerType; reason: string };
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

export type DecisionPipelineOutcome =
  | { status: 'completed'; completion: 'formDone' | 'exhausted'; note?: string }
  | { status: 'handoff'; blockerType: AllowedBlockerType; message: HandoffMessage }
  | { status: 'credentialsRequest'; message: CredentialsRequestMessage }
  | { status: 'noKey'; setting: 'OPENAI_API_KEY' }
  | { status: 'stopped'; note?: string };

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
