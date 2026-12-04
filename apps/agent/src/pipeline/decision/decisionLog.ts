import type { TraceKind, TraceLogger } from '../../debug/trace.js';
import { redactImages } from '../visionRequest.js';
import type {
  BlockerType,
  LadderStep,
  PlannerOutput,
  VerifierResult,
  VisibilityFacts,
} from './types.js';

export type LadderAdvanceCause = 'repeatedSignature' | 'noProgress' | 'exhausted';

export interface DecisionLogger {
  plannerDecision(
    turn: number,
    nodeId: string,
    out: PlannerOutput,
    ladderStep: LadderStep,
    url: string,
  ): Promise<void>;
  blockerClaimed(
    nodeId: string,
    claim: { type: BlockerType; evidenceRef: string },
    facts: VisibilityFacts | Record<string, unknown>,
  ): Promise<void>;
  verificationCompleted(nodeId: string, result: VerifierResult): Promise<void>;
  handoffRequested(nodeId: string, verified: BlockerType, chatText: string): Promise<void>;
  ladderAdvanced(
    nodeId: string,
    fromStep: LadderStep,
    toStep: LadderStep,
    cause: LadderAdvanceCause,
  ): Promise<void>;
  /** A consent step the agent accepted on the user's behalf (autoConsent). */
  consentAutoAccepted?(nodeId: string, info: AutoConsentInfo): Promise<void>;
}

export interface AutoConsentInfo {
  label: string;
  kind: 'button' | 'checkbox';
  pageKey: string;
  url: string;
  notice?: string;
}

const REDACTED = '[redacted]';
const SECRET_KEYS = new Set(['apikey', 'password', 'openaiapikey', 'token', 'secret']);

function isSecretKey(key: string): boolean {
  return SECRET_KEYS.has(key.toLowerCase()) || /password|apikey|secret/i.test(key);
}

/** Replace secret-named values with "[redacted]" and data:image strings with placeholders. */
export function redactSecrets<T>(value: T): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        out[k] = isSecretKey(k) ? REDACTED : walk(val);
      }
      return out;
    }
    return v;
  };
  return redactImages(walk(value) as T);
}

export function createDecisionLogger(trace: TraceLogger): DecisionLogger {
  const emit = (kind: TraceKind, message: string, detail: Record<string, unknown>): Promise<void> =>
    trace.log(kind, message, { detail: redactSecrets(detail) });

  return {
    plannerDecision: (turn, nodeId, out, ladderStep, url) =>
      emit('plan-decision', `turn ${turn} decision at ${nodeId}`, {
        turn,
        nodeId,
        actions: out.actions,
        blockerClaim: out.blockerClaim,
        credentialsRequest: out.credentialsRequest,
        done: out.done,
        ladderStep,
        url,
        reason: out.note ?? out.say ?? '',
      }),
    blockerClaimed: (nodeId, claim, facts) =>
      emit('blocker-claim', `blocker claimed at ${nodeId}: ${claim.type}`, {
        nodeId,
        type: claim.type,
        evidenceRef: claim.evidenceRef,
        facts,
      }),
    verificationCompleted: (nodeId, result) =>
      emit('verification', `verification ${result.verdict} at ${nodeId}`, {
        nodeId,
        verdict: result.verdict,
        reason: result.reason,
        type: result.type,
        whatIsVisible: result.whatIsVisible,
      }),
    handoffRequested: (nodeId, verified, chatText) =>
      emit('handoff', `hand-off requested at ${nodeId}: ${verified}`, {
        nodeId,
        verifiedBlocker: verified,
        message: chatText,
      }),
    ladderAdvanced: (nodeId, fromStep, toStep, cause) =>
      emit('ladder-advance', `ladder ${fromStep} -> ${toStep} at ${nodeId}`, {
        nodeId,
        fromStep,
        step: toStep,
        toStep,
        cause,
      }),
    consentAutoAccepted: (nodeId, info) =>
      emit('consent-auto', `consent accepted on the user's behalf at ${nodeId}: ${info.label}`, {
        nodeId,
        ...info,
      }),
  };
}
