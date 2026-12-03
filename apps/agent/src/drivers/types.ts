import type { AgentToUi, UiToAgent } from '@pmh/core';
import type { SandboxManager } from '../sandbox/manager.js';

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
  dispose(): Promise<void>;
}
