/**
 * `socket.on('close')` in server.ts: after several `openSandboxView` for
 * different services, closing the socket stops every watchdog, empties the
 * view map (no more `sandboxSessionRestored` targets) and disposes the
 * screencasts.
 *
 * **Validates: Requirements 6.5**
 */
import type { AddressInfo } from 'node:net';
import type { AgentToUi, ServiceId, UiToAgent } from '@pmh/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, type WebSocketServer } from 'ws';
import type { AgentConfig } from './config.js';
import type { AgentDriver } from './drivers/types.js';
import { StreamWatchdog } from './sandbox/streamWatchdog.js';

const screencastSpies = vi.hoisted(() => ({
  opened: [] as string[],
  dispose: vi.fn(async () => undefined),
}));

vi.mock('./sandbox/screencast.js', () => ({
  ScreencastManager: class {
    async open(service: string) {
      screencastSpies.opened.push(service);
    }
    async close() {}
    async input() {
      return { ok: true };
    }
    dispose() {
      return screencastSpies.dispose();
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
  screencastSpies.opened.length = 0;
  screencastSpies.dispose.mockClear();
  vi.restoreAllMocks();
});

const waitFor = async (pred: () => boolean) => {
  for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 10));
};

describe('socket close', () => {
  it('stops all watchdogs, clears views and disposes screencasts', async () => {
    const stopped: StreamWatchdog[] = [];
    const realStop = StreamWatchdog.prototype.stop;
    vi.spyOn(StreamWatchdog.prototype, 'stop').mockImplementation(function (this: StreamWatchdog) {
      stopped.push(this);
      realStop.call(this);
    });

    let onSessionEvent:
      ((e: { kind: string; workspaceId: string; message: string }) => void) | undefined;
    const sandbox = {};
    const manager = {
      get: () => sandbox,
      reconnectOrRestore: async () => ({ sandbox }),
      onSessionEvent: (cb: typeof onSessionEvent) => {
        onSessionEvent = cb;
        return () => {
          onSessionEvent = undefined;
        };
      },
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
    const received: AgentToUi[] = [];
    client.on('message', (d) => received.push(JSON.parse(d.toString()) as AgentToUi));
    await new Promise<void>((r) => client!.once('open', () => r()));

    const services = ['github', 'x', 'instagram'] as ServiceId[];
    for (const service of services) {
      client.send(JSON.stringify({ type: 'openSandboxView', service } as UiToAgent));
    }
    await waitFor(
      () => received.filter((e) => e.type === 'sandboxViewOpened').length === services.length,
    );
    expect(screencastSpies.opened.sort()).toEqual([...services].sort());
    expect(stopped).toHaveLength(0);
    expect(onSessionEvent).toBeDefined();

    // Views are populated (workspace id = view key): the restore event targets the view.
    onSessionEvent!({ kind: 'restored', workspaceId: 'github', message: 'm' });
    await waitFor(() => received.some((e) => e.type === 'sandboxSessionRestored'));
    expect(received.find((e) => e.type === 'sandboxSessionRestored')).toMatchObject({
      service: 'github',
    });
    client.close();
    await waitFor(() => screencastSpies.dispose.mock.calls.length > 0);

    expect(screencastSpies.dispose).toHaveBeenCalledTimes(1);
    expect(stopped).toHaveLength(services.length);
    expect(new Set(stopped).size).toBe(services.length);
    // Session-event subscription removed on close.
    expect(onSessionEvent).toBeUndefined();
  });
});
