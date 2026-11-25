import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentToUi } from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';

interface ChatLine {
  id: string;
  from: 'user' | 'agent' | 'status';
  text: string;
  at: number;
}

/**
 * Debug chat sidebar — a two-way channel with the agent for extra context.
 *
 * The user can ask what the agent is doing or why a step is paused; the agent
 * replies using its live pipeline state. The agent also streams unprompted
 * STATUS notes here as it works (filling fields, pausing for a blocker), so the
 * sidebar doubles as a live activity log.
 */
export function ChatSidebar() {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [unread, setUnread] = useState(0);
  const reqRef = useRef('');
  const scrollRef = useRef<HTMLDivElement>(null);

  const push = useCallback((line: Omit<ChatLine, 'id'>) => {
    setLines((prev) => [...prev, { ...line, id: `${line.at}_${Math.random().toString(36).slice(2, 7)}` }]);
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
      if (!open) setUnread((n) => n + 1);
    },
    [open, push],
  );

  const { status, send } = useAgent(onEvent);

  // Autoscroll to the newest line.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [lines]);

  // Clear the unread badge when opened.
  useEffect(() => {
    if (open) setUnread(0);
  }, [open, lines.length]);

  const sendChat = () => {
    const text = draft.trim();
    if (!text) return;
    push({ from: 'user', text, at: Date.now() });
    setDraft('');
    if (status !== 'online') {
      push({ from: 'status', text: 'Agent is offline — start it to chat.', at: Date.now() });
      return;
    }
    const requestId = `chat_${Date.now()}`;
    reqRef.current = requestId;
    setPending(true);
    send({ type: 'agentChat', requestId, text });
  };

  return (
    <>
      <button
        className={`pmh-chat-fab ${open ? 'open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="Chat with the agent"
      >
        {open ? '✕' : '💬'}
        {!open && unread > 0 && <span className="pmh-chat-badge">{unread > 9 ? '9+' : unread}</span>}
      </button>

      <aside className={`pmh-chat ${open ? 'open' : ''}`}>
        <div className="pmh-chat-head">
          <span className="pmh-chat-title">🦇 Agent chat</span>
          <span className={`pmh-agent-dot ${status}`}>
            <span className="dot" /> {status}
          </span>
        </div>

        <div className="pmh-chat-body" ref={scrollRef}>
          {lines.length === 0 && (
            <p className="pmh-chat-empty">
              Ask the agent what it's doing, why a step is paused, or give it a hint. It also
              posts live status here as it works.
            </p>
          )}
          {lines.map((l) => (
            <div key={l.id} className={`pmh-chat-line ${l.from}`}>
              {l.from === 'status' ? (
                <span className="pmh-chat-status">{l.text}</span>
              ) : (
                <div className="pmh-chat-bubble">{l.text}</div>
              )}
            </div>
          ))}
          {pending && (
            <div className="pmh-chat-line agent">
              <div className="pmh-chat-bubble typing">…</div>
            </div>
          )}
        </div>

        <div className="pmh-chat-input">
          <input
            className="pmh-input"
            value={draft}
            placeholder="Ask the agent…"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && sendChat()}
          />
          <button className="pmh-btn sm" onClick={sendChat} disabled={!draft.trim()}>
            Send
          </button>
        </div>
      </aside>
    </>
  );
}
