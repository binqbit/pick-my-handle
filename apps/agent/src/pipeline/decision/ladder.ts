/**
 * Strategy Ladder: a pure state machine that absorbs stalls (no progress,
 * repeated page signatures) by escalating through cheaper strategies before
 * anything is claimed as a blocker. Nothing here performs I/O or mutates its
 * inputs, and nothing here can produce a hand-off.
 */
import type { FormActionCmd, InteractableSnapshot, LadderStep } from './types.js';

type Interactable = InteractableSnapshot['items'][number];

export interface LadderState {
  /** Index into LADDER_ORDER; equals LADDER_ORDER.length when exhausted. */
  stepIndex: number;
  /** Failed actions already tried at the CURRENT page signature. */
  attemptedActions: FormActionCmd[];
  signatureAtStepStart: string;
}

export const LADDER_ORDER: readonly LadderStep[] = [
  'click',
  'scroll',
  'wait',
  'tryAnotherPath',
  'useAnotherOption',
];

export function initLadder(signature: string): LadderState {
  return { stepIndex: 0, attemptedActions: [], signatureAtStepStart: signature };
}

/** The strategy for this turn. When exhausted, reports the last step. */
export function currentStep(state: LadderState): LadderStep {
  const i = Math.min(Math.max(state.stepIndex, 0), LADDER_ORDER.length - 1);
  return LADDER_ORDER[i]!;
}

export function isExhausted(state: LadderState): boolean {
  return state.stepIndex >= LADDER_ORDER.length;
}

function sameAction(a: FormActionCmd, b: FormActionCmd): boolean {
  return (
    a.kind === b.kind && (a.ref ?? '') === (b.ref ?? '') && (a.value ?? '') === (b.value ?? '')
  );
}

/**
 * Record the outcome of an action. Only actions that did not make progress are
 * remembered as failed; a progressed action leaves the state unchanged.
 */
export function recordAttempt(
  state: LadderState,
  action: FormActionCmd | undefined,
  progressed: boolean,
): LadderState {
  if (!action || progressed) return state;
  if (state.attemptedActions.some((a) => sameAction(a, action))) return state;
  return { ...state, attemptedActions: [...state.attemptedActions, { ...action }] };
}

/**
 * Move to the next ladder step (repeated signature or no progress). Never a
 * hand-off. The attempted-action list resets when the signature changed.
 */
export function advance(state: LadderState, newSignature: string): LadderState {
  const changed = newSignature !== state.signatureAtStepStart;
  return {
    stepIndex: Math.min(state.stepIndex + 1, LADDER_ORDER.length),
    attemptedActions: changed ? [] : state.attemptedActions,
    signatureAtStepStart: newSignature,
  };
}

/** Start over at step 0 (exhausted, no blocker claim). */
export function restart(_state: LadderState, newSignature: string): LadderState {
  return initLadder(newSignature);
}

/** True when an identical (kind, ref, value) action already failed at this signature. */
export function wouldRepeatFailedAction(state: LadderState, candidate: FormActionCmd): boolean {
  return state.attemptedActions.some((a) => sameAction(a, candidate));
}

/**
 * Pick another visible option for the `useAnotherOption` step: email first,
 * and only if none exists, google/apple/phone. Clickable buttons/links only.
 */
export function pickAnotherOption(
  candidates: InteractableSnapshot['items'],
): Interactable | undefined {
  const clickable = candidates.filter((c) => c.kind === 'button' && !c.disabled);
  return (
    clickable.find((c) => /email/i.test(c.label)) ??
    clickable.find((c) => /google|apple|phone/i.test(c.label))
  );
}
