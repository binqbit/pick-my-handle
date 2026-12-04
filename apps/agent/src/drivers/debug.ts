import {
  deriveIdempotencyKey,
  getService,
  type AgentToUi,
  type AutomationCheckpoint,
  type ServiceId,
  type StatusKind,
  type TaskId,
  type UiToAgent,
} from '@pmh/core';
import type { AgentDriver } from './types.js';
import { errorMessage } from '../shared/errors.js';
import { SandboxManager } from '../sandbox/manager.js';
import { CheckpointStore } from '../sandbox/checkpointStore.js';
import { TraceLogger } from '../debug/trace.js';
import { reconcileAccount, STAGES, stageIndex } from '../debug/reconcile.js';
import { PipelineOrchestrator } from '../pipeline/orchestrator.js';
import { BRAND_RUN_TASK_ID, isBrandTaskId } from '../pipeline/brandSettings.js';
import type { Handle, PreparationConfig } from '@pmh/core';

interface DebugTask {
  taskId: TaskId;
  service: ServiceId;
  handle: string;
  idempotencyKey: string;
  /** Stage the task is currently working on. */
  stage: StatusKind;
  /** Set while the task is paused awaiting the user. */
}

/**
 * Development-only DEBUG driver (AGENT_MODE=debug).
 *
 * - Runs registration tasks STRICTLY SEQUENTIALLY (one at a time).
 * - Emits a rich, reproducible trace (think / act / observe / handoff /
 *   user-action / state-change / reconcile / checkpoint) to <dataDir>/debug.
 * - Reconciles the TRUE account state before acting, so a missed save is
 *   recovered: if the account already exists, it skips registration and
 *   continues with brand/security setup (no duplicate registration).
 * - Resumable per-site via the same CheckpointStore as the real driver.
 *
 * Built on the real sandbox mechanics, so it exercises the actual browser path
 * while producing debug evidence. Not for production use.
 */
export class DebugAgentDriver implements AgentDriver {
  // Reuse the 'playwright' kind so the UI treats it as a real browser driver.
  readonly kind = 'playwright' as const;

  private readonly manager: SandboxManager;
  private readonly checkpoints: CheckpointStore;
  private readonly trace: TraceLogger;
  private readonly tasks = new Map<TaskId, DebugTask>();

  // Strict sequential execution: a queue + a single in-flight task.
  private readonly queue: TaskId[] = [];
  private running: TaskId | null = null;

  // Foundation-first pipeline orchestration.
  private pipeline: PipelineOrchestrator | null = null;
  private pipelineCtx: { handle: Handle; prep: PreparationConfig } | null = null;

  private readonly llm: {
    openAiApiKey: string | null;
    openAiModel: string;
    reasoningEffort?: string;
    vision?: boolean;
  };
  private readonly dataDir: string;

  constructor(opts: {
    headed: boolean;
    dataDir: string;
    browserPath?: string | null;
    openAiApiKey?: string | null;
    openAiModel?: string;
    openAiReasoningEffort?: string;
    vision?: boolean;
  }) {
    this.manager = new SandboxManager(opts);
    this.dataDir = opts.dataDir;
    this.llm = {
      openAiApiKey: opts.openAiApiKey ?? null,
      openAiModel: opts.openAiModel ?? 'gpt-4o-mini',
      ...(opts.openAiReasoningEffort ? { reasoningEffort: opts.openAiReasoningEffort } : {}),
      ...(opts.vision !== undefined ? { vision: opts.vision } : {}),
    };
    this.checkpoints = new CheckpointStore(opts.dataDir);
    const runId = `run_${new Date().toISOString().replace(/[:.]/g, '-')}`;
    this.trace = new TraceLogger(opts.dataDir, runId);
    void this.trace.log('run-start', `debug run started (trace: ${this.trace.tracePath()})`);
  }

