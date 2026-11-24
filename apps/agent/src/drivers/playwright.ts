import type { AgentToUi, UiToAgent } from '@pmh/core';
import type { AgentDriver } from './types.js';

/**
 * PlaywrightAgentDriver — real, visible, isolated browser sessions.
 *
 * STUB (coming soon). The full implementation will:
 *   - launch one isolated BrowserContext per service (headed),
 *   - run platform-allowed, non-secret scenario steps,
 *   - raise NEEDS_HUMAN proactively (pre-declared) and reactively (detectors),
 *   - snapshot/restore storageState for pause-and-resume,
 *   - enforce the autonomy policy (never type a secret),
 *   - probe existence before a registration-creating step (idempotency).
 *
 * Until wired, it reports the stub state honestly rather than faking success.
 */
export class PlaywrightAgentDriver implements AgentDriver {
  readonly kind = 'playwright' as const;

  constructor(private readonly opts: { headed: boolean; dataDir: string }) {}

  async handle(msg: UiToAgent, send: (event: AgentToUi) => void): Promise<void> {
    if (msg.type === 'start' || msg.type === 'resume') {
      const taskId = 'taskId' in msg ? msg.taskId : 'unknown';
      send({
        type: 'error',
        taskId,
        reason:
          'Playwright driver not yet implemented (coming soon). Set AGENT_MODE=mock for the demo path.',
      });
    }
  }

  async dispose(): Promise<void> {
    // Nothing to tear down yet.
  }
}
