import {
  deriveIdempotencyKey,
  getService,
  type AgentToUi,
  type AutomationCheckpoint,
  type HumanReason,
  type ServiceId,
  type TaskId,
  type UiToAgent,
} from '@pmh/core';
import type { AgentDriver } from './types.js';
import { SandboxManager } from '../sandbox/manager.js';
import { CheckpointStore } from '../sandbox/checkpointStore.js';
import { detectHandoff } from '../sandbox/detectors.js';

interface TaskContext {
  taskId: TaskId;
  service: ServiceId;
  idempotencyKey: string;
}

/**
 * Real, visible, isolated browser driver built on the sandbox mechanics.
 *
 * This release delivers the AGENT-MODE INFRASTRUCTURE, not per-service
 * registration scripts: it opens an isolated session, runs a minimal
 * platform-allowed prep (navigate to the profile/base URL), checkpoints the
 * session (storageState) to disk, detects whether a human is needed, hands the
 * visible browser to the user, and resumes on "I'm done" — restoring the saved
 * session so a reload never duplicates work.
 *
 * Secrets are never typed here (design Property 9); any login/otp/captcha is a
 * human handoff. Per-service registration flows build on top of this later.
 */
export class PlaywrightAgentDriver implements AgentDriver {
  readonly kind = 'playwright' as const;
  private readonly manager: SandboxManager;
  private readonly checkpoints: CheckpointStore;
  private readonly tasks = new Map<TaskId, TaskContext>();

  constructor(opts: { headed: boolean; dataDir: string; browserPath?: string | null }) {
    this.manager = new SandboxManager(opts);
    this.checkpoints = new CheckpointStore(opts.dataDir);
  }

  async handle(msg: UiToAgent, send: (event: AgentToUi) => void): Promise<void> {
    switch (msg.type) {
      case 'start':
        await this.start(msg.taskId, msg.service, send);
        break;
      case 'userCompleted':
        await this.resumeAfterHuman(msg.taskId, send);
        break;
      case 'userDecision':
        await this.resumeAfterHuman(msg.taskId, send);
        break;
      case 'resume':
        send({ type: 'agentReady', version: 'pmh-agent/playwright' });
        break;
      case 'abort':
        await this.abort(msg.taskId);
        break;
    }
  }

  private async start(taskId: TaskId, service: ServiceId, send: (e: AgentToUi) => void): Promise<void> {
    const descriptor = getService(service);
    if (!descriptor) {
      send({ type: 'error', taskId, reason: `unknown service: ${service}` });
      return;
    }

    const key = deriveIdempotencyKey(service, service);
    const ctx: TaskContext = { taskId, service, idempotencyKey: key };
    this.tasks.set(taskId, ctx);

    send({ type: 'status', service, kind: 'registration', value: 'inProgress', source: { kind: 'platform', via: 'browser' } });

    // Resume the SAME session if one was checkpointed (no duplicate work).
    const saved = await this.checkpoints.load(service, key);
    send({ type: 'currentAction', taskId, service, description: saved ? 'Resuming saved session…' : `Opening ${descriptor.displayName}…` });

    const sandbox = await this.manager.getOrCreate(service, saved?.sessionState as never);

    // Platform-allowed, non-secret prep: open the base/profile URL.
    const baseUrl = descriptor.checkProbe?.urlTemplate.replace(/\{handle\}.*$/, '') ?? 'about:blank';
    if (baseUrl.startsWith('http')) {
      send({ type: 'currentAction', taskId, service, description: `Navigating to ${baseUrl}` });
      await sandbox.run({ kind: 'navigate', url: baseUrl });
    }

    await this.checkpoint(ctx, sandbox);
    send({ type: 'checkpointed', taskId, cursor: 1 });

    // Reactive detection: does this page already need a human?
    const handoff = await detectHandoff(sandbox);
    if (handoff) {
      await sandbox.handToUser({
        reason: handoff.reason,
        instructions: humanInstructions(handoff.reason),
        ...(handoff.highlightSelector ? { highlightSelector: handoff.highlightSelector } : {}),
      });
      await this.checkpoint(ctx, sandbox, handoff.reason);
      send({ type: 'status', service, kind: 'registration', value: 'needsHuman', source: { kind: 'platform', via: 'browser' } });
      send({ type: 'needsHuman', taskId, reason: handoff.reason, instructions: humanInstructions(handoff.reason) });
      return;
    }

    // No handoff needed in this infra demo: the prep step is complete. A real
    // registration flow would continue with more scripted non-secret steps.
    send({ type: 'currentAction', taskId, service, description: 'Session ready. Registration steps will run here.' });
    send({ type: 'checkpointed', taskId, cursor: 2 });
  }

  private async resumeAfterHuman(taskId: TaskId, send: (e: AgentToUi) => void): Promise<void> {
    const ctx = this.tasks.get(taskId);
    if (!ctx) return;

    const sandbox = this.manager.has(ctx.service) ? await this.manager.getOrCreate(ctx.service) : null;
    if (!sandbox) {
      send({ type: 'error', taskId, reason: 'no active session to resume' });
      return;
    }

    send({ type: 'currentAction', taskId, service: ctx.service, description: 'Continuing after your action…' });
    // Re-checkpoint the (now human-advanced) session so progress is preserved.
    await this.checkpoint(ctx, sandbox);
    send({ type: 'checkpointed', taskId, cursor: 3 });
    send({ type: 'currentAction', taskId, service: ctx.service, description: 'Session ready. Registration steps will run here.' });
  }

  private async abort(taskId: TaskId): Promise<void> {
    const ctx = this.tasks.get(taskId);
    if (!ctx) return;
    await this.manager.closeSandbox(ctx.service);
    this.tasks.delete(taskId);
  }

  private async checkpoint(
    ctx: TaskContext,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
    pendingHumanReason?: HumanReason,
  ): Promise<void> {
    const snapshot = await sandbox.snapshot();
    const cp: AutomationCheckpoint = {
      taskId: ctx.taskId,
      service: ctx.service,
      idempotencyKey: ctx.idempotencyKey,
      cursor: 1,
      sessionState: {
        sessionId: snapshot.sessionId,
        service: ctx.service,
        storageState: snapshot.storageState,
        taskCursor: 1,
      },
    };
    if (pendingHumanReason) {
      cp.pendingHuman = { reason: pendingHumanReason, instructions: humanInstructions(pendingHumanReason) };
    }
    await this.checkpoints.save(cp);
  }

  getSandboxManager(): SandboxManager {
    return this.manager;
  }

  async dispose(): Promise<void> {
    await this.manager.dispose();
  }
}

function humanInstructions(reason: string): string {
  switch (reason) {
    case 'captcha':
      return 'Solve the CAPTCHA in the visible browser, then click "I\'m done".';
    case 'login':
      return 'Enter your password in the visible browser, then click "I\'m done".';
    case 'code':
      return 'Enter the verification code in the visible browser, then click "I\'m done".';
    case 'phone':
      return 'Enter your phone number in the visible browser, then click "I\'m done".';
    case 'payment':
      return 'Complete payment in the visible browser, then click "I\'m done".';
    default:
      return 'Complete the required step in the visible browser, then click "I\'m done".';
  }
}