  async handle(msg: UiToAgent, send: (event: AgentToUi) => void): Promise<void> {
    // Always route the (possibly rebuilt) pipeline's events to the CURRENT
    // connection, so a reloaded/reconnected UI actually receives them.
    this.pipeline?.setSend(send);
    switch (msg.type) {
      case 'start':
        await this.enqueue(msg.taskId, msg.service, msg.plan.name, send);
        break;
      case 'userCompleted':
        if (isBrandTaskId(msg.taskId)) {
          await this.handleBrandTask(msg, send);
          break;
        }
        await this.onUserCompleted(msg.taskId, send);
        break;
      case 'startBrandSetup':
        await this.startBrandSetup(msg, send);
        break;
      case 'userDecision':
        await this.trace.log('user-action', `user decision: ${msg.decision.kind}`, {
          taskId: msg.taskId,
          detail: { decision: msg.decision },
        });
        await this.onUserCompleted(msg.taskId, send);
        break;
      case 'launchPipeline':
        await this.launchPipeline(
          msg.handle,
          msg.preparation,
          msg.services,
          msg.domains ?? [],
          send,
        );
        break;
      case 'pipelineUserCompleted':
        if (this.pipeline && this.pipelineCtx) {
          const mode = msg.mode ?? 'didItMyself';
          await this.trace.log('user-action', `pipeline node resumed (${mode}): ${msg.nodeId}`, {
            detail: { nodeId: msg.nodeId, mode },
          });
          await this.pipeline.userCompleted(
            msg.nodeId,
            this.pipelineCtx.handle,
            this.pipelineCtx.prep,
            mode,
          );
        }
        break;
      case 'pipelineSync':
        // A reconnected UI asks for the current pipeline + credentials so it can
        // rebuild its view and keep watching the SAME backend sessions.
        // Rebuild from disk when there's no live pipeline (agent restarted) OR
        // the live one has no nodes (a launch that errored early).
        if (!this.pipeline || this.pipeline.current().length === 0) {
          try {
            const p = new PipelineOrchestrator(
              this.manager,
              send,
              this.llm,
              this.dataDir,
              this.trace,
            );
            const ctx = await p.rebuildFromDisk();
            if (ctx) {
              this.pipeline = p;
              this.pipelineCtx = ctx;
              await this.trace.log('reconcile', `rebuilt pipeline from disk for "${ctx.handle}"`);
            }
          } catch (err) {
            await this.trace.log('error', `pipeline rebuild failed: ${errorMessage(err)}`);
          }
        }
        if (this.pipeline && this.pipelineCtx) {
          await this.pipeline.syncSnapshot(this.pipelineCtx.handle);
        }
        break;
      case 'pipelineControl':
        if (this.pipeline && this.pipelineCtx) {
          if (msg.action === 'stop') this.pipeline.stop();
          else await this.pipeline.resumeRun(this.pipelineCtx.handle, this.pipelineCtx.prep);
        }
        break;
      case 'pipelineReorder':
        if (this.pipeline && this.pipelineCtx) {
          await this.pipeline.reorderPending(
            msg.order,
            this.pipelineCtx.handle,
            this.pipelineCtx.prep,
          );
        }
        break;
      case 'pipelineStartNode':
        if (this.pipeline && this.pipelineCtx) {
          await this.pipeline.startNodeNext(
            msg.nodeId,
            this.pipelineCtx.handle,
            this.pipelineCtx.prep,
          );
        }
        break;
      case 'resume':
        send({ type: 'agentReady', version: 'pmh-agent/debug' });
        if (this.pipeline && this.pipelineCtx)
          await this.pipeline.syncSnapshot(this.pipelineCtx.handle);
        break;
      case 'abort':
        if (isBrandTaskId(msg.taskId)) {
          await this.handleBrandTask(msg, send);
          break;
        }
        await this.abort(msg.taskId);
        break;
    }
  }

