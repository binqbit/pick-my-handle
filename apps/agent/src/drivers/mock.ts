import type { AgentToUi, UiToAgent, TaskId } from '@pmh/core';
import type { AgentDriver } from './types.js';
import { delay } from '../shared/timing.js';

/**
 * MockAgent — the default demo driver. No real browser. It emits scripted
 * `currentAction` / `needsHuman` / `status` events so the UI and action queue
 * are fully exercisable, following the exact handoff + resume contract.
 *
 * Flow per task:
 *   navigate -> fill non-secret -> NEEDS_HUMAN(captcha) -> (await userCompleted)
 *   -> submit -> status(registration=done, platform)
 */
export class MockAgentDriver implements AgentDriver {
  readonly kind = 'mock' as const;

  // Where each task is paused waiting for the human.
  private pending = new Map<TaskId, { service: string }>();

  async handle(msg: UiToAgent, send: (event: AgentToUi) => void): Promise<void> {
    switch (msg.type) {
      case 'start':
        await this.runUntilHandoff(msg.taskId, msg.service, send);
        break;
      case 'resume':
        // In the mock, resume simply re-announces readiness; real driver reloads storageState.
        send({ type: 'agentReady', version: 'mock-1.0.0' });
        break;
      case 'userCompleted':
        await this.finishAfterHuman(msg.taskId, send);
        break;
      case 'userDecision':
        // Record decision then continue as if the human finished.
        await this.finishAfterHuman(msg.taskId, send);
        break;
      case 'abort':
        this.pending.delete(msg.taskId);
        break;
    }
  }

  private async runUntilHandoff(
    taskId: TaskId,
    service: string,
    send: (e: AgentToUi) => void,
  ): Promise<void> {
    send({
      type: 'status',
      service,
      kind: 'registration',
      value: 'inProgress',
      source: { kind: 'test' },
    });
    send({ type: 'currentAction', taskId, service, description: `Opening ${service} signup…` });
    await delay(400);
    send({
      type: 'currentAction',
      taskId,
      service,
      description: 'Filling non-secret fields (handle, display name)…',
    });
    await delay(500);
    send({ type: 'checkpointed', taskId, cursor: 1 });

    // Reactive handoff: a CAPTCHA appears. Stop and wait for the human.
    this.pending.set(taskId, { service });
    send({
      type: 'status',
      service,
      kind: 'registration',
      value: 'needsHuman',
      source: { kind: 'test' },
    });
    send({
      type: 'needsHuman',
      taskId,
      reason: 'captcha',
      instructions: 'Solve the CAPTCHA in the visible browser, then click "I\'m done".',
    });
    send({ type: 'checkpointed', taskId, cursor: 1 });
  }

  private async finishAfterHuman(taskId: TaskId, send: (e: AgentToUi) => void): Promise<void> {
    const ctx = this.pending.get(taskId);
    if (!ctx) return; // nothing was pending (idempotent — no double submit)
    this.pending.delete(taskId);

    const { service } = ctx;
    send({ type: 'currentAction', taskId, service, description: 'Submitting registration…' });
    await delay(500);
    // Positively confirmed -> may be marked done (no fabricated success).
    send({
      type: 'status',
      service,
      kind: 'registration',
      value: 'done',
      source: { kind: 'platform', via: 'browser' },
    });
    send({ type: 'checkpointed', taskId, cursor: 3 });
  }

  async dispose(): Promise<void> {
    this.pending.clear();
  }
}
