import type { FormActionCmd, Interactable } from '../../sandbox/browserSandbox.js';
import type { ConsentGrant, ConsentItem, ConsentStep } from './types.js';

/**
 * Consent_Step detection (agent-compliance-alignment, area D).
 *
 * Agreeing to a site's terms or pressing the final "Create account" / "Sign up"
 * / "Agree and join" is the user's decision (USER_DECISION). These pure
 * functions find such elements on the page and decide whether a planned action
 * is covered by an explicit one-shot grant from the user. When in doubt the
 * element counts as consent and the agent pauses.
 */

/**
 * Labels whose activation means consent or final account creation. Anchored,
 * so "Sign up with email", "Continue with Google", "Use email instead" and a
 * cookie banner's "Accept all" do not match.
 */
export const CONSENT_LABEL =
  /^\s*(create (an |my |your )?account|sign ?up|register|join( now)?|agree( and| &) (join|continue)|i agree|agree|i accept|accept (the )?terms.*)\s*[.!]?\s*$/i;

/** Checkbox labels that refer to terms / policies. */
export const TERMS_LABEL = /terms|conditions|privacy|polic|agree|eula|user agreement/i;

/** Buttons that advance a form; under a visible consent notice they imply consent. */
export const ADVANCE_LABEL = /continue|next|submit|create|sign ?up|agree|join|register|done/i;

export function isConsentLabel(label: string | null | undefined): boolean {
  return CONSENT_LABEL.test(label ?? '');
}

/**
 * Labels of controls that start account creation. Anchored like CONSENT_LABEL,
 * so "Sign up with email" or "Continue with Google" do not match.
 */
export const CREATE_ACCOUNT_LABEL =
  /^\s*(create (an |my |your )?account|sign ?up|register|join( now)?)\s*[.!]?\s*$/i;

/** True for a control that must never be activated while the node goal is `login`. */
export function isCreateAccountControl(label: string | null | undefined): boolean {
  return CREATE_ACCOUNT_LABEL.test(label ?? '');
}

/** True when a control may be activated for the given goal (create-account controls are blocked on `login`). */
export function isClickAllowedForGoal(label: string | null | undefined, goal: 'login' | 'signup'): boolean {
  return !(goal === 'login' && isCreateAccountControl(label));
}

/** origin + pathname of a URL (the raw string when it does not parse). */
export function pageKeyOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url;
  }
}

export interface ConsentInput {
  url: string;
  items: readonly Interactable[];
  /** Visible "By clicking …, you agree …" notice texts (never title or URL). */
  notices: readonly string[];
}

function isCheckbox(it: Interactable): boolean {
  return it.kind === 'input' && (it.inputType ?? '').toLowerCase() === 'checkbox';
}

/** The consent step on the page, or null when there is none. */
export function detectConsentStep(input: ConsentInput): ConsentStep | null {
  const notice = input.notices.map((n) => n.trim()).find((n) => n.length > 0);
  const items: ConsentItem[] = [];
  const seen = new Set<string>();
  const add = (it: Interactable, kind: ConsentItem['kind']) => {
    if (seen.has(it.ref)) return;
    seen.add(it.ref);
    items.push({ ref: it.ref, label: it.label, kind });
  };

  for (const it of input.items) {
    if (it.kind === 'button') {
      if (isConsentLabel(it.label) || (notice && ADVANCE_LABEL.test(it.label))) add(it, 'button');
    } else if (isCheckbox(it) && TERMS_LABEL.test(it.label)) {
      add(it, 'checkbox');
    }
  }
  if (items.length === 0) return null;
  return { pageKey: pageKeyOf(input.url), items, ...(notice ? { notice } : {}) };
}

/** True when the action activates one of the consent step's elements. */
export function isConsentAction(action: FormActionCmd, consent: ConsentStep | null): boolean {
  if (!consent || !action.ref) return false;
  if (action.kind !== 'click' && action.kind !== 'fill' && action.kind !== 'select') return false;
  return consent.items.some((it) => it.ref === action.ref);
}

function norm(label: string): string {
  return label.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * True when `grant` covers this consent action: same page, the element's label
 * is one the user confirmed, and the grant is not used up. `appliedLabels`
 * holds the granted labels already performed in this drive (each at most once).
 */
export function grants(
  grant: ConsentGrant | null | undefined,
  action: FormActionCmd,
  consent: ConsentStep | null,
  appliedLabels: ReadonlySet<string> = new Set(),
): boolean {
  if (!grant || grant.used || !consent) return false;
  if (grant.pageKey !== consent.pageKey) return false;
  const item = consent.items.find((it) => it.ref === action.ref);
  if (!item) return false;
  const label = norm(item.label);
  if (appliedLabels.has(label)) return false;
  return grant.labels.some((l) => norm(l) === label);
}

/** Record a granted label as performed; marks the grant used once every label is done. */
export function consumeGrant(grant: ConsentGrant, label: string, appliedLabels: Set<string>): void {
  appliedLabels.add(norm(label));
  if (grant.labels.every((l) => appliedLabels.has(norm(l)))) grant.used = true;
}

/** Normalised label key (exported for callers that track applied labels). */
export const consentLabelKey = norm;
