/**
 * Branches of the `server.ts` message handler: success and rejection paths
 * and the shape of the outgoing `error` events.
 *
 * **Validates: Requirements 5.1, 5.5, 12.2**
 */
import type { AddressInfo } from 'node:net';
import type { AgentToUi, UiToAgent } from '@pmh/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, type WebSocketServer } from 'ws';
import type { AgentConfig } from './config.js';
import type { AgentDriver } from './drivers/types.js';
import { startAgentServer } from './server.js';
import { Suggester } from './suggest/suggester.js';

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
  vi.restoreAllMocks();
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

function makeDriver(fail: boolean) {
  const handled: UiToAgent[] = [];
  const driver: AgentDriver = {
    kind: 'mock',
    async handle(msg) {
      handled.push(msg);
      if (fail) throw new Error('driver boom');
    },
    async dispose() {},
  };
  return { driver, handled };
}

const errors = (received: AgentToUi[]) => received.filter((e) => e.type === 'error');

describe('startBrandSetup', () => {
  it('success: no error event', async () => {
    const d = makeDriver(false);
    const c = await connect(d.driver);
    c.send({ type: 'startBrandSetup', handle: 'acme', brand: BRAND, viewKeys: ['github'] });
    await c.waitFor(() => d.handled.length > 0);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.handled).toHaveLength(1);
    expect(errors(c.received)).toEqual([]);
  });

  it('rejection: error event with the brand task id and the reason', async () => {
    const d = makeDriver(true);
    const c = await connect(d.driver);
    c.send({ type: 'startBrandSetup', handle: 'acme', brand: BRAND, viewKeys: ['github'] });
    await c.waitFor(() => errors(c.received).length > 0);
    expect(errors(c.received)).toEqual([{ type: 'error', taskId: 'brand', reason: 'driver boom' }]);
  });
});

describe('pipelineSync group', () => {
  it('success: delegated to the driver without an error', async () => {
    const d = makeDriver(false);
    const c = await connect(d.driver);
    c.send({ type: 'pipelineSync' });
    await c.waitFor(() => d.handled.length > 0);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.handled).toEqual([{ type: 'pipelineSync' }]);
    expect(errors(c.received)).toEqual([]);
  });

  it('rejection: error event with taskId "unknown" when the message has no taskId', async () => {
    const d = makeDriver(true);
    const c = await connect(d.driver);
    c.send({ type: 'pipelineSync' });
    await c.waitFor(() => errors(c.received).length > 0);
    expect(errors(c.received)).toEqual([
      { type: 'error', taskId: 'unknown', reason: 'driver boom' },
    ]);
  });
});

describe('suggestHandles', () => {
  it('success: handleSuggestions with the same requestId', async () => {
    const d = makeDriver(false);
    const c = await connect(d.driver);
    c.send({ type: 'suggestHandles', requestId: 'r1', input: 'acme' });
    await c.waitFor(() => c.received.some((e) => e.type === 'handleSuggestions'));
    const ev = c.received.find((e) => e.type === 'handleSuggestions');
    expect(ev).toMatchObject({ type: 'handleSuggestions', requestId: 'r1' });
    expect(Array.isArray((ev as { candidates: unknown }).candidates)).toBe(true);
    expect(d.handled).toEqual([]);
  });

  it('rejection: error event with requestId as taskId', async () => {
    vi.spyOn(Suggester.prototype, 'suggest').mockRejectedValue(new Error('suggest boom'));
    const c = await connect(makeDriver(false).driver);
    c.send({ type: 'suggestHandles', requestId: 'r2', input: 'acme' });
    await c.waitFor(() => errors(c.received).length > 0);
    expect(errors(c.received)).toEqual([{ type: 'error', taskId: 'r2', reason: 'suggest boom' }]);
  });
});

describe('general branch', () => {
  it('success: delegated to the driver', async () => {
    const d = makeDriver(false);
    const c = await connect(d.driver);
    c.send({ type: 'userCompleted', taskId: 'task_1' });
    await c.waitFor(() => d.handled.length > 0);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.handled).toEqual([{ type: 'userCompleted', taskId: 'task_1' }]);
    expect(errors(c.received)).toEqual([]);
  });

  it('rejection: error event with the message taskId', async () => {
    const d = makeDriver(true);
    const c = await connect(d.driver);
    c.send({ type: 'userCompleted', taskId: 'task_1' });
    await c.waitFor(() => errors(c.received).length > 0);
    expect(errors(c.received)).toEqual([
      { type: 'error', taskId: 'task_1', reason: 'driver boom' },
    ]);
  });
});

describe('invalid JSON', () => {
  it('is ignored and keeps the connection open and usable', async () => {
    const d = makeDriver(false);
    const c = await connect(d.driver);
    let closed = false;
    client!.on('close', () => (closed = true));
    client!.send('{not json');
    client!.send('"just a string"');
    c.send({ type: 'userCompleted', taskId: 'task_2' });
    await c.waitFor(() => d.handled.length > 0);
    expect(closed).toBe(false);
    expect(client!.readyState).toBe(WebSocket.OPEN);
    expect(d.handled).toEqual([{ type: 'userCompleted', taskId: 'task_2' }]);
    expect(errors(c.received)).toEqual([]);
  });
});