  /** `userCompleted` / `abort` of a Brand run go to the Orchestrator. */
  async handleBrandTask(
    msg: { type: 'userCompleted' | 'abort'; taskId: string },
    send: (event: AgentToUi) => void,
  ): Promise<void> {
    this.pipeline?.setSend(send);
    if (!this.pipeline) return;
    if (msg.type === 'userCompleted') this.pipeline.brandUserCompleted(msg.taskId);
    else this.pipeline.brandAbort(msg.taskId);
  }

  private async startBrandSetup(
    msg: Extract<UiToAgent, { type: 'startBrandSetup' }>,
    send: (e: AgentToUi) => void,
  ): Promise<void> {
    // Rebuild from disk when the agent restarted and has no live pipeline.
    if (!this.pipeline || this.pipeline.current().length === 0) {
      try {
        const p = new PipelineOrchestrator(this.manager, send, this.llm, this.dataDir, this.trace);
        const ctx = await p.rebuildFromDisk();
        if (ctx) {
          this.pipeline = p;
          this.pipelineCtx = ctx;
        }
      } catch {
        /* reported below */
      }
    }
    if (!this.pipeline || !this.pipelineCtx) {
      send({
        type: 'error',
        taskId: BRAND_RUN_TASK_ID,
        reason: 'No registered accounts to set up a brand on',
      });
      return;
    }
    await this.trace.log('user-action', 'brand setup started', {
      detail: { accounts: msg.viewKeys.length, avatar: !!msg.brand?.avatar },
    });
    await this.pipeline.runBrandSetup(msg.handle, this.pipelineCtx.prep, msg.brand, msg.viewKeys);
  }

  private async launchPipeline(
    handle: Handle,
    prep: PreparationConfig,
    services: ServiceId[],
    domains: string[],
    send: (e: AgentToUi) => void,
  ): Promise<void> {
    await this.trace.log('run-start', `pipeline launch for "${handle}"`, {
      detail: {
        email: prep.email,
        registrar: prep.registrar,
        services: services.length,
        domains: domains.length,
      },
    });
    this.pipeline = new PipelineOrchestrator(
      this.manager,
      send,
      this.llm,
      this.dataDir,
      this.trace,
    );
    this.pipelineCtx = { handle, prep };
    await this.pipeline.launch(handle, prep, services, domains);
  }

  /** Enqueue a task and kick the sequential pump. */
  private async enqueue(
    taskId: TaskId,
    service: ServiceId,
    handle: string,
    send: (e: AgentToUi) => void,
  ): Promise<void> {
    const key = deriveIdempotencyKey(handle, service);
    this.tasks.set(taskId, {
      taskId,
      service,
      handle,
      idempotencyKey: key,
      stage: 'registration',
    });
    this.queue.push(taskId);
    await this.trace.log('task-start', `queued ${service} for "${handle}"`, { taskId, service });
    await this.pump(send);
  }

  /** Run queued tasks one at a time; never start a second while one is in-flight. */
  private async pump(send: (e: AgentToUi) => void): Promise<void> {
    if (this.running) return; // strict sequential
    const next = this.queue.shift();
    if (!next) return;
    this.running = next;
    try {
      await this.runTask(next, send);
    } finally {
      this.running = null;
      await this.pump(send);
    }
  }

  private async runTask(taskId: TaskId, send: (e: AgentToUi) => void): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;
    const { service, handle } = task;

    const descriptor = getService(service);
    if (!descriptor) {
      await this.trace.log('error', `unknown service ${service}`, { taskId, service });
      send({ type: 'error', taskId, reason: `unknown service: ${service}` });
      return;
    }

    await this.trace.think(
      `Start task for ${descriptor.displayName}. Plan: reconcile -> resume at correct stage -> run non-secret prep -> handoff if needed.`,
      { handle },
      service,
      taskId,
    );
    send({
      type: 'status',
      service,
      kind: 'registration',
      value: 'inProgress',
      source: { kind: 'platform', via: 'browser' },
    });

