import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SERVICE_CATALOG, type AgentToUi, type HumanReason } from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';
import { useLaunch } from '../state/LaunchContext.js';
import { SandboxView } from '../components/SandboxView.js';

interface QueueRow {
  taskId: string;
  service: string;
  message: string;
  needsHuman: boolean;
  reason?: HumanReason;
  done: boolean;
}

const displayName = new Map(SERVICE_CATALOG.map((s) => [s.id, s.displayName]));

/**
 * Visible action queue wired to the local agent, driven by the CONFIRMED plan.
 * Shows the full handoff + resume contract: current action -> NEEDS_HUMAN ->
 * explicit "I'm done" -> confirmed done.
 */
export function LaunchPage() {
  const launch = useLaunch();
  const navigate = useNavigate();
  const [rows, setRows] = useState<Record<string, QueueRow>>({});
  /** Service whose live session is currently viewed (embedded screencast). */
  const [viewing, setViewing] = useState<string | null>(null);

  const onEvent = useCallback((e: AgentToUi) => {
    setRows((prev) => {
      switch (e.type) {
        case 'currentAction':
          return {
            ...prev,
            [e.taskId]: {
              taskId: e.taskId,
              service: e.service,
              message: e.description,
              needsHuman: false,
              done: prev[e.taskId]?.done ?? false,
            },
          };
        case 'needsHuman':
          return {
            ...prev,
            [e.taskId]: {
              taskId: e.taskId,
              service: prev[e.taskId]?.service ?? 'service',
              message: e.instructions,
              needsHuman: true,
              reason: e.reason,
              done: false,
            },
          };
        case 'status':
          if (e.value === 'done') {
            const match = Object.values(prev).find((r) => r.service === e.service);
            if (match) {
              return {
                ...prev,
                [match.taskId]: {
                  ...match,
                  needsHuman: false,
                  done: true,
                  message: `Registration confirmed (${e.source.kind}).`,
                },
              };
            }
          }
          return prev;
        default:
          return prev;
      }
    });
  }, []);

  const { status, send } = useAgent(onEvent);

  const plan = launch.plan;

  const startLaunch = () => {
    if (!plan || !plan.confirmed) return;
    for (const svc of plan.services) {
      if (!svc.willAttempt) continue;
      const taskId = `task_${svc.service}_${Date.now()}`;
      send({ type: 'start', taskId, service: svc.service, plan });
    }
  };

  const imDone = (taskId: string) => send({ type: 'userCompleted', taskId });

  const queue = Object.values(rows);
  const attempting = plan?.services.filter((s) => s.willAttempt) ?? [];

  // Gate: automation cannot start without a confirmed plan (design Property 2).
  if (!plan || !plan.confirmed) {
    return (
      <div className="pmh-soon">
        <span className="emoji">🔒</span>
        <h2>No confirmed plan</h2>
        <p>
          The agent only starts after you confirm a launch plan. Head to the Plan stage,
          pick a coverage mode, review the services, and confirm.
        </p>
        <button className="pmh-btn" style={{ marginTop: '1rem' }} onClick={() => navigate('/plan')}>
          → Go to plan
        </button>
      </div>
    );
  }

  if (!launch.preparation) {
    return (
      <div className="pmh-soon">
        <span className="emoji">🧪</span>
        <h2>Preparation needed</h2>
        <p>
          Before registering, set up the foundations — your brand profile, the primary email,
          and (if claiming domains) the registrar.
        </p>
        <button className="pmh-btn" style={{ marginTop: '1rem' }} onClick={() => navigate('/prepare')}>
          → Go to preparation
        </button>
      </div>
    );
  }

  return (
    <div>
      <h1 className="pmh-page-title">Register 🪄</h1>
      <p className="pmh-page-sub">
        Launching <strong>{plan.name}</strong> across {attempting.length} confirmed
        service{attempting.length === 1 ? '' : 's'}. The agent works in visible, isolated
        sessions — it's clear what's done and where you're needed. Agent is{' '}
        <strong>{status}</strong>.
      </p>

      <div className="pmh-search">
        <button
          className="pmh-btn candy"
          onClick={startLaunch}
          disabled={status !== 'online' || attempting.length === 0}
        >
          ▶ Start launch ({attempting.length})
        </button>
        {status !== 'online' && (
          <span className="pmh-page-sub" style={{ margin: 0, alignSelf: 'center' }}>
            Start the agent: <code>pnpm dev:agent</code>
          </span>
        )}
      </div>

      <div className="pmh-queue">
        {queue.length === 0 && (
          <div className="pmh-queue-item">
            <span className="msg">🕸️ No actions yet. Press “Start launch” to begin.</span>
          </div>
        )}
        {queue.map((r) => (
          <div
            key={r.taskId}
            className={`pmh-queue-item ${r.needsHuman ? 'needs-human' : ''} ${r.done ? 'done' : ''}`}
          >
            <span className="svc">{displayName.get(r.service) ?? r.service}</span>
            <span className="msg">
              {r.done ? '✅ ' : r.needsHuman ? '🙋 ' : <span className="spin">⏳</span>}{' '}
              {r.message}
            </span>
            {r.done && <span className="pmh-pill done">🎃 done</span>}
            {!r.done && (
              <button
                className="pmh-btn ghost sm"
                onClick={() => setViewing(viewing === r.service ? null : r.service)}
              >
                {viewing === r.service ? 'Hide' : '🖥️ View'}
              </button>
            )}
            {r.needsHuman && (
              <button className="pmh-btn" onClick={() => imDone(r.taskId)}>
                I'm done
              </button>
            )}
          </div>
        ))}
      </div>

      {viewing && (
        <div style={{ marginTop: '1.25rem' }}>
          <SandboxView service={viewing} onClose={() => setViewing(null)} />
        </div>
      )}
    </div>
  );
}
