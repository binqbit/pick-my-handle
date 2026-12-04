/**
 * PickMyHandle shared domain types.
 *
 * These are framework-agnostic (no React, no Playwright) and are the single
 * source of truth shared by the web UI and the local agent. Names match the
 * authoritative design in `.kiro/specs/pick-my-handle/design.md` exactly so the
 * three packages interoperate without translation.
 */

import type { CheckMethod, CheckProbe } from './checks.js';
import type { PreparationConfig, PipelineNodeView } from './registration.js';
import type { BrandSetupInput } from './brand.js';

// ---------------------------------------------------------------------------
// Handle and Service
// ---------------------------------------------------------------------------

/** The desired brand name/handle. */
export type Handle = string;

/** Stable service id, e.g. "github", "telegram". */
export type ServiceId = string;

/** A naming rule a handle must satisfy for a given service. */
export interface NamingRule {
  /** Stable id used in the rejection reason. */
  id: string;
  /** Human-readable explanation shown when the rule fails. */
  description: string;
  /** Returns true when the handle satisfies the rule. */
  test: (name: Handle) => boolean;
}

/** Broad grouping for the UI's top-lists. */
export type ServiceCategory =
  'social' | 'developer' | 'content' | 'gaming' | 'commerce' | 'professional' | 'messaging';

export interface ServiceDescriptor {
  id: ServiceId;
  displayName: string;
  tier: 'mandatory' | 'future' | 'optional';
  /** manual-app => e.g. Telegram; never auto-driven. */
  capability: 'api' | 'browser' | 'manual-app';
  mode: 'live' | 'test';
  namingRules?: NamingRule[];
  /** Grouping for top-lists in the UI. */
  category?: ServiceCategory;
  /**
   * How this service's availability is checked. When omitted, treated as
   * "manual". Only `public-http` / `public-api` are checked automatically in
   * this release; `auth-required` is planned for the next release.
   */
  checkMethod?: CheckMethod;
  /** Declarative probe used when checkMethod is public-http/public-api. */
  checkProbe?: CheckProbe;
  /**
   * General popularity/importance 1–100 (higher = more important). Used to
   * order services deterministically when no brand-specific ranking applies.
   */
  popularity?: number;
}

// ---------------------------------------------------------------------------
// Availability (four states)
// ---------------------------------------------------------------------------

export type AvailabilityState = 'available' | 'taken' | 'invalid' | 'unverified';

export type ResultSource =
  | { kind: 'platform'; via: 'api' | 'browser' }
  | { kind: 'manual' } // user asserted
  | { kind: 'test' }; // mock scenario, UI badges as TEST

export interface AvailabilityResult {
  service: ServiceId;
  name: Handle;
  state: AvailabilityState;
  /** Required for "invalid" and "unverified". */
  reason?: string;
  source: ResultSource;
  checkedAt: number;
}

// ---------------------------------------------------------------------------
// Coverage and Plan
// ---------------------------------------------------------------------------

export type CoverageMode = 'mandatoryOnly' | 'mandatoryPlusFuture' | 'all';

export interface ServiceSelection {
  mandatory: ServiceId[];
  future: ServiceId[];
}

export interface PlannedService {
  service: ServiceId;
  availability: AvailabilityState;
  /** e.g. skip when "taken"/"invalid". */
  willAttempt: boolean;
}

export interface LaunchPlan {
  name: Handle;
  services: PlannedService[];
  /** Must be true before launch. */
  confirmed: boolean;
}

// ---------------------------------------------------------------------------
// AccountEntry and the three independent statuses
// ---------------------------------------------------------------------------

export type StatusKind = 'registration' | 'brandSetup' | 'securitySetup';
export type StatusValue = 'notStarted' | 'inProgress' | 'needsHuman' | 'done' | 'failed';

export interface StatusDetail {
  value: StatusValue;
  /** platform-confirmed vs manual must be distinguishable. */
  source: ResultSource;
  updatedAt: number;
}

export interface AccountStatus {
  registration: StatusDetail;
  brandSetup: StatusDetail;
  securitySetup: StatusDetail;
}

export interface AccountEntry {
  service: ServiceId;
  handle: Handle;
  url: string;
  login: string;
  statuses: AccountStatus;
  /** name or link in the user's password manager ONLY — never a secret. */
  passwordRef?: string;
}

/** Secret-free registry export shape produced by `exportRegistry`. */
export interface RegistryExport {
  version: 1;
  accounts: Array<{
    service: ServiceId;
    handle: Handle;
    url: string;
    login: string;
    statuses: AccountStatus;
    passwordRef: string | null;
  }>;
}

