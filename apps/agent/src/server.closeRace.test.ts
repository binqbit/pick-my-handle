/**
 * Regression: a socket that closes while `openSandboxView` is still
 * reconnecting must not start a screencast or watchdog afterwards (they would
 * never be disposed, because the close handler already ran).
 *
 * **Validates: Requirements 6.5, 7.2**
 */
import type { AddressInfo } from 'node:net';
import type { UiToAgent } from '@pmh/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, type WebSocketServer } from 'ws';
import type { AgentConfig } from './config.js';
import type { AgentDriver } from './drivers/types.js';

const spies = vi.hoisted(() => ({
  opened: [] as string[],
  dispose: vi.fn(async () => undefined),
}));

vi.mock('./sandbox/screencast.js', () => ({
  ScreencastManager: class {
    async open(service: string) {
      spies.opened.push(service);
    }
    async close() {}
    async input() {
      return { ok: true };
    }
    dispose() {
      return spies.dispose();
    }
  },
}));

const { startAgentServer } = await import('./server.js');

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

let wss: WebSocketServer | undefined;
let client: WebSocket | undefined;

afterEach(async () => {
  client?.close();
  await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()));
  wss = undefined;
  client = undefined;
  spies.opened.length = 0;
  spies.dispose.mockClear();
});

const waitFor = async (pred: () => boolean) => {
  for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 10));
};

describe('socket closes during openSandboxView', () => {
  it('does not open a screencast after the connection is gone', async () => {
    const sandbox = {};
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reconnecting = false;
    const manager = {
      get: () => sandbox,
      reconnectOrRestore: async () => {
        reconnecting = true;
        await gate;
        return { sandbox };
      },
      onSessionEvent: () => () => undefined,
    };
    const driver = {
      kind: 'mock',
      async handle() {},
      async dispose() {},
      getSandboxManager: () => manager,
    } as unknown as AgentDriver;

    wss = startAgentServer(CONFIG, driver);
    await new Promise<void>((r) => wss!.once('listening', () => r()));
    const port = (wss.address() as AddressInfo).port;
    client = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((r) => client!.once('open', () => r()));

    client.send(JSON.stringify({ type: 'openSandboxView', service: 'github' } as UiToAgent));
    await waitFor(() => reconnecting);
    client.close();
    await waitFor(() => spies.dispose.mock.calls.length > 0);

    release();
    await new Promise((r) => setTimeout(r, 100));
    expect(spies.opened).toEqual([]);
  });
});
