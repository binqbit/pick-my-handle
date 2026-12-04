import type { AgentToUi, UiToAgent } from '@pmh/core';
import type { SandboxManager } from '../sandbox/manager.js';
import type { SubmitGuardState } from '../sandbox/submitGuard.js';

/** A driver turns UI commands into a stream of agent events. */
export interface AgentDriver {
  readonly kind: 'mock' | 'playwright';
  /** Handle one UI command; emit events via `send`. */
  handle(msg: UiToAgent, send: (event: AgentToUi) => void): Promise<void>;
  /**
   * The driver's live sandbox manager, when it drives real browser sessions.
   * The server uses this to attach a screencast for live view + manual control.
   * Mock/test drivers return undefined.
   */
  getSandboxManager?(): SandboxManager | undefined;
  /**
   * Map a UI view key (the `service` field of live-view / navigation messages)
   * to the SandboxManager Workspace id behind it. `opened` is true when that
   * session was started in this run, so a Reconnect may Restore it.
   * Null for an unknown key. Drivers without Workspaces omit this and the
   * server uses the view key itself as the Workspace id.
   */
  workspaceForView?(viewKey: string): { workspaceId: string; opened: boolean } | null;
  /**
   * A short, human-readable snapshot of what the agent is doing right now (the
   * pipeline nodes and their statuses). Used by the debug chat to answer
   * "what are you doing?" / "why did you stop?". Undefined when not applicable.
   */
  getActivitySummary?(): string | undefined;
  /**
   * Try to apply a chat message as a COMMAND to the running pipeline (pause,
   * resume, sign-in override, hint). Returns a reply when handled, or null to
   * fall back to a conversational answer.
   */
  handleChatCommand?(text: string): Promise<string | null>;
  /** Put a pipeline node under Manual_Control (delegates to the Orchestrator). */
  takeoverNode?(nodeId: string): { ok: true } | { ok: false; error: string };
  /** Hand a node back to the agent (delegates to the Orchestrator). */
  handBackNode?(nodeId: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /**
   * A live view of `viewKey` was (re)attached: notify the node's form-submit
   * guard and return the current page state (active tab URL, frame) and guard
   * state for the UI (Req 2.9). Null when unknown.
   */
  reconnectView?(
    viewKey: string,
  ): { url: string; frame: string; submitState: SubmitGuardState } | null;
  /** The user's answer about an undetermined form submission (Req 5.12). */
  confirmSubmitOutcome?(
    viewKey: string,
    outcome: 'accepted' | 'rejected',
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  /**
   * `userCompleted` / `abort` for a Brand run (`taskId` starts with `brand:`).
   * The server calls this instead of `handle`, so the registration handlers
   * never see Brand task ids.
   */
  handleBrandTask?(
    msg: { type: 'userCompleted' | 'abort'; taskId: string },
    send: (event: AgentToUi) => void,
  ): Promise<void>;
  dispose(): Promise<void>;
}