// ---------------------------------------------------------------------------
// Automation task, step, session, checkpoint
// ---------------------------------------------------------------------------

export type TaskId = string;
export type SessionId = string;

export type HumanReason =
  | 'captcha'
  | 'challenge' // platform security check: bot-check, unusual activity, account lock
  | 'code'
  | 'phone' // phone number + SMS
  | 'deviceVerification'
  | 'payment'
  | 'consent' // accepting terms / creating the account is the user's decision
  | 'credentials'
  | 'noKey';

export interface AutomationStep {
  id: string;
  kind: 'fillNonSecret' | 'navigate' | 'submit' | 'humanHandoff';
  /** Present when kind === "humanHandoff". */
  humanReason?: HumanReason;
  completed: boolean;
  manualConfirmed?: boolean;
}

export interface AutomationTask {
  id: TaskId;
  service: ServiceId;
  /** stable per (name, service) to prevent duplicates. */
  idempotencyKey: string;
  steps: AutomationStep[];
  /** index of next step to run. */
  cursor: number;
}

export interface SessionState {
  sessionId: SessionId;
  service: ServiceId;
  /** Playwright storageState snapshot. */
  storageState: unknown;
  taskCursor: number;
}

export type AutonomyLevel = 'AUTO' | 'USER_DECISION' | 'USER_REQUIRED';

export interface AutomationCheckpoint {
  taskId: TaskId;
  service: ServiceId;
  idempotencyKey: string;
  cursor: number;
  /** includes storageState snapshot. */
  sessionState: SessionState;
  pendingHuman?: { reason: HumanReason; instructions: string };
  /** handle/displayName/bio only — never secrets. */
  capturedNonSecret?: Record<string, string>;
  /** idempotency guard: registration already created. */
  createdMarker?: boolean;
}

// ---------------------------------------------------------------------------
// Control-channel message unions (UI <-> local Node agent)
// ---------------------------------------------------------------------------

export type UserDecision =
  | { kind: 'pickHandle'; handle: Handle }
  | { kind: 'acceptTos'; accepted: boolean }
  | { kind: 'acceptAvatar'; accepted: boolean }
  | { kind: 'confirmCreate'; confirmed: boolean };

/**
 * A user input event forwarded into a backend sandbox for manual control.
 * Coordinates are in the frame's device pixels (the UI normalizes from the
 * rendered canvas before sending).
 */
export type MouseButton = 'left' | 'right' | 'middle';

export type SandboxInput =
  | { kind: 'mousemove'; x: number; y: number; buttons?: number }
  | { kind: 'mousedown'; x: number; y: number; button?: MouseButton; clickCount?: number }
  | { kind: 'mouseup'; x: number; y: number; button?: MouseButton; clickCount?: number }
  | { kind: 'click'; x: number; y: number; button?: MouseButton; clickCount?: number }
  | { kind: 'scroll'; x: number; y: number; deltaY: number; deltaX?: number }
  /** A non-text key (Backspace, Enter, arrows, shortcuts). `modifiers` is a CDP bitmask. */
  | { kind: 'key'; key: string; modifiers?: number }
  /** Printable text (inserted as-is). */
  | { kind: 'text'; text: string };

/** A browser-navigation command the UI sends for a Sandbox. */
export type NavigationCommand =
  | { kind: 'back' }
  | { kind: 'forward' }
  | { kind: 'reload' }
  /** `url` must be 1..2048 chars; validated by the agent. */
  | { kind: 'goto'; url: string };

