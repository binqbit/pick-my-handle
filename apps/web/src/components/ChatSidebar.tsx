import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentToUi } from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';

interface ChatLine {
  id: string;
  from: 'user' | 'agent' | 'status';
  text: string;
  at: number;
}

/** Quick prompts the user can tap instead of typing. */
const QUICK_ASKS = [
  'What are you doing right now?',
  'Why did you stop?',
  'What do you need from me?',
];

/**
 * Agent chat sidebar — a two-way channel with the agent for extra context.
 *
 * The user can ask what the agent is doing or why a step is paused; the agent
 * replies using its live pipeline state. The agent also streams unprompted
 * STATUS milestones here as it works, so the sidebar doubles as a live log.
 */
export function ChatSidebar() {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [unread, setUnread] = useState(0);
  const reqRef = useRef('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const push = useCallback((line: Omit<ChatLine, 'id'>) => {
    setLines((prev) => [
      ...prev,
      { ...line, id: `${line.at}_${Math.random().toString(36).slice(2, 7)}` },
    ]);
  }, []);

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type !== 'agentMessage') return;
      if (e.role === 'reply' && e.requestId === reqRef.current) {
        setPending(false);
        push({ from: 'agent', text: e.text, at: e.at });
      } else if (e.role === 'status') {
        push({ from: 'status', text: e.text, at: e.at });
      }
    },
    [push],
  );

  const { status, send } = useAgent(onEvent);

  // Count unread while closed.
  useEffect(() => {
    if (!open && lines.length > 0) setUnread((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines.length]);

  // Autoscroll to newest.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [lines, pending]);

  // Clear unread + focus when opened.
  useEffect(() => {
    if (!open) return;
    setUnread(0);
    const timer = setTimeout(() => inputRef.current?.focus(), 240);
    return () => clearTimeout(timer);
  }, [open]);

  const ask = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    push({ from: 'user', text: trimmed, at: Date.now() });
    setDraft('');
    if (status !== 'online') {
      push({ from: 'status', text: 'Agent is offline — start it to chat.', at: Date.now() });
      return;
    }
    const requestId = `chat_${Date.now()}`;
    reqRef.current = requestId;
    setPending(true);
    send({ type: 'agentChat', requestId, text: trimmed });
  };

  const hasConversation = lines.some((l) => l.from !== 'status');

  return (
    <>
      <button
        className={`pmh-chat-fab ${open ? 'open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title={open ? 'Close agent chat' : 'Chat with the agent'}
        aria-label="Toggle agent chat"
      >
        <span className="fab-icon">{open ? '✕' : '🦇'}</span>
        {!open && unread > 0 && (
          <span className="pmh-chat-badge">{unread > 9 ? '9+' : unread}</span>
        )}
      </button>

      <div className={`pmh-chat-scrim ${open ? 'show' : ''}`} onClick={() => setOpen(false)} />

      <aside className={`pmh-chat ${open ? 'open' : ''}`} role="dialog" aria-label="Agent chat">
        <header className="pmh-chat-head">
          <span className="pmh-chat-avatar">🦇</span>
          <div className="pmh-chat-heading">
            <span className="pmh-chat-title">Agent chat</span>
            <span className={`pmh-chat-presence ${status}`}>
              <span className="dot" />
              {status === 'online'
                ? 'online · ready to help'
                : status === 'connecting'
                  ? 'connecting…'
                  : 'offline'}
            </span>
          </div>
          <button className="pmh-chat-x" onClick={() => setOpen(false)} aria-label="Close">
            ✕
          </button>
        </header>

        <div className="pmh-chat-body" ref={scrollRef}>
          {lines.length === 0 && (
            <div className="pmh-chat-welcome">
              <div className="pmh-chat-welcome-icon">👋</div>
              <h4>Talk to your agent</h4>
              <p>
                Ask what it's doing, why a step paused, or drop a hint. It also posts live status
                here as it works.
              </p>
            </div>
          )}

          {lines.map((l, i) => {
            if (l.from === 'status') {
              return (
                <div key={l.id} className="pmh-chat-status">
                  <span className="pmh-chat-status-rail" />
                  <span className="pmh-chat-status-text">{l.text}</span>
                  <span className="pmh-chat-status-time">{formatTime(l.at)}</span>
                </div>
              );
            }
            const prev = lines[i - 1];
            const grouped = prev && prev.from === l.from;
            return (
              <div key={l.id} className={`pmh-chat-row ${l.from} ${grouped ? 'grouped' : ''}`}>
                {l.from === 'agent' && !grouped && <span className="pmh-chat-row-avatar">🦇</span>}
                <div className="pmh-chat-bubble">
                  {l.text}
                  <span className="pmh-chat-time">{formatTime(l.at)}</span>
                </div>
              </div>
            );
          })}

          {pending && (
            <div className="pmh-chat-row agent">
              <span className="pmh-chat-row-avatar">🦇</span>
              <div className="pmh-chat-bubble typing">
                <span className="d" />
                <span className="d" />
                <span className="d" />
              </div>
            </div>
          )}
        </div>

        {!hasConversation && (
          <div className="pmh-chat-quick">
            {QUICK_ASKS.map((q) => (
              <button
                key={q}
                className="pmh-chat-chip"
                onClick={() => ask(q)}
                disabled={status !== 'online'}
              >
                {q}
              </button>
            ))}
          </div>
        )}

        <div className="pmh-chat-input">
          <input
            ref={inputRef}
            className="pmh-chat-field"
            value={draft}
            placeholder="Ask the agent…"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && ask(draft)}
          />
          <button
            className="pmh-chat-send"
            onClick={() => ask(draft)}
            disabled={!draft.trim()}
            aria-label="Send"
            title="Send"
          >
            ➤
          </button>
        </div>
      </aside>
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
