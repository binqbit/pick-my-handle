import { useCallback, useState } from 'react';
import type { AgentToUi, HumanReason } from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';
import { DEMO_SERVICES } from '../data/services.js';

interface QueueRow {
  taskId: string;
  service: string;
  message: string;
  needsHuman: boolean;
  reason?: HumanReason;
  done: boolean;
}

/**
 * Visible action queue wired to the local agent. Demonstrates the full handoff
 * + resume contract against the MockAgent: current action -> NEEDS_HUMAN ->
 * explicit "I'm done" -> confirmed done.
 */
export function LaunchPage() {
  const [rows, setRows] = useState<Record<string, QueueRow>>({});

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

  const startDemo = () => {
    const svc = DEMO_SERVICES[1]!; // a "browser" service to trigger the CAPTCHA handoff
    const taskId = `task_${svc.id}_${Date.now()}`;
    send({
      type: 'start',
      taskId,
      service: svc.id,
      plan: { name: 'nightjar', services: [], confirmed: true },
    });
  };

  const imDone = (taskId: string) => send({ type: 'userCompleted', taskId });

  const queue = Object.values(rows);

  return (
    <div>
      <h1 className="pmh-page-title">Action queue 🪄</h1>
      <p className="pmh-page-sub">
        Watch the agent work in visible, isolated sessions and step in where a human is
        needed. It's immediately clear what's done and where you're required. Agent is{' '}
        <strong>{status}</strong>.
      </p>

      <div className="pmh-search">
        <button className="pmh-btn candy" onClick={startDemo} disabled={status !== 'online'}>
          ▶ Run demo task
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
            <span className="msg">🕸️ No actions yet. Run the demo task to begin.</span>
          </div>
        )}
        {queue.map((r) => (
          <div
            key={r.taskId}
            className={`pmh-queue-item ${r.needsHuman ? 'needs-human' : ''} ${r.done ? 'done' : ''}`}
          >
            <span className="svc">{r.service}</span>
            <span className="msg">
              {r.done ? '✅ ' : r.needsHuman ? '🙋 ' : <span className="spin">⏳</span>}{' '}
              {r.message}
            </span>
            {r.done && <span className="pmh-pill done">done</span>}
            {r.needsHuman && (
              <button className="pmh-btn" onClick={() => imDone(r.taskId)}>
                I'm done
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
