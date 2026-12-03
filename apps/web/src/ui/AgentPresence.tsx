import { useId } from 'react';
import type { AgentStatus } from '../agent/AgentProvider';
import { cx } from './cx';
import { Popover } from './Popover';
import './AgentPresence.css';

export interface AgentPresenceProps {
  status: AgentStatus;
  className?: string;
}

/** Visible text for each status. The orb shape also differs per status, so colour is never the only cue. */
export const AGENT_STATUS_LABEL: Readonly<Record<AgentStatus, string>> = {
  online: 'Agent online',
  connecting: 'Agent connecting',
  offline: 'Agent offline',
};

export const AGENT_START_COMMAND = 'pnpm dev:agent';

function Orb() {
  return (
    <span className="ui-presence__orb" aria-hidden="true">
      <span className="ui-presence__halo" />
      <span className="ui-presence__ring" />
      <span className="ui-presence__core" />
    </span>
  );
}

/**
 * Agent status as a wisp orb plus a text label.
 *
 * - `online`: teal-violet wisp with a slow breathing halo.
 * - `connecting`: rotating dashed ring around a dim core.
 * - `offline`: dim ember. The pill is a button that opens a popover with the
 *   command that starts the local agent.
 *
 * The loops stop under reduced motion (CSS), leaving the static orb and label.
 */
export function AgentPresence({ status, className }: AgentPresenceProps) {
  const headingId = useId();
  const label = AGENT_STATUS_LABEL[status];

  if (status !== 'offline') {
    return (
      <span className={cx('ui-presence', className)} data-status={status}>
        <Orb />
        <span className="ui-presence__label">{label}</span>
      </span>
    );
  }

  return (
    <Popover
      placement="bottom-end"
      labelledBy={headingId}
      className={className}
      panelClassName="ui-presence__pop"
      trigger={
        <button type="button" className="ui-presence ui-presence--button" data-status={status}>
          <Orb />
          <span className="ui-presence__label">{label}</span>
          <span className="ui-presence__wake">Wake</span>
        </button>
      }
    >
      <p id={headingId} className="ui-presence__pop-title">
        The agent is asleep
      </p>
      <p className="ui-presence__pop-text">Start the local agent in a terminal at the repo root:</p>
      <code className="ui-presence__cmd">{AGENT_START_COMMAND}</code>
      <p className="ui-presence__pop-text ui-presence__pop-note">
        This page reconnects on its own once the agent is running.
      </p>
    </Popover>
  );
}