    // 1) Restore any prior checkpoint (resume the SAME session).
    const saved = await this.checkpoints.load(service, task.idempotencyKey);
    if (saved) {
      await this.trace.observe(
        'found a saved checkpoint; will resume the session',
        { cursor: saved.cursor },
        service,
        taskId,
      );
    }
    send({
      type: 'currentAction',
      taskId,
      service,
      description: saved ? 'Resuming saved session…' : `Opening ${descriptor.displayName}…`,
    });
    const sandbox = await this.manager.getOrCreate(service, saved?.sessionState as never);

    // 2) Open the base/profile URL (non-secret, platform-allowed).
    const baseUrl = descriptor.checkProbe?.urlTemplate.replace(/\{handle\}.*$/, '') ?? '';
    if (baseUrl.startsWith('http')) {
      await this.trace.act(`navigate to ${baseUrl}`, { url: baseUrl }, service, taskId);
      const res = await sandbox.run({ kind: 'navigate', url: baseUrl });
      await this.trace.observe(
        `navigation ${res.ok ? 'ok' : 'failed'}`,
        { url: res.url, error: res.error },
        service,
        taskId,
      );
    }

    // 3) Reconcile the TRUE account state (recovers missed saves; no duplicates).
    await this.trace.think('reconcile account state before acting', undefined, service, taskId);
    const rec = await reconcileAccount(handle, service, { sandbox });
    await this.trace.log('reconcile', rec.reason, {
      taskId,
      service,
      detail: {
        accountExists: rec.accountExists,
        probeState: rec.probe?.state,
        loggedInSignal: rec.loggedInSignal,
        resumeStage: rec.resumeStage,
      },
    });

    if (rec.accountExists) {
      // Registration already done elsewhere/earlier -> mark done, advance stage.
      send({
        type: 'status',
        service,
        kind: 'registration',
        value: 'done',
        source: { kind: 'platform', via: 'browser' },
      });
      await this.trace.log('state-change', 'registration => done (account already exists)', {
        taskId,
        service,
      });
    }
    task.stage = rec.resumeStage;
    await this.trace.think(
      `resume at stage "${task.stage}" (index ${stageIndex(task.stage)} of ${STAGES.length})`,
      undefined,
      service,
      taskId,
    );

    // 4) Checkpoint current progress (storageState persisted for resume).
    await this.checkpoint(task, sandbox);
    await this.trace.log('checkpoint', 'progress persisted', { taskId, service });
    send({ type: 'checkpointed', taskId, cursor: stageIndex(task.stage) });

