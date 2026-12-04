import { mkdir, appendFile, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { HumanReason, ServiceId, TaskId } from '@pmh/core';
import { redactImages } from '../pipeline/visionRequest.js';

/**
 * Structured, reproducible trace of a debug run. Every record captures a single
 * moment — what the agent THOUGHT, what it DID, what it OBSERVED, a handoff, a
 * user action, or a state change — so a test run can be replayed and debugged
 * step by step. Records are appended as JSONL under <dataDir>/debug/<runId>.jsonl.
 */

export type TraceKind =
  | 'run-start'
  | 'run-end'
  | 'task-start'
  | 'task-end'
  | 'think' // agent reasoning / intent
  | 'act' // an action the agent performed
  | 'observe' // what the agent saw as a result
  | 'handoff' // control handed to the user
  | 'user-action' // the user did something
  | 'state-change' // account/stage status changed
  | 'reconcile' // account-state reconciliation result
  | 'checkpoint' // progress persisted
  | 'plan-decision' // planner turn decision
  | 'blocker-claim' // planner claimed a blocker
  | 'verification' // verifier verdict
  | 'ladder-advance' // escalation ladder moved to a new step
  | 'consent-auto' // consent accepted on the user's behalf (autoConsent)
  | 'error';

export interface TraceRecord {
  seq: number;
  at: number; // epoch ms
  runId: string;
  kind: TraceKind;
  taskId?: TaskId;
  service?: ServiceId;
  /** Short human-readable message. */
  message: string;
  /** Arbitrary structured detail (selectors, URLs, reasons, durations…). */
  detail?: Record<string, unknown>;
  humanReason?: HumanReason;
}

export class TraceLogger {
  private seq = 0;
  private readonly dir: string;
  private readonly file: string;
  private readonly buffer: TraceRecord[] = [];

  constructor(
    dataDir: string,
    readonly runId: string,
    private readonly mirrorToConsole: boolean = true,
  ) {
    this.dir = resolve(dataDir, 'debug');
    this.file = join(this.dir, `${runId}.jsonl`);
  }

  private async write(raw: TraceRecord): Promise<void> {
    // Never persist screenshot bytes (data:image URLs) in the trace.
    const rec = redactImages(raw);
    this.buffer.push(rec);
    try {
      await mkdir(this.dir, { recursive: true });
      await appendFile(this.file, JSON.stringify(rec) + '\n', 'utf8');
    } catch {
      // Tracing must never break the run; a failed append is non-fatal.
    }
    if (this.mirrorToConsole) {
      const tag = rec.kind.toUpperCase().padEnd(13);
      const svc = rec.service ? `[${rec.service}] ` : '';
      // eslint-disable-next-line no-console
      console.log(`🐞 ${tag} ${svc}${rec.message}`, rec.detail ? rec.detail : '');
    }
  }

  async log(
    kind: TraceKind,
    message: string,
    extra: Partial<Omit<TraceRecord, 'seq' | 'at' | 'runId' | 'kind' | 'message'>> = {},
  ): Promise<void> {
    this.seq += 1;
    await this.write({
      seq: this.seq,
      at: Date.now(),
      runId: this.runId,
      kind,
      message,
      ...extra,
    });
  }

  // Convenience helpers for the common record kinds.
  think(message: string, detail?: Record<string, unknown>, service?: ServiceId, taskId?: TaskId) {
    return this.log('think', message, {
      ...(detail ? { detail } : {}),
      ...(service ? { service } : {}),
      ...(taskId ? { taskId } : {}),
    });
  }
  act(message: string, detail?: Record<string, unknown>, service?: ServiceId, taskId?: TaskId) {
    return this.log('act', message, {
      ...(detail ? { detail } : {}),
      ...(service ? { service } : {}),
      ...(taskId ? { taskId } : {}),
    });
  }
  observe(message: string, detail?: Record<string, unknown>, service?: ServiceId, taskId?: TaskId) {
    return this.log('observe', message, {
      ...(detail ? { detail } : {}),
      ...(service ? { service } : {}),
      ...(taskId ? { taskId } : {}),
    });
  }

  getRecords(): readonly TraceRecord[] {
    return this.buffer;
  }

  tracePath(): string {
    return this.file;
  }
}

/** Load a saved trace for replay/inspection. */
export async function loadTrace(dataDir: string, runId: string): Promise<TraceRecord[]> {
  const file = join(resolve(dataDir, 'debug'), `${runId}.jsonl`);
  try {
    const raw = await readFile(file, 'utf8');
    return raw
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as TraceRecord);
  } catch {
    return [];
  }
}

/** List available debug run ids (most recent first). */
export async function listRuns(dataDir: string): Promise<string[]> {
  try {
    const entries = await readdir(resolve(dataDir, 'debug'));
    return entries
      .filter((e) => e.endsWith('.jsonl'))
      .map((e) => e.replace(/\.jsonl$/, ''))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}
