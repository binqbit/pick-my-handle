import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AgentToUi, PipelineNodeView } from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';
import { useLaunch } from '../state/LaunchContext.js';
import { SandboxView } from '../components/SandboxView.js';

const STATUS_EMOJI: Record<PipelineNodeView['status'], string> = {
  queued: '⏳',
  opening: '🌀',
  working: '⚙️',
  waitingForAgent: '🤝',
  needsHuman: '🙋',
  needsConfig: '⚠️',
  done: '🎃',
  unverified: '⚪',
  failed: '💀',
};
const KIND_EMOJI = { email: '📬', registrar: '🌐', service: '🧩' } as const;

/** A node can be dragged/reordered unless it's already finished or failed. */
function isMovable(status: PipelineNodeView['status']): boolean {
  return status !== 'done' && status !== 'failed';
}

/**
 * Register — runs the foundation-first pipeline (email → registrar → services).
 * The agent orchestrates sequentially; each node is an isolated backend session
 * the user can watch live and take control of (embedded screencast). The agent
 * pauses a node ("needsHuman") and waits for "I'm done".
 */
export function LaunchPage() {
  const launch = useLaunch();
  const navigate = useNavigate();
  const [nodes, setNodes] = useState<PipelineNodeView[]>([]);
  const [launched, setLaunched] = useState(false);
  const launchedRef = useRef(false);
  const [stopped, setStopped] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null); // viewKey

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type === 'pipeline') {
        setNodes(e.nodes);
        if (e.nodes.length > 0) { setLaunched(true); launchedRef.current = true; } // a running pipeline exists
      }
      if (e.type === 'pipelineNode') {
        setLaunched(true);
        launchedRef.current = true;
        setNodes((prev) => {
          const i = prev.findIndex((n) => n.nodeId === e.node.nodeId);
          if (i === -1) return [...prev, e.node];
          const next = [...prev];
          next[i] = e.node;
          return next;
        });
      }
      if (e.type === 'pipelineCredential') {
        launch.upsertCredential({
          nodeId: e.nodeId,
          viewKey: e.viewKey,
          displayName: e.displayName,
          login: e.login,
          password: e.password,
        });
      }
      // On (re)connect the agent re-announces readiness — ask it to resync the
      // pipeline so a reloaded UI rebuilds its view and keeps the same sessions.
      if (e.type === 'agentReady') send({ type: 'pipelineSync' });
    },
    [launch],
  );

  const { status, send } = useAgent(onEvent);

  // When this page mounts (e.g. after a reload), request the current pipeline
  // so we don't lose the in-flight sessions. Retry a few times until it arrives
  // (the socket may still be connecting on first mount).
  useEffect(() => {
    let tries = 0;
    send({ type: 'pipelineSync' });
    const t = setInterval(() => {
      tries += 1;
      if (launchedRef.current || tries > 5) {
        clearInterval(t);
        return;
      }
      send({ type: 'pipelineSync' });
    }, 1500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const plan = launch.plan;
  const prep = launch.preparation;

  // Gates.
  if (!plan || !plan.confirmed) {
    return (
      <Gate emoji="🔒" title="No confirmed plan"
        text="The agent only starts after you confirm a launch plan."
        cta="→ Go to plan" onClick={() => navigate('/plan')} />
    );
  }
  if (!prep) {
    return (
      <Gate emoji="🧪" title="Preparation needed"
        text="Set up the foundations — profile, primary email, and (if claiming domains) the registrar."
        cta="→ Go to preparation" onClick={() => navigate('/prepare')} />
    );
  }

  const services = plan.services.filter((s) => s.willAttempt && !s.service.startsWith('domain:')).map((s) => s.service);
  const domains = plan.services
    .filter((s) => s.willAttempt && s.service.startsWith('domain:'))
    .map((s) => `${plan.name}.${s.service.slice(7)}`);

  const startLaunch = () => {
    setLaunched(true);
    launchedRef.current = true;
    send({ type: 'launchPipeline', handle: plan.name, preparation: prep, services, domains });
  };

  const resume = (nodeId: string, mode: 'didItMyself' | 'letAgentDecide') =>
    send({ type: 'pipelineUserCompleted', nodeId, mode });

  const stopAgent = () => {
    setStopped(true);
    send({ type: 'pipelineControl', action: 'stop' });
  };
  const continueAgent = () => {
    setStopped(false);
    send({ type: 'pipelineControl', action: 'resume' });
  };
  const startNodeNow = (nodeId: string) => send({ type: 'pipelineStartNode', nodeId });

  // Drag & drop reordering of PENDING (queued) nodes. We reorder locally for an
  // instant response, then tell the agent the new order of the queued nodes.
  const dragId = useRef<string | null>(null);
  const onDrop = (targetId: string) => {
    const from = dragId.current;
    dragId.current = null;
    if (!from || from === targetId) return;
    setNodes((prev) => {
      const next = [...prev];
      const fromIdx = next.findIndex((n) => n.nodeId === from);
      const toIdx = next.findIndex((n) => n.nodeId === targetId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved!);
      // Send the new order of ALL still-movable nodes (not done/failed) — this
      // includes an in-progress node, which the agent will pause and requeue.
      const order = next.filter((n) => isMovable(n.status)).map((n) => n.nodeId);
      send({ type: 'pipelineReorder', order });
      return next;
    });
  };

  const doneCount = nodes.filter((n) => n.status === 'done').length;

  return (
    <div>
      <h1 className="pmh-page-title">Register 🪄</h1>
      <p className="pmh-page-sub">
        Foundation-first: the agent sets up your <strong>email</strong>
        {domains.length > 0 ? ' and registrar' : ''}, then registers each service in priority
        order. Sessions run on the backend — watch any one live and take control when needed.
        Agent is <strong>{status}</strong>.
        {nodes.length > 0 && <> · {doneCount}/{nodes.length} done</>}
      </p>

      {!launched ? (
        <div className="pmh-search">
          <button className="pmh-btn candy" onClick={startLaunch} disabled={status !== 'online'}>
            ▶ Start launch ({services.length + domains.length} targets)
          </button>
          {status !== 'online' && (
            <span className="pmh-page-sub" style={{ margin: 0, alignSelf: 'center' }}>
              Start the agent: <code>pnpm dev:agent</code>
            </span>
          )}
        </div>
      ) : (
        <div className="pmh-pipe-grid">
          {nodes.map((n) => (
            <div
              key={n.nodeId}
              className={`pmh-pipe-card ${n.status} ${viewing === n.viewKey ? 'viewing' : ''} ${isMovable(n.status) ? 'draggable' : ''}`}
              draggable={isMovable(n.status)}
              onDragStart={() => { if (isMovable(n.status)) dragId.current = n.nodeId; }}
              onDragOver={(e) => { if (isMovable(n.status)) e.preventDefault(); }}
              onDrop={() => onDrop(n.nodeId)}
            >
              <div className="pmh-pipe-top">
                {isMovable(n.status) && <span className="pmh-pipe-grip" title="Drag to reorder">⠿</span>}
                <span className="pmh-pipe-kind">{KIND_EMOJI[n.kind]}</span>
                <span className="pmh-pipe-name">{n.displayName}</span>
                <span className={`pmh-pipe-badge ${n.status}`}>
                  {STATUS_EMOJI[n.status]}{' '}
                  {n.status === 'needsConfig' ? 'needs setup' : n.status === 'needsHuman' ? 'needs you' : n.status === 'waitingForAgent' ? 'waiting on agent' : n.status}
                </span>
              </div>
              <div className="pmh-pipe-detail">{n.detail}</div>
              {(n.authenticated || n.accountExists) && (
                <div className="pmh-pipe-tags">
                  {n.authenticated && <span className="pmh-pipe-tag auth">🔓 signed in</span>}
                  {n.accountExists && <span className="pmh-pipe-tag exists">✅ account exists</span>}
                </div>
              )}
              <div className="pmh-pipe-actions">
                {n.status === 'queued' ? (
                  <button
                    className="pmh-btn sm"
                    onClick={() => startNodeNow(n.nodeId)}
                    disabled={status !== 'online'}
                    title="Run this one next"
                  >
                    ▶ Start next
                  </button>
                ) : (
                  <button
                    className="pmh-btn ghost sm"
                    onClick={() => setViewing(viewing === n.viewKey ? null : n.viewKey)}
                  >
                    {viewing === n.viewKey ? 'Hide' : '🖥️ View'}
                  </button>
                )}
                {/* Stop / Continue right where you're looking — on the card of
                    the node the agent is working on (or any live node). */}
                {n.status !== 'done' && n.status !== 'failed' && n.status !== 'queued' && n.status !== 'needsConfig' && (
                  stopped ? (
                    <button className="pmh-btn candy sm" onClick={continueAgent} disabled={status !== 'online'}>
                      ▶ Continue
                    </button>
                  ) : (
                    <button className="pmh-btn ghost sm" onClick={stopAgent} disabled={status !== 'online'}>
                      ⏸ Stop
                    </button>
                  )
                )}
                {n.status === 'needsHuman' && (
                  <>
                    <button
                      className="pmh-btn sm"
                      onClick={() => resume(n.nodeId, 'didItMyself')}
                      title="I performed this step myself in the live view"
                    >
                      ✓ I did it
                    </button>
                    <button
                      className="pmh-btn ghost sm"
                      onClick={() => resume(n.nodeId, 'letAgentDecide')}
                      title="I didn't do anything — you decide and continue"
                    >
                      🤖 You decide
                    </button>
                  </>
                )}
              </div>
              {viewing === n.viewKey && (
                <div style={{ marginTop: '0.6rem' }}>
                  <SandboxView
                    service={n.viewKey}
                    onClose={() => setViewing(null)}
                    stopped={stopped}
                    onStop={stopAgent}
                    onContinue={continueAgent}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Gate({ emoji, title, text, cta, onClick }: { emoji: string; title: string; text: string; cta: string; onClick: () => void }) {
  return (
    <div className="pmh-soon">
      <span className="emoji">{emoji}</span>
      <h2>{title}</h2>
      <p>{text}</p>
      <button className="pmh-btn" style={{ marginTop: '1rem' }} onClick={onClick}>{cta}</button>
    </div>
  );
}
