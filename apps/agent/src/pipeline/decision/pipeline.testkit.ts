/**
 * Shared, deterministic test kit for DecisionPipelineAgent tests.
 * No real timers, network, or browser: a scripted LlmClient, an in-memory
 * BrowserSandbox stand-in, and builders for interactables / raw elements /
 * visibility facts.
 */
import type { BrandProfile } from '@pmh/core';
import type { BrowserSandbox, FormActionCmd, Interactable } from '../../sandbox/browserSandbox.js';
import type { RawElement } from './analysis.js';
import type { DecisionLogger } from './decisionLog.js';
import { DecisionPipelineAgent, type DecisionPipelineOptions } from './pipeline.js';
import { PLANNER_SYSTEM_PROMPT } from './planner.js';
import type {
  LlmClient,
  PlannerOutput,
  RawResponse,
  UserMessage,
  VerifierResult,
  VisibilityFacts,
} from './types.js';
import { VERIFIER_SYSTEM_PROMPT } from './verifier.js';

// ---------------------------------------------------------------------------
// Scripted LLM
// ---------------------------------------------------------------------------

export interface LlmCall {
  kind: 'planner' | 'verifier';
  /** 0-based index among calls of the same kind. */
  index: number;
  system: string;
  message: UserMessage;
  /** The text part of the user message. */
  text: string;
  /** Parsed JSON of `text` (planner only; undefined when not JSON). */
  input?: PlannerInput;
  hasImage: boolean;
}

/** Shape of the planner user JSON (see buildPlannerUserText). */
export interface PlannerInput {
  page: { url: string; title: string };
  facts: Record<string, string>;
  elements: (Interactable & { visibility?: VisibilityFacts })[];
  blockerCandidates: {
    evidenceRef: string;
    type: string;
    evidence: string;
    facts: VisibilityFacts;
  }[];
  ladderStep: string;
  goal: string;
  userInstruction?: string;
  previousBlockerRejected?: { type: string; reason: string };
  autoConsent?: boolean;
}

export type PlannerStep = Partial<PlannerOutput> | RawResponse | string | Error;
export type VerifierStep = Partial<VerifierResult> | RawResponse | string | Error;
export type PlannerScript = PlannerStep[] | ((call: LlmCall) => PlannerStep);
export type VerifierScript = VerifierStep[] | ((call: LlmCall) => VerifierStep);

export interface ScriptedLlm extends LlmClient {
  readonly calls: LlmCall[];
  readonly plannerCalls: LlmCall[];
  readonly verifierCalls: LlmCall[];
  readonly plannerCount: number;
  readonly verifierCount: number;
}

/** Wrap content in the OpenAI chat-completions body shape. */
export function chatBody(content: string): string {
  return JSON.stringify({ choices: [{ message: { content } }] });
}

export function ok(content: string): RawResponse {
  return { status: 200, body: chatBody(content) };
}

function textOf(msg: UserMessage): string {
  if (typeof msg.content === 'string') return msg.content;
  return msg.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
}

function hasImageIn(msg: UserMessage): boolean {
  return Array.isArray(msg.content) && msg.content.some((p) => p.type === 'image_url');
}

function toResponse(step: PlannerStep | VerifierStep, kind: 'planner' | 'verifier'): RawResponse {
  if (step instanceof Error) throw step;
  if (typeof step === 'string') return ok(step);
  if (
    typeof (step as RawResponse).status === 'number' &&
    typeof (step as RawResponse).body === 'string'
  ) {
    return step as RawResponse;
  }
  if (kind === 'verifier') {
    const v = step as Partial<VerifierResult>;
    return ok(
      JSON.stringify({
        verdict: v.verdict ?? 'not_confirmed',
        type: v.type ?? 'captcha',
        whatIsVisible: v.whatIsVisible ?? 'a CAPTCHA challenge',
        reason: v.reason ?? 'scripted verdict',
      }),
    );
  }
  return ok(JSON.stringify({ actions: [], ...(step as Partial<PlannerOutput>) }));
}

function pick<T>(script: T[] | ((call: LlmCall) => T) | undefined, call: LlmCall, fallback: T): T {
  if (!script) return fallback;
  if (typeof script === 'function') return script(call);
  if (script.length === 0) return fallback;
  return script[Math.min(call.index, script.length - 1)]!; // last step repeats
}

/**
 * Fake LlmClient. Planner calls (PLANNER_SYSTEM_PROMPT) and verifier calls
 * (VERIFIER_SYSTEM_PROMPT) are told apart by system prompt. Array scripts are
 * indexed by per-kind call count and the last step repeats. Defaults: planner
 * returns no actions; verifier returns `not_confirmed`.
 */
