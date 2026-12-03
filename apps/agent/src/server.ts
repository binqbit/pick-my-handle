import { WebSocketServer, WebSocket } from 'ws';
import type { AgentToUi, UiToAgent } from '@pmh/core';
import type { AgentConfig } from './config.js';
import type { AgentDriver } from './drivers/types.js';
import { MockAgentDriver } from './drivers/mock.js';
import { PlaywrightAgentDriver } from './drivers/playwright.js';
import { DebugAgentDriver } from './drivers/debug.js';
import { SERVICE_CATALOG, findService } from './catalog.js';
import { runAvailabilityCheck, DEFAULT_RUN_OPTIONS } from './checker/aggregator.js';
import { ReportStore } from './checker/reportStore.js';
import { Suggester } from './suggest/suggester.js';
import { ChatResponder } from './suggest/chat.js';
import { resolveTlds, EXTRA_TLD_POOL, MAX_TLDS, MANDATORY_TLDS } from './checker/domainChecker.js';
import { ScreencastManager } from './sandbox/screencast.js';

function makeDriver(config: AgentConfig): AgentDriver {
  if (config.mode === 'debug') {
    return new DebugAgentDriver({
      headed: config.headed,
      dataDir: config.dataDir,
      browserPath: config.browserPath,
      openAiApiKey: config.openAiApiKey,
      openAiModel: config.openAiModel,
      openAiReasoningEffort: config.openAiReasoningEffort,
      vision: config.vision,
    });
  }
  if (config.mode === 'playwright') {
    return new PlaywrightAgentDriver({
      headed: config.headed,
      dataDir: config.dataDir,
      browserPath: config.browserPath,
    });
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
  const reportStore = new ReportStore(config.dataDir);
  const suggester = new Suggester({
    openAiApiKey: config.openAiApiKey,
    openAiModel: config.openAiModel,
    reasoningEffort: config.openAiReasoningEffort,
  });
  const chat = new ChatResponder({
    openAiApiKey: config.openAiApiKey,
    openAiModel: config.openAiModel,
    reasoningEffort: config.openAiReasoningEffort,
  });
  const wss = new WebSocketServer({ host: config.host, port: config.port });

  wss.on('connection', (socket: WebSocket) => {
    const send = (event: AgentToUi) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
    };
    // Per-connection screencasts (live sandbox view + manual input).
    const screencasts = new ScreencastManager();

    send({ type: 'agentReady', version: `pmh-agent/${driver.kind}` });

    socket.on('close', () => void screencasts.dispose());

    socket.on('message', (raw) => {
      const msg = parseCommand(raw.toString());
      if (!msg) return;

      // Live sandbox view: stream the backend (headless) session to the UI and
      // proxy user input back — manual control INSIDE the app (no OS window).
      if (msg.type === 'openSandboxView') {
        const service = msg.service;
        const mgr = driver.getSandboxManager?.();
        if (!mgr) {
          send({ type: 'sandboxViewOpened', service, ok: false, reason: 'no sandbox manager' });
          return;
        }
        // The sandbox may still be opening (the node just started), so wait a
        // short while for it to appear instead of failing immediately.
        void (async () => {
          let sandbox = mgr.get(service);
          for (let i = 0; i < 20 && !sandbox; i++) {
            await new Promise((r) => setTimeout(r, 250));
            sandbox = mgr.get(service);
          }
          if (!sandbox) {
            send({ type: 'sandboxViewOpened', service, ok: false, reason: 'no active session' });
            return;
          }
          try {
            await screencasts.open(service, sandbox, (f) =>
              send({ type: 'screencastFrame', service, data: f.data, width: f.width, height: f.height }),
              (s) => send({ type: 'navigationState', state: s }),
            );
            send({ type: 'sandboxViewOpened', service, ok: true });
          } catch (err) {
            send({ type: 'sandboxViewOpened', service, ok: false, reason: err instanceof Error ? err.message : String(err) });
          }
        })();
        return;
      }
      if (msg.type === 'closeSandboxView') {
        void screencasts.close(msg.service);
        return;
      }
      if (msg.type === 'sandboxInput') {
        void screencasts.input(msg.service, msg.input);
        return;
      }

      // Navigation_Bar commands: drive the Sandbox's history/URL directly.
      if (msg.type === 'navigate') {
        const service = msg.service;
        const sandbox = driver.getSandboxManager?.()?.get(service);
        if (!sandbox) {
          send({ type: 'navigationError', service, reason: `No active sandbox for ${service}` });
          return;
        }
        void (async () => {
          try {
            const res = await sandbox.navigate(service, msg.command);
            send({ type: 'navigationState', state: res.state });
            if (!res.ok) send({ type: 'navigationError', service, reason: res.error ?? 'Navigation failed' });
          } catch (err) {
            send({ type: 'navigationError', service, reason: err instanceof Error ? err.message : String(err) });
          }
        })();
        return;
      }

      // Manual_Control takeover / hand-back, delegated to the Orchestrator.
      if (msg.type === 'takeoverNode' || msg.type === 'handBackNode') {
        const nodeId = msg.nodeId;
        const key = nodeId.startsWith('service:') ? nodeId.slice('service:'.length) : nodeId;
        const fail = (reason: string) => send({ type: 'navigationError', service: key as never, reason });
        void (async () => {
          try {
            const supported = msg.type === 'takeoverNode' ? driver.takeoverNode : driver.handBackNode;
            if (!supported) return fail('Sandbox unavailable');
            const res = await (msg.type === 'takeoverNode'
              ? driver.takeoverNode!(nodeId)
              : driver.handBackNode!(nodeId));
            if (!res.ok) fail(res.error);
          } catch (err) {
            fail(err instanceof Error ? err.message : String(err));
          }
        })();
        return;
      }

      // Availability checking is handled by the server (not a browser driver).
      if (msg.type === 'checkAvailability') {
        void handleCheck(msg, send, reportStore, suggester).catch((err: unknown) => {
          send({
            type: 'error',
            taskId: msg.requestId,
            reason: err instanceof Error ? err.message : String(err),
          });
        });
        return;
      }

      // Brand-aware service ranking — server-handled.
      if (msg.type === 'rankServices') {
        const allowed = SERVICE_CATALOG.map((s) => s.id);
        void suggester
          .rankServices(msg.description, allowed)
          .then((r) =>
            send({
              type: 'serviceRanking',
              requestId: msg.requestId,
              order: r.order,
              mandatoryCount: r.mandatoryCount,
              futureCount: r.futureCount,
              enriched: r.enriched,
            }),
          )
          .catch((err: unknown) =>
            send({
              type: 'error',
              taskId: msg.requestId,
              reason: err instanceof Error ? err.message : String(err),
            }),
          );
        return;
      }

      // Chat: first try to interpret it as a COMMAND to the running pipeline
      // (pause / resume / sign-in override / hint). If the driver handles it,
      // reply with its confirmation; otherwise fall back to a conversational
      // answer about what the agent is doing.
      if (msg.type === 'agentChat') {
        void (async () => {
          try {
            const cmd = driver.handleChatCommand ? await driver.handleChatCommand(msg.text) : null;
            if (cmd) {
              send({ type: 'agentMessage', requestId: msg.requestId, role: 'reply', text: cmd, at: Date.now() });
              return;
            }
            const activity = driver.getActivitySummary?.();
            const text = await chat.reply(msg.text, activity);
            send({ type: 'agentMessage', requestId: msg.requestId, role: 'reply', text, at: Date.now() });
          } catch (err) {
            send({
              type: 'agentMessage',
              requestId: msg.requestId,
              role: 'reply',
              text: `Sorry — I couldn't process that: ${err instanceof Error ? err.message : String(err)}`,
              at: Date.now(),
            });
          }
        })();
        return;
      }

      // A reconnected UI asks to resync the pipeline + credentials; run control;
      // queue reorder / start-next.
      if (
        msg.type === 'pipelineSync' ||
        msg.type === 'pipelineControl' ||
        msg.type === 'pipelineReorder' ||
        msg.type === 'pipelineStartNode'
      ) {
        void driver.handle(msg, send).catch(() => undefined);
        return;
      }

      // Handle suggestions (deterministic + optional LLM) — server-handled too.
      if (msg.type === 'suggestHandles') {
        void suggester
          .suggest(msg.input)
          .then((r) =>
            send({
              type: 'handleSuggestions',
              requestId: msg.requestId,
              kind: r.kind,
              candidates: r.candidates,
              enriched: r.enriched,
            }),
          )
          .catch((err: unknown) =>
            send({
              type: 'error',
              taskId: msg.requestId,
              reason: err instanceof Error ? err.message : String(err),
            }),
          );
        return;
      }

      void driver.handle(msg, send).catch((err: unknown) => {
        const taskId = 'taskId' in msg ? (msg as { taskId: string }).taskId : 'unknown';
        send({ type: 'error', taskId, reason: err instanceof Error ? err.message : String(err) });
      });
    });
  });

  wss.on('close', () => void driver.dispose());

  return wss;
}

async function handleCheck(
  msg: Extract<UiToAgent, { type: 'checkAvailability' }>,
  send: (event: AgentToUi) => void,
  reportStore: ReportStore,
  suggester: Suggester,
): Promise<void> {
  const services = msg.serviceIds?.length
    ? msg.serviceIds.map(findService).filter((s): s is NonNullable<typeof s> => !!s)
    : SERVICE_CATALOG;

  // Pick brand-fit domain TLDs (LLM when available), merge with mandatory + cap.
  const extras = await suggester.suggestTlds(msg.name, EXTRA_TLD_POOL, MAX_TLDS - MANDATORY_TLDS.length);
  const domains = resolveTlds(extras);

  const report = await runAvailabilityCheck(
    msg.name,
    services,
    { ...DEFAULT_RUN_OPTIONS, domains },
    (result) => send({ type: 'availabilityResult', requestId: msg.requestId, result }),
  );

  let reportPath: string | undefined;
  try {
    reportPath = await reportStore.save(report);
  } catch {
    // Persisting is best-effort; the UI already has the streamed results.
  }

  send({ type: 'availabilityDone', requestId: msg.requestId, name: msg.name, ...(reportPath ? { reportPath } : {}) });
}
