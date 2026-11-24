import { WebSocketServer, WebSocket } from 'ws';
import type { AgentToUi, UiToAgent } from '@pmh/core';
import type { AgentConfig } from './config.js';
import type { AgentDriver } from './drivers/types.js';
import { MockAgentDriver } from './drivers/mock.js';
import { PlaywrightAgentDriver } from './drivers/playwright.js';

function makeDriver(config: AgentConfig): AgentDriver {
  if (config.mode === 'playwright') {
    return new PlaywrightAgentDriver({ headed: config.headed, dataDir: config.dataDir });
  }
  return new MockAgentDriver();
}

function parseCommand(data: unknown): UiToAgent | null {
  if (typeof data !== 'string') return null;
  try {
    const msg = JSON.parse(data) as UiToAgent;
    if (typeof msg === 'object' && msg !== null && typeof (msg as { type?: unknown }).type === 'string') {
      return msg;
    }
  } catch {
    // fall through
  }
  return null;
}

export function startAgentServer(config: AgentConfig): WebSocketServer {
  const driver = makeDriver(config);
  const wss = new WebSocketServer({ host: config.host, port: config.port });

  wss.on('connection', (socket: WebSocket) => {
    const send = (event: AgentToUi) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
    };

    // Greet the UI so it knows the agent is up and which driver is active.
    send({ type: 'agentReady', version: `pmh-agent/${driver.kind}` });

    socket.on('message', (raw) => {
      const msg = parseCommand(raw.toString());
      if (!msg) return;
      void driver.handle(msg, send).catch((err: unknown) => {
        const taskId = 'taskId' in msg ? (msg as { taskId: string }).taskId : 'unknown';
        send({ type: 'error', taskId, reason: err instanceof Error ? err.message : String(err) });
      });
    });
  });

  wss.on('close', () => void driver.dispose());

  return wss;
}
