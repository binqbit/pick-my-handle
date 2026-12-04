import type { HumanReason, ServiceId } from './types.js';

/**
 * Registration foundations chosen in the Preparation step. These are set up
 * FIRST (before any social/dev registration) because later steps depend on
 * them — e.g. the agent pulls verification codes from the email session.
 */

/** Email provider where all accounts register (the primary brand mailbox). */
export type EmailProviderId = 'gmail' | 'microsoft' | 'proton' | 'custom';

export interface EmailProviderOption {
  id: EmailProviderId;
  displayName: string;
  /** Where the user confirms/sets up the mailbox. */
  url: string;
  /**
   * Mail domain of the provider's addresses (e.g. "gmail.com"), used to turn a
   * bare login ("alice") into an address ("alice@gmail.com"). Absent for "custom".
   */
  domain?: string;
}

export const EMAIL_PROVIDERS: EmailProviderOption[] = [
  {
    id: 'gmail',
    displayName: 'Gmail',
    url: 'https://accounts.google.com/signup',
    domain: 'gmail.com',
  },
  {
    id: 'microsoft',
    displayName: 'Microsoft / Outlook',
    url: 'https://signup.live.com',
    domain: 'outlook.com',
  },
  {
    id: 'proton',
    displayName: 'Proton Mail',
    url: 'https://account.proton.me/signup',
    domain: 'proton.me',
  },
  { id: 'custom', displayName: 'Connect existing email', url: '' },
];

/** Domain registrar where domain purchases/claims are authorized. */
export type RegistrarId = 'namecheap' | 'godaddy' | 'cloudflare' | 'porkbun';

export interface RegistrarOption {
  id: RegistrarId;
  displayName: string;
  url: string;
}

export const REGISTRARS: RegistrarOption[] = [
  { id: 'namecheap', displayName: 'Namecheap', url: 'https://www.namecheap.com' },
  { id: 'cloudflare', displayName: 'Cloudflare', url: 'https://dash.cloudflare.com' },
  { id: 'godaddy', displayName: 'GoDaddy', url: 'https://www.godaddy.com' },
  { id: 'porkbun', displayName: 'Porkbun', url: 'https://porkbun.com' },
];

/**
 * Basic, NON-SECRET profile info the agent may fill on signup forms. Secrets
 * (passwords, codes, payment) are never stored here — the human enters those.
 */
export interface BrandProfile {
  /**
   * The brand/display name — a single-name identity used wherever one name
   * field is enough (most platforms). It's the fallback for `firstName` on
   * first/last platforms. EITHER `brandName` OR `firstName` must be provided.
   */
  brandName?: string;
  /**
   * Given name, used on platforms that force a first/last split. Falls back to
   * `brandName`. EITHER `brandName` OR `firstName` must be provided.
   */
  firstName?: string;
  /** Optional — surname on first/last platforms. */
  lastName?: string;
  /**
   * Required — ISO date (YYYY-MM-DD). Most platforms gate signup on an age/DOB,
   * so this is a hard requirement to avoid being blocked mid-registration.
   */
  birthDate: string;
  /** Optional — phone number (E.164 preferred). Filled where a platform asks. */
  phone?: string;
  /**
   * Optional gender. When a platform forces a gender field and the user didn't
   * pick one, the agent selects a neutral "other / prefer not to say" option.
   */
  gender?: 'female' | 'male' | 'other';
  /** Optional one-line bio/description for profiles. */
  shortDescription?: string;
}

/** The user's preparation choices. */
export interface PreparationConfig {
  email: EmailProviderId;
  /** Existing email address when `email === "custom"`. */
  existingEmail?: string;
  /**
   * If the user ALREADY has a mailbox account, they can provide its login +
   * password here. When present, the agent SIGNS IN to this existing mailbox
   * instead of creating a new one.
   */
  emailLogin?: string;
  emailPassword?: string;
  /** Registrar for domains; omitted when no domains are in the plan. */
  registrar?: RegistrarId;
  /** Basic non-secret profile used to fill signup forms. */
  profile: BrandProfile;
  /**
   * Optional Workspace (user) identifier for this run. The agent derives each
   * browser profile from it plus the pipeline slot (service / foundation role),
   * so the same user + service reuses the same persistent profile across runs.
   * Defaults to "default" when omitted.
   */
  workspaceId?: string;
  /**
   * The user's standing permission, for this run, for the agent to accept a
   * site's terms on their behalf: press the final "Sign up" / "Create account"
   * / "Next" under a terms notice and tick terms checkboxes. Every such
   * acceptance is logged and reported in chat. Default (false / omitted): the
   * agent pauses at every consent step and waits for the user.
   */
  autoConsent?: boolean;
}

