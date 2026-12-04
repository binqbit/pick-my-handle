import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { usePageTransition } from '../motion/usePageTransition.js';
import type { AgentToUi, PipelineNodeView } from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';
import { useLaunch } from '../state/LaunchContext.js';
import { SandboxView } from '../components/SandboxView.js';
import { useMotion } from '../motion/MotionProvider.js';
import { CountUp, Magnetic, Reveal } from '../motion/primitives';
import { useLiveRegion } from '../a11y/useLiveRegion.js';
import {
  AGENT_START_COMMAND,
  AttentionBanner,
  Button,
  Icon,
  LiveViewFrame,
  PipelineNode,
  StageEmpty,
  StageHeader,
  Tooltip,
  scrollNodeIntoView,
  useToast,
  type LiveViewMode,
} from '../ui';
import {
  isMovable,
  mouseDrop,
  reorderSession,
  type ReorderSessionState,
} from '../stages/launch/reorder.js';
import { detectNewNeedsHuman } from '../stages/launch/attention.js';
import { PipelineRail } from '../stages/launch/PipelineRail.js';
import '../stages/launch/launch.css';

/** Statuses where the agent is on a node; the first such node is "active" (rail + wisp). */
const ACTIVE_STATUSES = new Set<PipelineNodeView['status']>([
  'working',
  'opening',
  'waitingForAgent',
  'needsHuman',
]);