/** Live navigation state the agent reports for a Sandbox. */
export interface NavigationState {
  service: ServiceId;
  /** 1..2048 chars. */
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

/** UI -> Agent (commands). */
export type UiToAgent =
  | { type: 'start'; taskId: TaskId; service: ServiceId; plan: LaunchPlan }
  | { type: 'resume'; sessionId: SessionId }
  | { type: 'abort'; taskId: TaskId }
  | { type: 'userCompleted'; taskId: TaskId }
  | { type: 'userDecision'; taskId: TaskId; decision: UserDecision }
  /** Request an availability check for `name`; optional service id subset. */
  | { type: 'checkAvailability'; requestId: string; name: Handle; serviceIds?: ServiceId[] }
  /** Request handle suggestions from raw input (username / brand name / description). */
  | { type: 'suggestHandles'; requestId: string; input: string }
  /** Rank services for a brand description (ordered + mandatory/future counts). */
  | { type: 'rankServices'; requestId: string; description: string }
  /** Open a live screencast view of a backend sandbox session. */
  | { type: 'openSandboxView'; service: ServiceId }
  /** Stop streaming a sandbox session. */
  | { type: 'closeSandboxView'; service: ServiceId }
  /** Forward a user input event into a backend sandbox (manual control). */
  | { type: 'sandboxInput'; service: ServiceId; input: SandboxInput }
  /**
   * Launch the full registration pipeline. The agent builds the foundation-first
   * order (email -> registrar -> services) and runs it sequentially, opening a
   * sandbox per node and keeping it open for live view/manual control.
   */
  | {
      type: 'launchPipeline';
      handle: Handle;
      preparation: PreparationConfig;
      /** Service ids to attempt, in priority order (from the confirmed plan). */
      services: ServiceId[];
      /** Domain fqdns to register, if any (e.g. "brand.com"). */
      domains?: string[];
    }
  /**
   * Resume a paused node. `mode` distinguishes:
   *  - "didItMyself": the user performed the step themselves in the live view;
   *    the agent re-reconciles to see what actually changed before continuing.
   *  - "letAgentDecide": the user did nothing and hands the choice back to the
   *    agent, which should pick the most likely option and proceed on its own.
   */
  | { type: 'pipelineUserCompleted'; nodeId: string; mode?: 'didItMyself' | 'letAgentDecide' }
  /**
   * A free-text message from the user to the agent (debug chat sidebar). The
   * agent interprets it as EITHER a question (answered with agentMessage) OR a
   * command that controls the current pipeline node: pause/stop, resume, a hint,
   * or an override like "log in with this login+password instead of registering".
   */
  | { type: 'agentChat'; requestId: string; text: string }
  /** Re-send the current pipeline snapshot + credentials (e.g. after a UI reload). */
  | { type: 'pipelineSync' }
  /**
   * Explicit run control for the whole pipeline. "stop" halts the agent as soon
   * as possible and waits; "resume" continues from where it stopped. These are
   * reliable buttons, independent of the free-text chat.
   */
  | { type: 'pipelineControl'; action: 'stop' | 'resume' }
  /**
   * Reorder the PENDING (not-yet-started) nodes. `order` is the desired list of
   * nodeIds for the remaining queue; already-done / in-progress nodes keep their
   * place. Lets the user drag cards to change which service is tackled next.
   */
  | { type: 'pipelineReorder'; order: string[] }
  /** Jump the given node to the FRONT of the pending queue and run it next. */
  | { type: 'pipelineStartNode'; nodeId: string }
  /** Drive a sandbox's browser history/URL directly from the Navigation_Bar. */
  | { type: 'navigate'; service: ServiceId; command: NavigationCommand }
  /** Put a node under Manual_Control: the agent stops acting on it. */
  | { type: 'takeoverNode'; nodeId: string }
  /** Return a node from Manual_Control to the agent. */
  | { type: 'handBackNode'; nodeId: string }
  /** The user's answer to `submitOutcomeUnknown`: did the last submission go through? */
  | { type: 'confirmSubmitOutcome'; service: ServiceId; outcome: 'accepted' | 'rejected' }
  /** Fill public profile fields (name, bio, links, avatar) of already registered accounts. */
  | {
      type: 'startBrandSetup';
      handle: Handle;
      brand: BrandSetupInput;
      /** viewKeys of the accounts to process. Only nodes with registration done are handled. */
      viewKeys: ServiceId[];
    };

/** Agent -> UI (events / streams). */
export type AgentToUi =
  | { type: 'currentAction'; taskId: TaskId; service: ServiceId; description: string }
  | { type: 'needsHuman'; taskId: TaskId; reason: HumanReason; instructions: string }
  | {
      type: 'status';
      service: ServiceId;
      kind: StatusKind;
      value: StatusValue;
      source: ResultSource;
    }
  | { type: 'checkpointed'; taskId: TaskId; cursor: number }
  | { type: 'error'; taskId: TaskId; reason: string }
  | { type: 'agentReady'; version: string }
  /** Streamed as each service resolves during a checkAvailability run. */
  | { type: 'availabilityResult'; requestId: string; result: AvailabilityResult }
  /** Emitted once a checkAvailability run completes. */
  | { type: 'availabilityDone'; requestId: string; name: Handle; reportPath?: string }
  /** Handle suggestions in response to a suggestHandles request. */
  | {
      type: 'handleSuggestions';
      requestId: string;
      kind: 'username' | 'brandName' | 'description';
      candidates: Handle[];
      /** True when an LLM enriched the list; false for the deterministic fallback. */
      enriched: boolean;
    }
  /** Brand-aware service ranking in response to a rankServices request. */
  | {
      type: 'serviceRanking';
      requestId: string;
      order: ServiceId[];
      mandatoryCount: number;
      futureCount: number;
      /** True when an LLM produced the ranking; false for the deterministic fallback. */
      enriched: boolean;
    }
  /** A live frame from a backend sandbox screencast (base64 JPEG). */
  | {
      type: 'screencastFrame';
      service: ServiceId;
      /** base64-encoded JPEG (no data: prefix). */
      data: string;
      /** Natural device dimensions of the frame, for input coordinate mapping. */
      width: number;
      height: number;
    }
  /** Confirms a sandbox view is now streaming (or reports it can't). */
  | { type: 'sandboxViewOpened'; service: ServiceId; ok: boolean; reason?: string }
  /**
   * A user input event was rejected and nothing was sent to the page
   * (e.g. pasted text over the 10,000-character limit).
   */
  | {
      type: 'sandboxInputError';
      service: ServiceId;
      error: 'text-too-long';
      /** Human-readable message for the user. */
      message: string;
      length: number;
      max: number;
    }
  /**
   * The frame stream of an open sandbox view stopped delivering frames. The
   * browser context stays open; the next `screencastFrame` means it resumed.
   */
  | { type: 'sandboxStreamInterrupted'; service: ServiceId; reason: string }
  /**
   * The Browser_Session was restarted from the Workspace profile (Restore).
   * `message` tells the user previous tabs/page state may not have been kept.
   * `service` is the view key when a view of this Workspace is open here.
   */
  | { type: 'sandboxSessionRestored'; workspaceId: string; service?: ServiceId; message: string }
  /**
   * Current page state of a sandbox (active tab URL and frame), reported on
   * Reconnect and before a repeated form submission. `submitState` is the
   * form-submit guard state of the node behind this view.
   */
  | {
      type: 'sandboxPageState';
      service: ServiceId;
      url: string;
      frame: string;
      submitState: 'idle' | 'pending' | 'accepted' | 'rejected' | 'undetermined';
    }
  /**
   * The outcome of the last form submission is unknown (no result within 30 s).
   * The agent will not re-submit; the user confirms with `confirmSubmitOutcome`.
   */
  | {
      type: 'submitOutcomeUnknown';
      service: ServiceId;
      message: string;
      url?: string;
      frame?: string;
    }
  /** Full pipeline snapshot: ordered nodes + their live session status. */
  | { type: 'pipeline'; nodes: PipelineNodeView[] }
  /** A single node's status changed. */
  | { type: 'pipelineNode'; node: PipelineNodeView }
  /** Live navigation state (url/history/loading) of a sandbox. */
  | { type: 'navigationState'; state: NavigationState }
  /** A navigation command failed or was rejected. */
  | { type: 'navigationError'; service: ServiceId; reason: string }
  /** Whether a node is driven by the agent or by the user. */
  | { type: 'controlState'; nodeId: string; mode: 'agent' | 'manual' }
  /**
   * A chat message FROM the agent (debug chat sidebar). `role` distinguishes a
   * direct reply to the user from an unprompted status note the agent emits as
   * it works (e.g. "filling date of birth", "paused: CAPTCHA on Gmail").
   */
  | {
      type: 'agentMessage';
      /** Echoes the agentChat requestId for a direct reply; absent for status notes. */
      requestId?: string;
      role: 'reply' | 'status';
      text: string;
      /** Optional node/service the message relates to. */
      viewKey?: string;
      at: number;
    }
  /**
   * A credential the agent generated for a node, surfaced for export (Registry).
   * The password is generated by the agent (never pre-entered by the user) and
   * is only ever sent here for the user's password manager — never persisted in
   * exports as plaintext beyond this live session hand-off.
   */
  | {
      type: 'pipelineCredential';
      nodeId: string;
      viewKey: string;
      displayName: string;
      /** The login/handle used for this account (username or email). */
      login: Handle;
      /** The agent-generated password for this account. */
      password: string;
    };

/** Typed bidirectional channel contract implemented by MockAgent (and later PlaywrightAgent). */
export interface AgentControlChannel {
  send(msg: UiToAgent): void;
  on<T extends AgentToUi['type']>(
    type: T,
    handler: (msg: Extract<AgentToUi, { type: T }>) => void,
  ): void;
  close(): void;
}
