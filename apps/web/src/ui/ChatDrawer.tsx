import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentToUi } from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';
import { useMotion } from '../motion/MotionProvider.js';
import { Presence } from '../motion/primitives/Presence.js';
import { Typewriter } from '../motion/primitives/Typewriter.js';
import { Button } from './Button';
import { Input } from './Field';
import { Icon } from './icons';
import { cx } from './cx';
import './ChatDrawer.css';

interface ChatLine {
  id: string;
  from: 'user' | 'agent' | 'status';
  text: string;
  at: number;
}

/** Quick prompts the user can tap instead of typing. */
export const QUICK_ASKS = [
  'What are you doing right now?',
  'Why did you stop?',
  'What do you need from me?',
];

/** Delay before the input takes focus on open, so the slide-in can start first. */
const FOCUS_DELAY_MS = 240;

/**
 * Agent chat drawer: a two-way channel with the agent for extra context.
 *
 * The user can ask what the agent is doing or why a step is paused; the agent
 * replies using its live pipeline state and also streams unprompted status
 * milestones, so the drawer doubles as a live log.
 *
 * The drawer is non-modal: it is a `complementary` landmark, focus is never
 * trapped, the page stays usable, and `Esc` closes it and returns focus to the
 * floating wisp launcher. While closed, agent messages raise an unread badge.
 */