    await this.finishTask(task, send);
  }

  private async finishTask(task: DebugTask, send: (e: AgentToUi) => void): Promise<void> {
    await this.trace.observe(
      `task reached end of implemented steps at stage "${task.stage}" (per-service scripts come next)`,
      undefined,
      task.service,
      task.taskId,
    );
    await this.trace.log('task-end', `task complete for ${task.service}`, {
      taskId: task.taskId,
      service: task.service,
    });
    send({
      type: 'currentAction',
      taskId: task.taskId,
      service: task.service,
      description: `Debug: reached stage "${task.stage}". Ready for per-service steps.`,
    });
  }

  private async onUserCompleted(taskId: TaskId, send: (e: AgentToUi) => void): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;
    await this.trace.log('user-action', 'user clicked "I\'m done"', {
      taskId,
      service: task.service,
    });

    const sandbox = this.manager.has(task.service)
      ? await this.manager.getOrCreate(task.service)
      : null;
    if (sandbox) {
      // Re-reconcile: the user may have just created the account.
      const rec = await reconcileAccount(task.handle, task.service, { sandbox });
      await this.trace.log('reconcile', `post-handoff: ${rec.reason}`, {
        taskId,
        service: task.service,
        detail: { accountExists: rec.accountExists, resumeStage: rec.resumeStage },
      });
      if (rec.accountExists) {
        send({
          type: 'status',
          service: task.service,
          kind: 'registration',
          value: 'done',
          source: { kind: 'platform', via: 'browser' },
        });
        await this.trace.log('state-change', 'registration => done (confirmed after user action)', {
          taskId,
          service: task.service,
        });
      }
      task.stage = rec.resumeStage;
      await this.checkpoint(task, sandbox);
      await this.trace.log('checkpoint', 'progress persisted after handoff', {
        taskId,
        service: task.service,
      });
    }

    await this.finishTask(task, send);

    // Free the sequential slot and continue with the next queued task.
    if (this.running === taskId) this.running = null;
    await this.pump(send);
  }

  private async abort(taskId: TaskId): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;
    await this.trace.log('task-end', 'aborted by user', { taskId, service: task.service });
    await this.manager.closeSandbox(task.service);
    this.tasks.delete(taskId);
    if (this.running === taskId) this.running = null;
  }

  private async checkpoint(
    task: DebugTask,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<void> {
    const snapshot = await sandbox.snapshot();
    const cp: AutomationCheckpoint = {
      taskId: task.taskId,
      service: task.service,
      idempotencyKey: task.idempotencyKey,
      cursor: stageIndex(task.stage),
      sessionState: {
        sessionId: snapshot.sessionId,
        service: task.service,
        storageState: snapshot.storageState,
        taskCursor: stageIndex(task.stage),
      },
    };
    await this.checkpoints.save(cp);
  }

  getSandboxManager(): SandboxManager {
    return this.manager;
  }

  workspaceForView(viewKey: string): { workspaceId: string; opened: boolean } | null {
    // Outside a pipeline (single-service tasks) sessions are keyed by service.
    return this.pipeline?.workspaceForView(viewKey) ?? { workspaceId: viewKey, opened: false };
  }

  /**
   * Try to apply a chat message as a COMMAND to the running pipeline (pause /
   * resume / sign-in override / hint). Returns a reply when handled, or null so
   * the caller falls back to a plain conversational answer.
   */
  takeoverNode(nodeId: string): { ok: true } | { ok: false; error: string } {
    if (!this.pipeline) return { ok: false, error: 'No active pipeline' };
    return this.pipeline.takeoverNode(nodeId);
  }

  async handBackNode(nodeId: string): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!this.pipeline || !this.pipelineCtx) return { ok: false, error: 'No active pipeline' };
    return this.pipeline.handBackNode(nodeId, this.pipelineCtx.handle, this.pipelineCtx.prep);
  }

  reconnectView(viewKey: string) {
    return this.pipeline?.reconnectView(viewKey) ?? null;
  }

  async confirmSubmitOutcome(
    viewKey: string,
    outcome: 'accepted' | 'rejected',
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!this.pipeline || !this.pipelineCtx) return { ok: false, error: 'No active pipeline' };
    return this.pipeline.confirmSubmitOutcome(
      viewKey,
      outcome,
      this.pipelineCtx.handle,
      this.pipelineCtx.prep,
    );
  }

  async handleChatCommand(text: string): Promise<string | null> {
    if (!this.pipeline || !this.pipelineCtx) return null;
    const res = await this.pipeline.applyChatCommand(
      text,
      this.pipelineCtx.handle,
      this.pipelineCtx.prep,
    );
    return res.handled ? res.reply : null;
  }

  /** Human-readable snapshot of the current pipeline for the debug chat. */
  getActivitySummary(): string | undefined {
    if (!this.pipeline) return undefined;
    const nodes = this.pipeline.current();
    if (nodes.length === 0) return undefined;
    const lines = nodes.map((n) => {
      const flag = n.status === 'needsHuman' && n.humanReason ? ` (needs: ${n.humanReason})` : '';
      return `- ${n.displayName} [${n.kind}]: ${n.status}${flag} — ${n.detail}`;
    });
    const handle = this.pipelineCtx?.handle ? ` for "${this.pipelineCtx.handle}"` : '';
    return `Registration pipeline${handle}:\n${lines.join('\n')}`;
  }

  async dispose(): Promise<void> {
    await this.trace.log('run-end', 'debug run disposed');
    await this.manager.dispose();
  }
}