function cssId(id: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(id)
    : id.replace(/["\\]/g, '\\$&');
}

/** Done / total as a small ring gauge (decorative; the count beside it is the text). */
function RingGauge({ done, total }: { done: number; total: number }) {
  const ratio = total > 0 ? done / total : 0;
  return (
    <svg className="launch-ring" viewBox="0 0 36 36" aria-hidden="true" focusable="false">
      <circle className="launch-ring__track" cx="18" cy="18" r="15" />
      <circle
        className="launch-ring__fill"
        cx="18"
        cy="18"
        r="15"
        pathLength={1}
        style={{ strokeDashoffset: 1 - ratio } as CSSProperties}
      />
    </svg>
  );
}

/**
 * Register — runs the foundation-first pipeline (email → registrar → services).
 * The agent orchestrates sequentially; each node is an isolated backend session
 * the user can watch live and take control of (embedded screencast). The agent
 * pauses a node ("needsHuman") and waits for "I'm done".
 */
export function LaunchPage() {
  const launch = useLaunch();
  const navigate = usePageTransition();
  const { reduced } = useMotion();
  const toast = useToast();
  const live = useLiveRegion();
  const [nodes, setNodes] = useState<PipelineNodeView[]>([]);
  const [launched, setLaunched] = useState(false);
  const launchedRef = useRef(false);
  const [stopped, setStopped] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null); // viewKey
  // Who drives each node (from the agent's `controlState`), keyed by event nodeId.
  const [controlModes, setControlModes] = useState<Record<string, 'agent' | 'manual'>>({});

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type === 'pipeline') {
        setNodes(e.nodes);
        if (e.nodes.length > 0) {
          setLaunched(true);
          launchedRef.current = true;
        } // a running pipeline exists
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
      if (e.type === 'controlState') {
        setControlModes((m) => (m[e.nodeId] === e.mode ? m : { ...m, [e.nodeId]: e.mode }));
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

  // A node newly entering needsHuman: bring its card into view and announce it.
  const prevNodes = useRef<PipelineNodeView[]>([]);
  const { announce } = live;
  useEffect(() => {
    const fresh = detectNewNeedsHuman(prevNodes.current, nodes);
    prevNodes.current = nodes;
    if (!fresh) return;
    scrollNodeIntoView(fresh.nodeId, reduced);
    announce(`${fresh.displayName} needs you`);
  }, [nodes, reduced, announce]);

  // Keyboard reorder session (grip: Space pick up, arrows move, Space drop, Esc cancel).
  const [session, setSession] = useState<ReorderSessionState>(null);
  const refocusId = useRef<string | null>(null);
  // Moving a card in the DOM can drop focus from its grip; put it back.
  useLayoutEffect(() => {
    const id = refocusId.current;
    if (!id) return;
    const grip = document.querySelector<HTMLElement>(
      `[data-node-id="${cssId(id)}"] .ui-pipe__grip`,
    );
    if (grip && document.activeElement !== grip) grip.focus({ preventScroll: true });
    if (!session) refocusId.current = null;
  }, [nodes, session]);

  // Mouse drag & drop of movable nodes.
  const dragId = useRef<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const gridRef = useRef<HTMLDivElement>(null);

  const plan = launch.plan;
  const prep = launch.preparation;

  // Gates.
  if (!plan || !plan.confirmed) {
    return (
      <div className="launch-stage">
        <StageHeader stage="launch" title="Register" />
        <StageEmpty
          variant="locked"
          stage="launch"
          title="No confirmed plan"
          text="The agent only starts after you confirm a launch plan."
          action={{ label: 'Go to plan', icon: 'plan', onClick: () => navigate('/plan') }}
        />
      </div>
    );
  }
  if (!prep) {
    return (
      <div className="launch-stage">
        <StageHeader stage="launch" title="Register" />
        <StageEmpty
          variant="locked"
          stage="launch"
          title="Preparation needed"
          text="Set up the foundations — profile, primary email, and (if claiming domains) the registrar."
          action={{
            label: 'Go to preparation',
            icon: 'prepare',
            onClick: () => navigate('/prepare'),
          }}
        />
      </div>
    );
  }

  const services = plan.services
    .filter((s) => s.willAttempt && !s.service.startsWith('domain:'))
    .map((s) => s.service);
  const domains = plan.services
    .filter((s) => s.willAttempt && s.service.startsWith('domain:'))
    .map((s) => `${plan.name}.${s.service.slice(7)}`);

  const online = status === 'online';
  const targetCount = services.length + domains.length;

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

  // We reorder locally for an instant response, then tell the agent the new
  // order of ALL still-movable nodes (including an in-progress one, which the
  // agent pauses and requeues).
  const onDrop = (targetIndex: number) => {
    const from = dragId.current;
    dragId.current = null;
    setDragOverId(null);
    if (!from) return;
    const r = mouseDrop(nodes, from, targetIndex);
    if (r.payload === null) return;
    setNodes(r.nodes);
    send({ type: 'pipelineReorder', order: r.payload });
  };

  const onGripKeyDown = (nodeId: string, e: KeyboardEvent<HTMLButtonElement>) => {
    const r = reorderSession(session, e.key, nodes, nodeId);
    if (r.state === session && r.announcement === '') return; // key not part of the sequence
    refocusId.current = r.state?.grabbedId ?? session?.grabbedId ?? null;
    setSession(r.state);
    setNodes(r.nodes);
    if (r.announcement) announce(r.announcement);
    if (r.payload !== null) send({ type: 'pipelineReorder', order: r.payload });
  };

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(AGENT_START_COMMAND);
      toast.show({ kind: 'success', message: `Copied “${AGENT_START_COMMAND}”`, durationMs: 2500 });
    } catch {
      toast.show({
        kind: 'error',
        message: 'Could not copy. Select the command and copy it manually.',
      });
    }
  };

  const modeFor = (viewKey: string): LiveViewMode =>
    (controlModes[viewKey] ?? controlModes[`service:${viewKey}`]) === 'manual'
      ? 'control'
      : 'watch';

  const doneCount = nodes.filter((n) => n.status === 'done').length;
  const allDone = nodes.length > 0 && doneCount === nodes.length;
  const activeIndex = nodes.findIndex((n) => ACTIVE_STATUSES.has(n.status));
  const waiting = nodes.find((n) => n.status === 'needsHuman') ?? null;
  const orderKey = nodes.map((n) => n.nodeId).join('|');

  const goToNode = (nodeId: string) => {
    const el = scrollNodeIntoView(nodeId, reduced);
    el?.querySelector<HTMLElement>('.ui-pipe__actions button')?.focus({ preventScroll: true });
  };

  const subtitle = (
    <>
      Foundation-first: the agent sets up your <strong>email</strong>
      {domains.length > 0 ? ' and registrar' : ''}, then registers each service in priority order.
      Sessions run on the backend — watch any one live and take control when needed. Agent is{' '}
      <strong>{status}</strong>.
    </>
  );

  const startButton = (
    <Button
      variant="primary"
      size="lg"
      icon="register"
      className="launch-ritual__start"
      softDisabled={!online}
      onClick={startLaunch}
    >
      Start launch
    </Button>
  );

  return (
    <div className="launch-stage">
      <div {...live.regionProps} />
      <AttentionBanner
        node={waiting ? { nodeId: waiting.nodeId, displayName: waiting.displayName } : null}
        onGo={goToNode}
      />
      <StageHeader stage="launch" title="Register" subtitle={subtitle} />

      {!launched ? (
        <Reveal from="up">
          <section className="launch-ritual" aria-label="Start the launch">
            <span className="launch-ritual__circle" aria-hidden="true" />
            <p className="launch-ritual__lede">
              The circle is drawn. Cast the spells and the agent works through each target in order.
            </p>
            <div className="launch-ritual__row">
              <Magnetic>
                {online ? (
                  startButton
                ) : (
                  <Tooltip content="The agent is offline. Start it in a terminal, then try again.">
                    {startButton}
                  </Tooltip>
                )}
              </Magnetic>
              <span className="launch-chip">
                {targetCount} target{targetCount === 1 ? '' : 's'}
              </span>
            </div>
            {!online && (
              <p className="launch-ritual__offline">
                Start the agent:{' '}
                <button
                  type="button"
                  className="launch-cmd"
                  onClick={copyCommand}
                  aria-label={`Copy command: ${AGENT_START_COMMAND}`}
                >
                  <code>{AGENT_START_COMMAND}</code>
                  <span className="launch-cmd__hint" aria-hidden="true">
                    Copy
                  </span>
                </button>
              </p>
            )}
          </section>
        </Reveal>
      ) : (
        <>
          <section className="launch-summary" aria-label="Pipeline progress">
            <span className="launch-summary__gauge">
              <RingGauge done={doneCount} total={nodes.length} />
              <span className="launch-summary__count">
                <CountUp to={doneCount} /> / {nodes.length} done
              </span>
            </span>
            {!allDone &&
              (stopped ? (
                <Button variant="secondary" size="sm" onClick={continueAgent} disabled={!online}>
                  Continue all
                </Button>
              ) : (
                <Button variant="ghost" size="sm" onClick={stopAgent} disabled={!online}>
                  Pause all
                </Button>
              ))}
          </section>

          {allDone && (
            <Reveal from="up">
              <section className="launch-complete" aria-labelledby="launch-complete-title">
                <div className="launch-complete__lanterns" aria-hidden="true">
                  {nodes.map((n, i) => (
                    <span
                      key={n.nodeId}
                      className="launch-lantern"
                      style={{ '--i': i } as CSSProperties}
                    >
                      <Icon name="lantern" size={26} />
                    </span>
                  ))}
                </div>
                <h2 id="launch-complete-title" className="launch-complete__title">
                  The circle is complete
                </h2>
                <p className="launch-complete__text">
                  Every registration is done. Next, dress the vessel.
                </p>
                <Magnetic>
                  <Button variant="primary" size="lg" onClick={() => navigate('/brand')}>
                    Continue to Brand →
                  </Button>
                </Magnetic>
              </section>
            </Reveal>
          )}

          <div className="launch-field">
            <span className="launch-sigil" aria-hidden="true" />
            <div className="launch-grid" ref={gridRef}>
              {nodes.map((n, i) => {
                const movable = isMovable(n.status);
                const isViewing = viewing === n.viewKey;
                return (
                  <PipelineNode
                    key={n.nodeId}
                    node={n}
                    viewing={isViewing}
                    movable={movable}
                    stopped={stopped}
                    online={online}
                    grabbed={session?.grabbedId === n.nodeId}
                    dropTarget={dragOverId === n.nodeId && dragId.current !== n.nodeId}
                    handlers={{
                      onView: () => setViewing(isViewing ? null : n.viewKey),
                      onStart: () => startNodeNow(n.nodeId),
                      onStop: stopAgent,
                      onContinue: continueAgent,
                      onResume: (mode) => resume(n.nodeId, mode),
                      onDragStart: () => {
                        dragId.current = n.nodeId;
                      },
                      onDragOver: () => {
                        if (dragOverId !== n.nodeId) setDragOverId(n.nodeId);
                      },
                      onDrop: () => onDrop(i),
                      onDragEnd: () => {
                        dragId.current = null;
                        setDragOverId(null);
                      },
                      onGripKeyDown: (e) => onGripKeyDown(n.nodeId, e),
                    }}
                  >
                    {isViewing && (
                      <LiveViewFrame mode={modeFor(n.viewKey)} title={n.displayName}>
                        <SandboxView
                          service={n.viewKey}
                          onClose={() => setViewing(null)}
                          stopped={stopped}
                          onStop={stopAgent}
                          onContinue={continueAgent}
                        />
                      </LiveViewFrame>
                    )}
                  </PipelineNode>
                );
              })}
            </div>
            <PipelineRail gridRef={gridRef} orderKey={orderKey} activeIndex={activeIndex} />
          </div>
        </>
      )}
    </div>
  );
}