export function ChatDrawer() {
  const { reduced } = useMotion();
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [unread, setUnread] = useState(0);
  // Id of the newest agent reply that arrived while open; only it types out.
  const [typingId, setTypingId] = useState<string | null>(null);
  const reqRef = useRef('');
  const openRef = useRef(open);
  openRef.current = open;
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const drawerId = useId();
  const titleId = `${drawerId}-title`;

  const push = useCallback((line: Omit<ChatLine, 'id'>): string => {
    const id = `${line.at}_${Math.random().toString(36).slice(2, 7)}`;
    setLines((prev) => [...prev, { ...line, id }]);
    return id;
  }, []);

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type !== 'agentMessage') return;
      if (e.role === 'reply' && e.requestId === reqRef.current) {
        setPending(false);
        const id = push({ from: 'agent', text: e.text, at: e.at });
        if (openRef.current) setTypingId(id);
        else setUnread((n) => n + 1);
      } else if (e.role === 'status') {
        push({ from: 'status', text: e.text, at: e.at });
        if (!openRef.current) setUnread((n) => n + 1);
      }
    },
    [push],
  );

  const { status, send } = useAgent(onEvent);

  // Autoscroll to newest.
  useEffect(() => {
    const el = scrollRef.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
  }, [lines, pending, open, reduced]);

  // Clear unread + focus the input when opened; history renders plainly after a close.
  useEffect(() => {
    if (!open) {
      setTypingId(null);
      return;
    }
    setUnread(0);
    // Only move focus if the user hasn't already moved it somewhere else.
    const t = window.setTimeout(() => {
      const active = document.activeElement;
      if (active === null || active === document.body || active === launcherRef.current)
        inputRef.current?.focus();
    }, FOCUS_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [open]);

  const close = useCallback(() => {
    setOpen(false);
    launcherRef.current?.focus();
  }, []);

  const onDrawerKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };

  const ask = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    push({ from: 'user', text: trimmed, at: Date.now() });
    setDraft('');
    if (status !== 'online') {
      push({ from: 'status', text: 'Agent is offline. Start it to chat.', at: Date.now() });
      return;
    }
    const requestId = `chat_${Date.now()}`;
    reqRef.current = requestId;
    setPending(true);
    send({ type: 'agentChat', requestId, text: trimmed });
  };

  const hasConversation = lines.some((l) => l.from !== 'status');
  const unreadLabel = unread > 9 ? '9+' : String(unread);
  const presence =
    status === 'online'
      ? 'online, ready to help'
      : status === 'connecting'
        ? 'connecting…'
        : 'offline';

  return (
    <>
      <button
        ref={launcherRef}
        type="button"
        className={cx('ui-chat-launcher', open && 'is-open')}
        onClick={() => (open ? close() : setOpen(true))}
        aria-expanded={open}
        aria-controls={drawerId}
        aria-label={!open && unread > 0 ? `Agent chat, ${unread} unread` : 'Agent chat'}
        title={open ? 'Close agent chat' : 'Chat with the agent'}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) close();
        }}
      >
        <Icon name="agent" size={26} className="ui-chat-launcher__wisp" />
        {!open && unread > 0 && (
          <span
            key={unread}
            className="ui-chat-launcher__badge"
            data-testid="chat-unread"
            aria-hidden="true"
          >
            {unreadLabel}
          </span>
        )}
      </button>

      <Presence
        show={open}
        as="aside"
        id={drawerId}
        aria-labelledby={titleId}
        className={cx('ui-chat', reduced && 'is-static')}
        onKeyDown={onDrawerKeyDown}
      >
        <header className="ui-chat__head">
          <span className="ui-chat__avatar" aria-hidden="true">
            <Icon name="agent" size={22} />
          </span>
          <div className="ui-chat__heading">
            <h2 className="ui-chat__title" id={titleId}>
              Agent chat
            </h2>
            <span className="ui-chat__presence" data-status={status}>
              <span className="ui-chat__dot" aria-hidden="true" />
              {presence}
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="ui-chat__close"
            onClick={close}
            aria-label="Close agent chat"
          >
            <span aria-hidden="true">✕</span>
          </Button>
        </header>

        <div
          className="ui-chat__body"
          ref={scrollRef}
          role="log"
          aria-live="polite"
          aria-label="Agent messages"
        >
          {lines.length === 0 && (
            <div className="ui-chat__welcome">
              <Icon name="lantern" size={28} className="ui-chat__welcome-icon" />
              <h3>Talk to your agent</h3>
              <p>
                Ask what it's doing, why a step paused, or drop a hint. It also posts live status
                here as it works.
              </p>
            </div>
          )}

          {lines.map((l, i) => {
            if (l.from === 'status') {
              return (
                <div key={l.id} className="ui-chat__status">
                  <span className="ui-chat__status-rail" aria-hidden="true" />
                  <span className="ui-chat__status-text">{l.text}</span>
                  <time className="ui-chat__time" dateTime={isoTime(l.at)}>
                    {formatTime(l.at)}
                  </time>
                </div>
              );
            }
            const prev = lines[i - 1];
            const grouped = prev !== undefined && prev.from === l.from;
            return (
              <div
                key={l.id}
                className={cx('ui-chat__row', grouped && 'is-grouped')}
                data-from={l.from}
              >
                {l.from === 'agent' && !grouped && (
                  <span className="ui-chat__row-avatar" aria-hidden="true">
                    <Icon name="agent" size={16} />
                  </span>
                )}
                <div className="ui-chat__bubble">
                  {l.from === 'agent' && l.id === typingId ? (
                    <Typewriter text={l.text} className="ui-chat__typed" />
                  ) : (
                    <span>{l.text}</span>
                  )}
                  <time className="ui-chat__time" dateTime={isoTime(l.at)}>
                    {formatTime(l.at)}
                  </time>
                </div>
              </div>
            );
          })}

          {pending && (
            <div className="ui-chat__row" data-from="agent">
              <span className="ui-chat__row-avatar" aria-hidden="true">
                <Icon name="agent" size={16} />
              </span>
              <div
                className="ui-chat__bubble ui-chat__bubble--typing"
                aria-label="Agent is typing"
                role="img"
              >
                <span className="ui-chat__d" />
                <span className="ui-chat__d" />
                <span className="ui-chat__d" />
              </div>
            </div>
          )}
        </div>

        {!hasConversation && (
          <div className="ui-chat__quick">
            {QUICK_ASKS.map((q) => (
              <Button
                key={q}
                variant="secondary"
                size="sm"
                onClick={() => ask(q)}
                disabled={status !== 'online'}
              >
                {q}
              </Button>
            ))}
          </div>
        )}

        <div className="ui-chat__compose">
          <Input
            ref={inputRef}
            label="Ask the agent"
            wrapperClassName="ui-chat__field"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') ask(draft);
            }}
          />
          <Button variant="primary" size="sm" onClick={() => ask(draft)} disabled={!draft.trim()}>
            Send
          </Button>
        </div>
      </Presence>
    </>
  );
}

/** Short HH:MM local time for a message. */
function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

/** ISO timestamp for `<time dateTime>`, or undefined for an invalid time. */
function isoTime(ts: number): string | undefined {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
