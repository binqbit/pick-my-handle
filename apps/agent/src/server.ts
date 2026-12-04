import { WebSocketServer, WebSocket } from 'ws';
import type { AgentToUi, ServiceId, UiToAgent } from '@pmh/core';
import type { AgentConfig } from './config.js';
import { errorMessage } from './shared/errors.js';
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
import {
  StreamWatchdog,
  STREAM_INTERRUPTED_REASON,
  textTooLongMessage,
} from './sandbox/streamWatchdog.js';
import { submitUnknownEvent } from './pipeline/orchestrator.js';
import { BRAND_RUN_TASK_ID, routeForTaskId } from './pipeline/brandSettings.js';

/**
 * Largest accepted `startBrandSetup` message: a 512 KiB avatar as base64
 * (about 700 KB) plus the description, links and JSON overhead.
 */
export const BRAND_MESSAGE_MAX_BYTES = 1024 * 1024;

/** Error text when a `startBrandSetup` message is too large, otherwise null. */
export function brandMessageTooLarge(rawText: string): string | null {
  const size = Buffer.byteLength(rawText, 'utf8');
  return size > BRAND_MESSAGE_MAX_BYTES
    ? `Brand setup message is too large (${size} bytes, max ${BRAND_MESSAGE_MAX_BYTES})`
    : null;
}

/** Catalog ids offered to the ranker; the catalog is static, so build once. */
const ALLOWED_SERVICE_IDS = SERVICE_CATALOG.map((s) => s.id);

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