export function scriptedLlm(
  script: { planner?: PlannerScript; verifier?: VerifierScript } = {},
): ScriptedLlm {
  const calls: LlmCall[] = [];
  const plannerCalls: LlmCall[] = [];
  const verifierCalls: LlmCall[] = [];

  return {
    calls,
    plannerCalls,
    verifierCalls,
    get plannerCount() {
      return plannerCalls.length;
    },
    get verifierCount() {
      return verifierCalls.length;
    },
    async send(system, message): Promise<RawResponse> {
      const kind =
        system === PLANNER_SYSTEM_PROMPT
          ? 'planner'
          : system === VERIFIER_SYSTEM_PROMPT
            ? 'verifier'
            : null;
      if (!kind) throw new Error('scriptedLlm: unknown system prompt');
      const bucket = kind === 'planner' ? plannerCalls : verifierCalls;
      const text = textOf(message);
      let input: PlannerInput | undefined;
      if (kind === 'planner') {
        try {
          input = JSON.parse(text) as PlannerInput;
        } catch {
          input = undefined;
        }
      }
      const call: LlmCall = {
        kind,
        index: bucket.length,
        system,
        message,
        text,
        ...(input ? { input } : {}),
        hasImage: hasImageIn(message),
      };
      bucket.push(call);
      calls.push(call);
      const step =
        kind === 'planner'
          ? pick<PlannerStep>(script.planner, call, { actions: [] })
          : pick<VerifierStep>(script.verifier, call, { verdict: 'not_confirmed' });
      return toResponse(step, kind);
    },
  };
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

export function visibleFacts(over: Partial<VisibilityFacts> = {}): VisibilityFacts {
  return {
    rendered: true,
    visible: true,
    inViewport: true,
    nonZeroSize: true,
    ariaHiddenAncestor: false,
    isInvisibleRecaptchaBadge: false,
    ...over,
  };
}

export function hiddenFacts(over: Partial<VisibilityFacts> = {}): VisibilityFacts {
  return visibleFacts({ visible: false, inViewport: false, ...over });
}

export function inputItem(
  ref: string,
  label: string,
  over: Partial<Interactable> = {},
): Interactable {
  return { ref, kind: 'input', label, inputType: 'text', value: '', ...over };
}

export function buttonItem(
  ref: string,
  label: string,
  over: Partial<Interactable> = {},
): Interactable {
  return { ref, kind: 'button', label, ...over };
}

/** Raw element for a challenge iframe (default: visible, on screen). */
export function rawIframe(
  ref: string,
  src: string,
  facts: VisibilityFacts = visibleFacts(),
): RawElement {
  return { ref, source: 'iframe', tag: 'iframe', src, facts };
}

export const CAPTCHA_CHALLENGE_SRC = 'https://www.google.com/recaptcha/api2/bframe?hl=en';

/** Off-screen invisible reCAPTCHA badge anchor iframe. */
export function rawBadgeIframe(ref = 'pmh-blk-badge'): RawElement {
  return rawIframe(
    ref,
    'https://www.google.com/recaptcha/api2/anchor?ar=1',
    hiddenFacts({ isInvisibleRecaptchaBadge: true }),
  );
}

/** Hidden aria-hidden "captcha required" text element (not a candidate by itself). */
export function rawHiddenText(ref = 'pmh-blk-hidden', text = 'captcha required'): RawElement {
  return {
    ref,
    source: 'text',
    tag: 'div',
    text,
    facts: hiddenFacts({ ariaHiddenAncestor: true }),
  };
}

export function brandProfile(over: Partial<BrandProfile> = {}): BrandProfile {
  return { brandName: 'Acme', firstName: 'Ann', birthDate: '1998-04-12', ...over };
}

// ---------------------------------------------------------------------------
// Fake sandbox
// ---------------------------------------------------------------------------

export interface FakeSandboxState {
  url: string;
  title: string;
  items: Interactable[];
  raw: RawElement[];
}

export interface FakeSandboxConfig {
  url?: string;
  title?: string;
  interactables?: Interactable[];
  /** Raw elements returned by the in-page collector (blocker candidates etc.). */
  raw?: RawElement[];
  screenshot?: string | null;
  /** Per-action effect by `${kind}:${ref}` (click) after the default fill/select effect. */
  effects?: Record<string, (state: FakeSandboxState, action: FormActionCmd) => void>;
  /** Catch-all effect hook run after the default effect. */
  onAction?: (action: FormActionCmd, state: FakeSandboxState) => void;
  /** Make applyFormAction report failure for a given action. */
  failAction?: (action: FormActionCmd) => boolean;
  /** Visible page text (`visibleText()`); default ''. */
  text?: string | ((state: FakeSandboxState) => string);
}

export interface FakeSandbox {
  /** Cast to the real type: only the surface the pipeline and analysis use. */
  sandbox: BrowserSandbox;
  state: FakeSandboxState;
  /** Every action passed to applyFormAction, in order. */
  actions: FormActionCmd[];
  screenshotCalls: number;
  waitReadyCalls: number;
  value(ref: string): string;
}

export const FAKE_SCREENSHOT = 'FAKE_SCREENSHOT_BASE64';

/**
 * In-memory BrowserSandbox. Implements waitReady, describeInteractables,
 * getPage().evaluate (returns the raw elements), screenshotBase64 and
 * applyFormAction (records and, by default, fill/select set the item value so
 * the page signature changes; clicks change nothing unless an effect is given).
 */
export function fakeSandbox(cfg: FakeSandboxConfig = {}): FakeSandbox {
  const state: FakeSandboxState = {
    url: cfg.url ?? 'https://example.test/signup',
    title: cfg.title ?? 'Sign up',
    items: (cfg.interactables ?? []).map((i) => ({ ...i })),
    raw: cfg.raw ?? [],
  };
  const actions: FormActionCmd[] = [];
  const fake: FakeSandbox = {
    sandbox: undefined as unknown as BrowserSandbox,
    state,
    actions,
    screenshotCalls: 0,
    waitReadyCalls: 0,
    value: (ref) => state.items.find((i) => i.ref === ref)?.value ?? '',
  };

  const impl = {
    async waitReady(): Promise<boolean> {
      fake.waitReadyCalls++;
      return true;
    },
    async describeInteractables() {
      return { url: state.url, title: state.title, items: state.items.map((i) => ({ ...i })) };
    },
    getPage() {
      return { evaluate: async () => state.raw.map((r) => ({ ...r })) };
    },
    async visibleText(): Promise<string> {
      return typeof cfg.text === 'function' ? cfg.text(state) : (cfg.text ?? '');
    },
    async screenshotBase64(): Promise<string> {
      fake.screenshotCalls++;
      if (cfg.screenshot === null) throw new Error('screenshot unavailable');
      return cfg.screenshot ?? FAKE_SCREENSHOT;
    },
    async applyFormAction(action: FormActionCmd): Promise<{ ok: boolean; message?: string }> {
      actions.push({ ...action });
      if (cfg.failAction?.(action)) return { ok: false, message: 'scripted failure' };
      const item = state.items.find((i) => i.ref === action.ref);
      if ((action.kind === 'fill' || action.kind === 'select') && item)
        item.value = action.value ?? '';
      cfg.effects?.[`${action.kind}:${action.ref ?? ''}`]?.(state, action);
      cfg.onAction?.(action, state);
      return { ok: true };
    },
  };
  fake.sandbox = impl as unknown as BrowserSandbox;
  return fake;
}

// ---------------------------------------------------------------------------
// Agent factory
// ---------------------------------------------------------------------------

export interface LogRecord {
  event:
    | 'plannerDecision'
    | 'blockerClaimed'
    | 'verificationCompleted'
    | 'handoffRequested'
    | 'ladderAdvanced';
  args: unknown[];
}

export function capturingLogger(): { logger: DecisionLogger; records: LogRecord[] } {
  const records: LogRecord[] = [];
  const rec =
    (event: LogRecord['event']) =>
    async (...args: unknown[]): Promise<void> => {
      records.push({ event, args });
    };
  const logger: DecisionLogger = {
    plannerDecision: rec('plannerDecision'),
    blockerClaimed: rec('blockerClaimed'),
    verificationCompleted: rec('verificationCompleted'),
    handoffRequested: rec('handoffRequested'),
    ladderAdvanced: rec('ladderAdvanced'),
  };
  return { logger, records };
}

export interface MakeAgentOptions {
  planner?: PlannerScript;
  verifier?: VerifierScript;
  /** Use a prebuilt LLM instead of scripting one. */
  llm?: ScriptedLlm;
  /** Overrides for DecisionPipelineOptions (openAiApiKey: '' simulates no key). */
  options?: Partial<DecisionPipelineOptions>;
}

export function makeAgent(over: MakeAgentOptions = {}) {
  const llm = over.llm ?? scriptedLlm({ planner: over.planner, verifier: over.verifier });
  const { logger, records } = capturingLogger();
  const said: string[] = [];
  const progress: string[] = [];
  const agent = new DecisionPipelineAgent({
    openAiApiKey: 'test-key',
    openAiModel: 'test-model',
    onSay: (m) => said.push(m),
    onProgress: (l) => progress.push(l),
    llm,
    decisionLogger: logger,
    sleep: async () => {},
    ...over.options,
  });
  return { agent, llm, logger, records, said, progress };
}

/** Default drive() extras for tests. */
export const DRIVE_EXTRA = {
  password: 'pw-test-1',
  serviceName: 'Fake',
  email: 'me@example.test',
} as const;