/** Validate the required profile fields. Returns a list of problems (empty = ok). */
export function validateProfile(p: Partial<BrandProfile> | undefined): string[] {
  const errors: string[] = [];
  const hasName = Boolean(p?.brandName?.trim() || p?.firstName?.trim());
  if (!hasName) errors.push('A brand name (or first name) is required.');
  if (!p?.birthDate || !/^\d{4}-\d{2}-\d{2}$/.test(p.birthDate)) {
    errors.push('Birth date is required (YYYY-MM-DD).');
  }
  return errors;
}

/**
 * Resolve the name fields to fill on a form.
 * - Single-name platforms: use brandName (fallback to firstName).
 * - First/last platforms: use firstName (fallback to brandName) + lastName.
 */
export function resolveNameForForm(p: BrandProfile): {
  displayName: string;
  firstName: string;
  lastName: string;
} {
  const brand = (p.brandName ?? '').trim();
  const first = (p.firstName ?? '').trim();
  return {
    displayName: brand || first,
    firstName: first || brand,
    lastName: (p.lastName ?? '').trim(),
  };
}

/**
 * A node in the registration pipeline. Foundation nodes (email, registrar) have
 * higher priority and run first; service nodes depend on them.
 */
export type PipelineKind = 'email' | 'registrar' | 'service';

export interface PipelineNode {
  id: string;
  kind: PipelineKind;
  /** For service nodes. */
  service?: ServiceId;
  displayName: string;
  /** Lower = earlier. email=0, registrar=1, services=10+ (by brand priority). */
  priority: number;
}

/** Live status of one of the agent's isolated browser sessions. */
export type SessionStatusKind =
  | 'queued' // not started yet
  | 'opening' // launching the isolated session
  | 'working' // agent performing non-secret steps
  | 'waitingForAgent' // paused — waiting on ANOTHER agent (e.g. Gmail for a code)
  | 'needsHuman' // paused — waiting for the user (captcha/login/code/…)
  | 'needsConfig' // paused — agent configuration missing (e.g. no LLM key)
  | 'done' // finished successfully
  | 'unverified' // stopped without a result (e.g. rate-limited, retry later)
  | 'failed'; // gave up with a reason

export interface SessionView {
  nodeId: string;
  kind: PipelineKind;
  displayName: string;
  /** The URL currently open in the agent's session. */
  url: string;
  status: SessionStatusKind;
  /** Short line describing the current action or why it's paused. */
  detail: string;
}

/**
 * A pipeline node as shown in the UI: identity + live session status. `service`
 * is the id used to open a live view (for service/domain nodes); foundation
 * nodes use their nodeId.
 */
export interface PipelineNodeView {
  nodeId: string;
  kind: PipelineKind;
  displayName: string;
  /** Key to open a live sandbox view for this node (service id or nodeId). */
  viewKey: string;
  status: SessionStatusKind;
  detail: string;
  /** Present when paused for a human. */
  humanReason?: HumanReason;
  /**
   * True when the agent has a logged-in/authenticated session for this node
   * (e.g. the Gmail mailbox is signed in, so it can be reused for codes).
   */
  authenticated?: boolean;
  /** True when a real account already exists for this handle+service. */
  accountExists?: boolean;
  /** The stage the node resumes at (registration/brandSetup/securitySetup). */
  resumeStage?: 'registration' | 'brandSetup' | 'securitySetup';
}

/**
 * Build the priority-ordered pipeline: email first, then (if domains exist) the
 * registrar, then services in the given priority order.
 *
 * @postcondition email node is first; registrar (if present) second; service
 *   nodes follow in `serviceOrder`; priorities are strictly increasing by tier.
 */
export function buildPipeline(
  prep: PreparationConfig,
  serviceOrder: ServiceId[],
  serviceNames: Record<ServiceId, string>,
  hasDomains: boolean,
): PipelineNode[] {
  const nodes: PipelineNode[] = [];

  nodes.push({
    id: 'foundation:email',
    kind: 'email',
    displayName: emailName(prep.email),
    priority: 0,
  });

  if (hasDomains && prep.registrar) {
    nodes.push({
      id: 'foundation:registrar',
      kind: 'registrar',
      displayName: registrarName(prep.registrar),
      priority: 1,
    });
  }

  serviceOrder.forEach((service, i) => {
    nodes.push({
      id: `service:${service}`,
      kind: 'service',
      service,
      displayName: serviceNames[service] ?? service,
      priority: 10 + i,
    });
  });

  return nodes.sort((a, b) => a.priority - b.priority);
}

function emailName(id: EmailProviderId): string {
  return EMAIL_PROVIDERS.find((e) => e.id === id)?.displayName ?? id;
}
function registrarName(id: RegistrarId): string {
  return REGISTRARS.find((r) => r.id === id)?.displayName ?? id;
}