export function parseCommand(data: unknown): UiToAgent | null {
  if (typeof data !== 'string') return null;
  try {
    const msg = JSON.parse(data) as UiToAgent;
    if (
      typeof msg === 'object' &&
      msg !== null &&
      typeof (msg as { type?: unknown }).type === 'string'
    ) {
      return msg;
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * Events for a live view that was just (re)attached: the current page state
 * (active tab URL and frame) from the node's form-submit guard, and a
 * confirmation request when the last submission's result is undetermined
 * (Req 2.9, 5.12).
 */
export function reconnectReport(
  driver: Pick<AgentDriver, 'reconnectView'>,
  service: ServiceId,
): AgentToUi[] {
  const s = driver.reconnectView?.(service);
  if (!s) return [];
  const out: AgentToUi[] = [
    { type: 'sandboxPageState', service, url: s.url, frame: s.frame, submitState: s.submitState },
  ];
  if (s.submitState === 'undetermined') out.push(submitUnknownEvent(service, s));
  return out;
}

/** Apply the user's answer about an undetermined submission; errors go to the view. */
export async function handleConfirmSubmit(
  driver: Pick<AgentDriver, 'confirmSubmitOutcome'>,
  msg: Extract<UiToAgent, { type: 'confirmSubmitOutcome' }>,
  send: (event: AgentToUi) => void,
): Promise<void> {
  const fail = (reason: string) => send({ type: 'navigationError', service: msg.service, reason });
  if (msg.outcome !== 'accepted' && msg.outcome !== 'rejected')
    return fail('Invalid submission outcome');
  if (!driver.confirmSubmitOutcome) return fail('Sandbox unavailable');
  try {
    const res = await driver.confirmSubmitOutcome(msg.service, msg.outcome);
    if (!res.ok) fail(res.error);
  } catch (err) {
    fail(errorMessage(err));
  }
}

export function startAgentServer(
  config: AgentConfig,
  driverOverride?: AgentDriver,
): WebSocketServer {
  const driver = driverOverride ?? makeDriver(config);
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

  /** UI view key -> SandboxManager Workspace id (identity for drivers without Workspaces). */
  const workspaceForView = (viewKey: string): { workspaceId: string; opened: boolean } | null =>
    driver.workspaceForView
      ? driver.workspaceForView(viewKey)
      : { workspaceId: viewKey, opened: false };

  wss.on('connection', (socket: WebSocket) => {
    const send = (event: AgentToUi) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
    };
    // Per-connection screencasts (live sandbox view + manual input).
    const screencasts = new ScreencastManager();
    // Per-view frame-stream watchdogs (Req 6.6) and view key -> Workspace id.
    const watchdogs = new Map<ServiceId, StreamWatchdog>();
    const views = new Map<ServiceId, string>();
    // Set once the socket closed; async view setup checks it so it never opens
    // screencasts/watchdogs for a connection that is already gone.
    let closed = false;
    const stopWatchdog = (service: ServiceId) => {
      watchdogs.get(service)?.stop();
      watchdogs.delete(service);
    };

    send({ type: 'agentReady', version: `pmh-agent/${driver.kind}` });

    // Forward Restore notifications to this UI (Req 2.8).
    const offSessionEvents = driver.getSandboxManager?.()?.onSessionEvent((e) => {
      if (e.kind !== 'restored') return;
      const matching = [...views].filter(([, wid]) => wid === e.workspaceId).map(([s]) => s);
      if (matching.length === 0) {
        send({ type: 'sandboxSessionRestored', workspaceId: e.workspaceId, message: e.message });
        return;
      }
      for (const service of matching) {
        send({
          type: 'sandboxSessionRestored',
          workspaceId: e.workspaceId,
          service,
          message: e.message,
        });
      }
    });

    // Closing the Stream_Connection stops only its screencasts and input
    // listeners; the BrowserSandbox keeps running for a later Reconnect (Req 2.1, 2.6).
    socket.on('close', () => {
      closed = true;
      offSessionEvents?.();
      for (const s of [...watchdogs.keys()]) stopWatchdog(s);
      views.clear();
      void screencasts.dispose();
    });

    socket.on('message', (raw) => {
      const text = raw.toString();
      const msg = parseCommand(text);
      if (!msg) return;

      // Brand setup: bounded message size (avatar included), then straight to the driver.
      if (msg.type === 'startBrandSetup') {
        const tooLarge = brandMessageTooLarge(text);
        if (tooLarge) {
          send({ type: 'error', taskId: BRAND_RUN_TASK_ID, reason: tooLarge });
          return;
        }
        void driver.handle(msg, send).catch((err: unknown) => {
          send({ type: 'error', taskId: BRAND_RUN_TASK_ID, reason: errorMessage(err) });
        });
        return;
      }

      // Brand run task ids (`brand:<viewKey>`) never reach the registration handlers.
      if (
        (msg.type === 'userCompleted' || msg.type === 'abort') &&
        routeForTaskId(msg.taskId) === 'brand'
      ) {
        const brandMsg = { type: msg.type, taskId: msg.taskId };
        void (driver.handleBrandTask?.(brandMsg, send) ?? Promise.resolve()).catch(
          (err: unknown) => {
            send({ type: 'error', taskId: msg.taskId, reason: errorMessage(err) });
          },
        );
        return;
      }

      // Live sandbox view: stream the backend (headless) session to the UI and
      // proxy user input back — manual control INSIDE the app (no OS window).
      if (msg.type === 'openSandboxView') {
        const service = msg.service;
        const mgr = driver.getSandboxManager?.();
        if (!mgr) {
          send({ type: 'sandboxViewOpened', service, ok: false, reason: 'no sandbox manager' });
          return;
        }
        // The UI addresses a session by its view key; the manager keys sessions
        // by Workspace id. Drivers without Workspaces use the view key as is.
        const ws = workspaceForView(service);
        if (!ws) {
          send({ type: 'sandboxViewOpened', service, ok: false, reason: 'no active session' });
          return;
        }
        // The sandbox may still be opening (the node just started), so wait a
        // short while for it to appear instead of failing immediately.
        void (async () => {
          let sandbox = mgr.get(ws.workspaceId);
          for (let i = 0; i < 20 && !sandbox; i++) {
            await new Promise((r) => setTimeout(r, 250));
            sandbox = mgr.get(ws.workspaceId);
          }
          if (closed) return;
          // Map the view to its Workspace before Reconnect/Restore so a
          // `restored` event emitted during it reaches this view (Req 2.8).
          views.set(service, ws.workspaceId);
          try {
            // Reconnect to the live Browser_Session (no new Chrome), or Restore
            // it from the Workspace profile if its Chrome has exited (Req 2.2,
            // 2.7). Never launch a session the run has not started yet.
            if (sandbox || ws.opened) {
              sandbox = (await mgr.reconnectOrRestore(ws.workspaceId)).sandbox;
            }
          } catch (err) {
            views.delete(service);
            send({ type: 'sandboxViewOpened', service, ok: false, reason: errorMessage(err) });
            return;
          }
          if (closed) {
            views.delete(service);
            return;
          }
          if (!sandbox) {
            views.delete(service);
            send({ type: 'sandboxViewOpened', service, ok: false, reason: 'no active session' });
            return;
          }
          // Reconnect: tell the submit guard and show the current page state
          // before any repeated submission (Req 2.9, 5.12).
          for (const e of reconnectReport(driver, service)) send(e);
          stopWatchdog(service);
          const watchdog = new StreamWatchdog(() =>
            send({ type: 'sandboxStreamInterrupted', service, reason: STREAM_INTERRUPTED_REASON }),
          );
          watchdogs.set(service, watchdog);
          try {
            // A fresh screencast sends the current frame right away (Req 2.5).
            await screencasts.open(
              service,
              sandbox,
              (f) => {
                watchdog.frame();
                send({
                  type: 'screencastFrame',
                  service,
                  data: f.data,
                  width: f.width,
                  height: f.height,
                });
              },
              (s) => send({ type: 'navigationState', state: s }),
            );
            if (closed) {
              // Closed while attaching: the close handler's dispose() already ran.
              stopWatchdog(service);
              views.delete(service);
              await screencasts.close(service);
              return;
            }
            send({ type: 'sandboxViewOpened', service, ok: true });
          } catch (err) {
            // Attach failed: the new Stream_Connection is already closed by
            // ScreencastManager; the BrowserSandbox and profile are untouched (Req 2.10).
            if (watchdogs.get(service) === watchdog) stopWatchdog(service);
            views.delete(service);
            send({ type: 'sandboxViewOpened', service, ok: false, reason: errorMessage(err) });
          }
        })();
        return;
      }
      if (msg.type === 'closeSandboxView') {
        stopWatchdog(msg.service);
        views.delete(msg.service);
        void screencasts.close(msg.service);
        return;
      }
      if (msg.type === 'sandboxInput') {
        const service = msg.service;
        void screencasts.input(service, msg.input).then(
          (res) => {
            // Rejected input (text over the limit): nothing reached the page (Req 5.6).
            if (!res.ok) {
              send({
                type: 'sandboxInputError',
                service,
                error: res.error,
                message: textTooLongMessage(res.length, res.max),
                length: res.length,
                max: res.max,
              });
            }
          },
          () => undefined,
        );
        return;
      }

      // Navigation_Bar commands: drive the Sandbox's history/URL directly.
      if (msg.type === 'navigate') {
        const service = msg.service;
        const ws = workspaceForView(service);
        const sandbox = ws ? driver.getSandboxManager?.()?.get(ws.workspaceId) : undefined;
        if (!sandbox) {
          send({ type: 'navigationError', service, reason: `No active sandbox for ${service}` });
          return;
        }
        void (async () => {
          try {
            const res = await sandbox.navigate(service, msg.command);
            send({ type: 'navigationState', state: res.state });
            if (!res.ok)
              send({ type: 'navigationError', service, reason: res.error ?? 'Navigation failed' });
          } catch (err) {
            send({ type: 'navigationError', service, reason: errorMessage(err) });
          }
        })();
        return;
      }

      // Manual_Control takeover / hand-back, delegated to the Orchestrator.
      if (msg.type === 'takeoverNode' || msg.type === 'handBackNode') {
        const nodeId = msg.nodeId;
        const key = nodeId.startsWith('service:') ? nodeId.slice('service:'.length) : nodeId;
        const fail = (reason: string) =>
          send({ type: 'navigationError', service: key as never, reason });
        void (async () => {
          try {
            const supported =
              msg.type === 'takeoverNode' ? driver.takeoverNode : driver.handBackNode;
            if (!supported) return fail('Sandbox unavailable');
            const res = await (msg.type === 'takeoverNode'
              ? driver.takeoverNode!(nodeId)
              : driver.handBackNode!(nodeId));
            if (!res.ok) fail(res.error);
          } catch (err) {
            fail(errorMessage(err));
          }
        })();
        return;
      }

      if (msg.type === 'confirmSubmitOutcome') {
        void handleConfirmSubmit(driver, msg, send);
        return;
      }

      // Availability checking is handled by the server (not a browser driver).
      if (msg.type === 'checkAvailability') {
        void handleCheck(msg, send, reportStore, suggester).catch((err: unknown) => {
          send({
            type: 'error',
            taskId: msg.requestId,
            reason: errorMessage(err),
          });
        });
        return;
      }

      // Brand-aware service ranking — server-handled.
      if (msg.type === 'rankServices') {
        void suggester
          .rankServices(msg.description, ALLOWED_SERVICE_IDS)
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
              reason: errorMessage(err),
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
              send({
                type: 'agentMessage',
                requestId: msg.requestId,
                role: 'reply',
                text: cmd,
                at: Date.now(),
              });
              return;
            }
            const activity = driver.getActivitySummary?.();
            const text = await chat.reply(msg.text, activity);
            send({
              type: 'agentMessage',
              requestId: msg.requestId,
              role: 'reply',
              text,
              at: Date.now(),
            });
          } catch (err) {
            send({
              type: 'agentMessage',
              requestId: msg.requestId,
              role: 'reply',
              text: `Sorry — I couldn't process that: ${errorMessage(err)}`,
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
        void driver.handle(msg, send).catch((err: unknown) => {
          const taskId = 'taskId' in msg ? (msg as { taskId: string }).taskId : 'unknown';
          send({ type: 'error', taskId, reason: errorMessage(err) });
        });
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
              reason: errorMessage(err),
            }),
          );
        return;
      }

      void driver.handle(msg, send).catch((err: unknown) => {
        const taskId = 'taskId' in msg ? (msg as { taskId: string }).taskId : 'unknown';
        send({ type: 'error', taskId, reason: errorMessage(err) });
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
  const extras = await suggester.suggestTlds(
    msg.name,
    EXTRA_TLD_POOL,
    MAX_TLDS - MANDATORY_TLDS.length,
  );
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
  } catch (err) {
    // Persisting is best-effort; the UI already has the streamed results.
    console.warn(`[agent] availability report not saved: ${errorMessage(err)}`);
  }

  send({
    type: 'availabilityDone',
    requestId: msg.requestId,
    name: msg.name,
    ...(reportPath ? { reportPath } : {}),
  });
}
