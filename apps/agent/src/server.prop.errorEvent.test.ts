/**
 * When `driver.handle` rejects, every server.ts branch that delegates to it
 * (pipelineSync, pipelineControl, general) emits exactly one `error` event
 * with the message's `taskId` (or 'unknown') and `reason === errorMessage(err)`.
 *
 * **Validates: Requirements 5.1, 12.2**
 */
import type { AddressInfo } from 'node:net';
import type { AgentToUi } from '@pmh/core';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, type WebSocketServer } from 'ws';
import type { AgentConfig } from './config.js';
import type { AgentDriver } from './drivers/types.js';
import { startAgentServer } from './server.js';
import { errorMessage } from './shared/errors.js';

const CONFIG: AgentConfig = {
  host: '127.0.0.1',
  port: 0,
  mode: 'mock',
  headed: false,
  dataDir: '.pmh-test',
  browserPath: null,
  browserDriver: 'playwright',
  openAiApiKey: null,
  openAiModel: 't',
  openAiReasoningEffort: 'low',
  vision: false,
};

let current: unknown;
let wss: WebSocketServer;
let port: number;

beforeAll(async () => {
  const driver: AgentDriver = {
    kind: 'mock',
    handle: () => Promise.reject(current),
    async dispose() {},
  };
  wss = startAgentServer(CONFIG, driver);
  await new Promise<void>((r) => wss.once('listening', () => r()));
  port = (wss.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => wss.close(() => r()));
});

const arbError: fc.Arbitrary<unknown> = fc.oneof(
  fc.string().map((m) => new Error(m)),
  fc.string(),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.constant(undefined),
  fc.record({ a: fc.string() }),
);

// Message kinds: [branch, base message, whether it carries taskId by itself]
type Kind = 'pipelineSync' | 'pipelineControl' | 'general';
const arbKind = fc.constantFrom<Kind>('pipelineSync', 'pipelineControl', 'general');

function buildMessage(kind: Kind, taskId: string | null): Record<string, unknown> {
  const base: Record<string, unknown> =
    kind === 'pipelineSync'
      ? { type: 'pipelineSync' }
      : kind === 'pipelineControl'
        ? { type: 'pipelineControl', action: 'stop' }
        : { type: 'userCompleted' };
  // The general branch with a non-brand taskId; others get one only when generated.
  return taskId === null ? base : { ...base, taskId };
}

async function roundTrip(msg: Record<string, unknown>): Promise<AgentToUi[]> {
  const client = new WebSocket(`ws://127.0.0.1:${port}`);
  const received: AgentToUi[] = [];
  client.on('message', (d) => received.push(JSON.parse(d.toString()) as AgentToUi));
  await new Promise<void>((r) => client.once('open', () => r()));
  client.send(JSON.stringify(msg));
  for (let i = 0; i < 100 && !received.some((e) => e.type === 'error'); i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  // Give a duplicate error a chance to show up.
  await new Promise((r) => setTimeout(r, 20));
  client.close();
  return received;
}

describe('driver.handle rejection', () => {
  // Feature: code-cleanup-and-bugfix, Property 2: Відмова driver.handle у будь-якій гілці server.ts завжди породжує подію error з коректним taskId
  it('always yields exactly one error event with the right taskId and reason', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbError,
        arbKind,
        fc.option(fc.stringMatching(/^task_[a-z0-9]{1,8}$/), { nil: null }),
        async (err, kind, taskIdOpt) => {
          // The general branch needs a taskId to be a valid userCompleted; others may omit it.
          const taskId = kind === 'general' && taskIdOpt === null ? null : taskIdOpt;
          current = err;
          const events = await roundTrip(buildMessage(kind, taskId));
          const errors = events.filter((e) => e.type === 'error');
          expect(errors).toHaveLength(1);
          expect(errors[0]).toMatchObject({
            type: 'error',
            taskId: taskId ?? 'unknown',
            reason: errorMessage(err),
          });
        },
      ),
      { numRuns: 40 },
    );
  }, 60_000);
});
