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
  dispose(): Promise<void>;
}
