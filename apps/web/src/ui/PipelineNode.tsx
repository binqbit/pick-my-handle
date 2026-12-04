import { useId, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { PipelineNodeView } from '@pmh/core';
import { Button } from './Button';
import { Card } from './Card';
import { cx } from './cx';
import { Icon } from './icons';
import { PIPELINE_STATES, REORDER_INSTRUCTIONS } from './pipelineStates';
import './PipelineNode.css';

export type ResumeMode = 'didItMyself' | 'letAgentDecide';

export interface PipelineNodeHandlers {
  /** Toggles the live view (the page flips `viewing`). */
  onView?: () => void;
  /** `queued` only: run this node next. */
  onStart?: () => void;
  onStop?: () => void;
  onContinue?: () => void;
  /** `needsHuman` only: "I did it" / "You decide". */
  onResume?: (mode: ResumeMode) => void;
  onDragStart?: (e: DragEvent<HTMLElement>) => void;
  onDragOver?: (e: DragEvent<HTMLElement>) => void;
  onDrop?: (e: DragEvent<HTMLElement>) => void;
  onDragEnd?: (e: DragEvent<HTMLElement>) => void;
  /** Keydown on the grip, forwarded to the page's keyboard reorder session. */
  onGripKeyDown?: (e: KeyboardEvent<HTMLButtonElement>) => void;
}

export interface PipelineNodeProps {
  node: PipelineNodeView;
  /** This node's live view is open (shows "Hide", spans the grid). */
  viewing: boolean;
  /** Can be reordered (LaunchPage `isMovable(status)`): draggable and has a grip. */
  movable: boolean;
  /** The agent is paused, so live cards offer Continue instead of Stop. */
  stopped?: boolean;
  /** Agent is online. Start / Stop / Continue are disabled when false (as before). */
  online?: boolean;
  /** Picked up by the keyboard reorder session. */
  grabbed?: boolean;
  /** A dragged card is over this one: shows the drop indicator. */
  dropTarget?: boolean;
  handlers?: PipelineNodeHandlers;
  /** Rendered under the actions while `viewing` (the live view). */
  children?: ReactNode;
  className?: string;
}

const KIND_EMOJI: Record<PipelineNodeView['kind'], string> = {
  email: '📬',
  registrar: '🌐',
  service: '🧩',
};
const GRIP_KEYS = new Set([' ', 'Spacebar', 'ArrowUp', 'ArrowDown', 'Escape', 'Esc']);

/**
 * One pipeline job on the Register stage. Label, icon, frame, and motion come
 * from `PIPELINE_STATES[node.status]` on every render, so a status change shows
 * on the next render. Actions follow the previous `.pmh-pipe-card` rules:
 * queued → Start next, otherwise View; live statuses → Stop / Continue;
 * needsHuman → I did it / You decide.
 */
export function PipelineNode({
  node,
  viewing,
  movable,
  stopped = false,
  online = true,
  grabbed = false,
  dropTarget = false,
  handlers = {},
  children,
  className,
}: PipelineNodeProps) {
  const status = node.status;
  const cfg = PIPELINE_STATES[status];
  const helpId = useId();
  const [dragging, setDragging] = useState(false);

  const onDragStart = (e: DragEvent<HTMLElement>) => {
    if (!movable) return;
    setDragging(true);
    handlers.onDragStart?.(e);
  };
  const onDragOver = (e: DragEvent<HTMLElement>) => {
    if (!movable) return;
    e.preventDefault();
    handlers.onDragOver?.(e);
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    setDragging(false);
    handlers.onDrop?.(e);
  };
  const onDragEnd = (e: DragEvent<HTMLElement>) => {
    setDragging(false);
    handlers.onDragEnd?.(e);
  };
  const onGripKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!handlers.onGripKeyDown) return;
    // Keep Space from clicking and arrows from scrolling while reordering.
    if (GRIP_KEYS.has(e.key)) e.preventDefault();
    handlers.onGripKeyDown(e);
  };

  return (
    <Card
      as="article"
      surface="raised"
      aria-label={`${node.displayName}: ${cfg.label}`}
      data-node-id={node.nodeId}
      data-status={status}
      data-frame={cfg.frame}
      data-motion={cfg.motion}
      draggable={movable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={cx(
        'ui-pipe',
        `ui-pipe--${status}`,
        viewing && 'is-viewing',
        movable && 'is-movable',
        grabbed && 'is-grabbed',
        dragging && 'is-dragging',
        dropTarget && 'is-drop-target',
        className,
      )}
    >
      <span className="ui-pipe__drop" aria-hidden="true" />
      {status === 'working' && <span className="ui-pipe__filament" aria-hidden="true" />}
      {status === 'opening' && <span className="ui-pipe__portal" aria-hidden="true" />}
      {status === 'failed' && (
        <svg className="ui-pipe__crack" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
          <path pathLength={1} d="M40 0 L30 9 L33 15 L24 22 L27 29 L18 40" />
        </svg>
      )}

      <div className="ui-pipe__top">
        {movable && (
          <button
            type="button"
            className="ui-pipe__grip"
            aria-label={`Reorder ${node.displayName}`}
            aria-describedby={helpId}
            aria-pressed={grabbed}
            onKeyDown={onGripKeyDown}
          >
            <span aria-hidden="true">⠿</span>
          </button>
        )}
        {movable && (
          <span id={helpId} className="ui-pipe__sr">
            {REORDER_INSTRUCTIONS}
          </span>
        )}
        <span className="ui-pipe__kind" aria-hidden="true">
          {KIND_EMOJI[node.kind]}
        </span>
        <span className="ui-pipe__name">{node.displayName}</span>
        <span className="ui-pipe__status" data-status={status}>
          <span className="ui-pipe__sigil">
            <Icon name={cfg.icon} size={16} />
            {status === 'waitingForAgent' && <span className="ui-pipe__wisp" aria-hidden="true" />}
            {status === 'needsHuman' && <span className="ui-pipe__beacon" aria-hidden="true" />}
          </span>
          <span className="ui-pipe__label">{cfg.label}</span>
          {status === 'done' && <Icon name="check" size={14} className="ui-pipe__check" />}
        </span>
      </div>

      {node.detail && <div className="ui-pipe__detail">{node.detail}</div>}

      {(node.authenticated || node.accountExists) && (
        <div className="ui-pipe__tags">
          {node.authenticated && <span className="ui-pipe__tag ui-pipe__tag--auth">Signed in</span>}
          {node.accountExists && (
            <span className="ui-pipe__tag ui-pipe__tag--exists">Account exists</span>
          )}
        </div>
      )}

      <div className="ui-pipe__actions">
        {status === 'queued' ? (
          <Button size="sm" onClick={handlers.onStart} disabled={!online} title="Run this one next">
            Start next
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            icon="search"
            aria-expanded={viewing}
            onClick={handlers.onView}
          >
            {viewing ? 'Hide' : 'View'}
          </Button>
        )}
        {cfg.pausable &&
          (stopped ? (
            <Button variant="secondary" size="sm" onClick={handlers.onContinue} disabled={!online}>
              Continue
            </Button>
          ) : (
            <Button variant="ghost" size="sm" onClick={handlers.onStop} disabled={!online}>
              Stop
            </Button>
          ))}
        {status === 'needsHuman' && (
          <>
            <Button
              size="sm"
              icon="check"
              onClick={() => handlers.onResume?.('didItMyself')}
              title="I performed this step myself in the live view"
            >
              I did it
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon="agent"
              onClick={() => handlers.onResume?.('letAgentDecide')}
              title="I didn't do anything — you decide and continue"
            >
              You decide
            </Button>
          </>
        )}
      </div>

      {viewing && children && <div className="ui-pipe__view">{children}</div>}
    </Card>
  );
}
