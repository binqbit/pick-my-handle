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
  dispose(): Promise<void>;
}
