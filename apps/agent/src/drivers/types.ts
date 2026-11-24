import type { AgentToUi, UiToAgent } from '@pmh/core';

/** A driver turns UI commands into a stream of agent events. */
export interface AgentDriver {
  readonly kind: 'mock' | 'playwright';
  /** Handle one UI command; emit events via `send`. */
  handle(msg: UiToAgent, send: (event: AgentToUi) => void): Promise<void>;
  dispose(): Promise<void>;
}
