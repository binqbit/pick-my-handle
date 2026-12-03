/**
 * Guard against duplicate form submission across Stream_Connection reconnects.
 *
 * State machine: idle -> pending (submit) -> accepted | rejected | undetermined.
 * - A submit while pending is rejected (Req 5.11).
 * - If no result arrives within 30 s the outcome becomes `undetermined`; the
 *   guard never allows an automatic re-submit and asks the user to confirm
 *   (Req 5.12).
 * - Any submit after a determined result is only allowed together with a
 *   report of the current page state (active tab URL and frame) (Req 2.9).
 */

export type SubmitOutcome = "accepted" | "rejected" | "undetermined";

export type SubmitGuardState = "idle" | "pending" | SubmitOutcome;

export const SUBMIT_RESULT_TIMEOUT_MS = 30_000;

export interface PageState {
  /** URL of the active tab. */
  url: string;
  /** Current frame (name, id or URL) of the active tab. */
  frame: string;
}

export type SubmitDecision =
  | { allowed: true; pageState: PageState | null }
  | {
      allowed: false;
      reason: "pending" | "undetermined";
      /** Human readable message for the UI/agent. */
      message: string;
      /** True when the user must confirm the outcome before any new submit. */
      requiresUserConfirmation: boolean;
      pageState: PageState | null;
    };

export interface SubmitGuardTimer {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SubmitGuardOptions {
  timeoutMs?: number;
  timer?: SubmitGuardTimer;
  /** Returns the current active tab URL and frame. */
  getPageState?: () => PageState | null;
  /** Called when the outcome becomes undetermined (ask the user to confirm). */
  onUndetermined?: (pageState: PageState | null) => void;
  /** Called with the page state before a repeated submit is evaluated. */
  onPageStateReport?: (pageState: PageState | null) => void;
}

const defaultTimer: SubmitGuardTimer = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class SubmitGuard {
  private state: SubmitGuardState = "idle";
  private handle: unknown = null;
  private submitted = false;
  private readonly timeoutMs: number;
  private readonly timer: SubmitGuardTimer;
  private readonly opts: SubmitGuardOptions;

  constructor(opts: SubmitGuardOptions = {}) {
    this.opts = opts;
    this.timeoutMs = opts.timeoutMs ?? SUBMIT_RESULT_TIMEOUT_MS;
    this.timer = opts.timer ?? defaultTimer;
  }

  getState(): SubmitGuardState {
    return this.state;
  }

  /** Request permission to submit. Starts the 30 s result window when allowed. */
  submit(): SubmitDecision {
    const pageState = this.snapshot();
    // Report page state before any repeated submit (including rejected ones).
    if (this.submitted) this.opts.onPageStateReport?.(pageState);

    if (this.state === "pending") {
      return {
        allowed: false,
        reason: "pending",
        message: "очікує результат попередньої дії",
        requiresUserConfirmation: false,
        pageState,
      };
    }
    if (this.state === "undetermined") {
      return {
        allowed: false,
        reason: "undetermined",
        message: "результат попередньої відправки невизначений; потрібне підтвердження користувача",
        requiresUserConfirmation: true,
        pageState,
      };
    }

    this.submitted = true;
    this.state = "pending";
    this.handle = this.timer.setTimeout(() => this.onTimeout(), this.timeoutMs);
    return { allowed: true, pageState };
  }

  /**
   * Stream_Connection was re-established. Never resets state or re-submits;
   * returns the current page state so it can be shown to the user.
   */
  reconnect(): PageState | null {
    const pageState = this.snapshot();
    if (this.submitted) this.opts.onPageStateReport?.(pageState);
    return pageState;
  }

  /** Record the result of the first submission. Ignored unless pending. */
  resolve(outcome: SubmitOutcome): boolean {
    if (this.state !== "pending") return false;
    this.clear();
    this.state = outcome;
    if (outcome === "undetermined") this.opts.onUndetermined?.(this.snapshot());
    return true;
  }

  /** User confirmed the outcome after `undetermined`; unblocks the guard. */
  confirmByUser(outcome: "accepted" | "rejected"): boolean {
    if (this.state !== "undetermined") return false;
    this.state = outcome;
    return true;
  }

  dispose(): void {
    this.clear();
  }

  private onTimeout(): void {
    this.handle = null;
    if (this.state === "pending") this.resolve("undetermined");
  }

  private clear(): void {
    if (this.handle !== null) {
      this.timer.clearTimeout(this.handle);
      this.handle = null;
    }
  }

  private snapshot(): PageState | null {
    try {
      return this.opts.getPageState?.() ?? null;
    } catch {
      return null;
    }
  }
}

/** Minimal sandbox surface needed to read the page state. */
export interface PageStateSource {
  currentUrl(): string;
  getPage(): { mainFrame(): { name(): string; url(): string } } | null;
}

/** Active tab URL and current frame (main-frame name, else its URL) of a BrowserSandbox. */
export function sandboxPageState(sandbox: PageStateSource): PageState {
  const url = sandbox.currentUrl();
  let frame = 'main';
  try {
    const main = sandbox.getPage()?.mainFrame();
    if (main) frame = main.name() || main.url() || frame;
  } catch {
    /* page closed: keep the default label */
  }
  return { url, frame };
}

/**
 * Labels of controls that send a form (Next / Continue / Create / Sign up …).
 * Only these clicks go through the guard; toggles and links do not.
 */
const SUBMIT_LABEL =
  /\b(next|continue|submit|create|sign ?up|register|join|verify|confirm|done|finish|send|agree|accept|log ?in|sign ?in)\b/i;

export function isSubmitLabel(label: string): boolean {
  return SUBMIT_LABEL.test(label);
}
