/**
 * WebSocket flow of `startBrandSetup` with a recording driver: the message
 * reaches the driver, `brand:` task ids bypass the registration handler, and
 * oversized messages are rejected with an `error`.
 *
 * **Validates: Requirements 4.1, 4.7**
 */
import type { AddressInfo } from 'node:net';
import type { AgentToUi, UiToAgent } from '@pmh/core';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, type WebSocketServer } from 'ws';
import type { AgentConfig } from './config.js';
import type { AgentDriver } from './drivers/types.js';
import { BRAND_MESSAGE_MAX_BYTES, startAgentServer } from './server.js';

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

const BRAND = { description: 'We build friendly tools', links: ['https://acme.dev'] };

let wss: WebSocketServer | undefined;
let client: WebSocket | undefined;

afterEach(async () => {
  client?.close();
  await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()));
  wss = undefined;
  client = undefined;
});

async function connect(driver: AgentDriver) {
  wss = startAgentServer(CONFIG, driver);
  await new Promise<void>((r) => wss!.once('listening', () => r()));
  const port = (wss.address() as AddressInfo).port;
  client = new WebSocket(`ws://127.0.0.1:${port}`);
  const received: AgentToUi[] = [];
  client.on('message', (d) => received.push(JSON.parse(d.toString()) as AgentToUi));
  await new Promise<void>((r) => client!.once('open', () => r()));
  const send = (m: UiToAgent) => client!.send(JSON.stringify(m));
  const waitFor = async (pred: () => boolean) => {
    for (let i = 0; i < 100 && !pred(); i++) await new Promise((r) => setTimeout(r, 10));
  };
  return { send, received, waitFor };
}

function recordingDriver() {
  const handled: UiToAgent[] = [];
  const brandTasks: Array<{ type: string; taskId: string }> = [];
  const driver: AgentDriver = {
    kind: 'mock',
    async handle(msg) {
      handled.push(msg);
    },
    async handleBrandTask(msg) {
      brandTasks.push(msg);
    },
    async dispose() {},
  };
  return { driver, handled, brandTasks };
}

describe('startBrandSetup over WebSocket', () => {
  it('delivers startBrandSetup to the driver', async () => {
    const r = recordingDriver();
    const c = await connect(r.driver);
    c.send({ type: 'startBrandSetup', handle: 'acme', brand: BRAND, viewKeys: ['github'] });
    await c.waitFor(() => r.handled.length > 0);
    expect(r.handled).toEqual([
      { type: 'startBrandSetup', handle: 'acme', brand: BRAND, viewKeys: ['github'] },
    ]);
  });

  it('routes brand: userCompleted/abort to the brand handler, not the registration one', async () => {
    const r = recordingDriver();
    const c = await connect(r.driver);
    c.send({ type: 'userCompleted', taskId: 'brand:github' });
    c.send({ type: 'abort', taskId: 'brand:gitlab' });
    c.send({ type: 'userCompleted', taskId: 'task_1' });
    await c.waitFor(() => r.brandTasks.length >= 2 && r.handled.length >= 1);
    expect(r.brandTasks).toEqual([
      { type: 'userCompleted', taskId: 'brand:github' },
      { type: 'abort', taskId: 'brand:gitlab' },
    ]);
    expect(r.handled).toEqual([{ type: 'userCompleted', taskId: 'task_1' }]);
  });

  it('rejects an oversized startBrandSetup with an error and does not call the driver', async () => {
    const r = recordingDriver();
    const c = await connect(r.driver);
    const big = { ...BRAND, description: 'x'.repeat(BRAND_MESSAGE_MAX_BYTES + 1) };
    c.send({ type: 'startBrandSetup', handle: 'acme', brand: big, viewKeys: ['github'] });
    await c.waitFor(() => c.received.some((e) => e.type === 'error'));
    expect(c.received).toContainEqual(expect.objectContaining({ type: 'error', taskId: 'brand' }));
    expect(r.handled).toEqual([]);
  });
});
