import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AgentToUi, UiToAgent } from '@pmh/core';

export type AgentStatus = 'connecting' | 'online' | 'offline';

const AGENT_URL = (import.meta.env.VITE_AGENT_URL as string | undefined) ?? 'ws://127.0.0.1:6767';

type Listener = (event: AgentToUi) => void;

interface AgentContextValue {
  status: AgentStatus;
  send: (msg: UiToAgent) => void;
  /** Subscribe to every agent event; returns an unsubscribe fn. */
  subscribe: (fn: Listener) => () => void;
}

const AgentContext = createContext<AgentContextValue | null>(null);

/** Whether a message may wait in the outbox until the socket (re)opens. */
export function shouldQueueWhileOffline(msg: UiToAgent): boolean {
  return msg.type !== 'sandboxInput';
}

/**
 * Owns a SINGLE shared WebSocket to the local agent and fans every event out to
 * all subscribers. One connection means the debug chat and the Register page
 * see the same stream (pipeline status notes, chat replies, etc.). Auto-reconnects.
 */
export function AgentProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AgentStatus>('connecting');
  const socketRef = useRef<WebSocket | null>(null);
  const listeners = useRef<Set<Listener>>(new Set());
  const outbox = useRef<UiToAgent[]>([]);

  useEffect(() => {
    let closedByUs = false;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      setStatus('connecting');
      let socket: WebSocket;
      try {
        socket = new WebSocket(AGENT_URL);
      } catch {
        setStatus('offline');
        retry = setTimeout(connect, 2500);
        return;
      }
      socketRef.current = socket;

      socket.onopen = () => {
        setStatus('online');
        const pending = outbox.current;
        outbox.current = [];
        for (const msg of pending) socket.send(JSON.stringify(msg));
      };
      socket.onmessage = (ev) => {
        let parsed: AgentToUi;
        try {
          parsed = JSON.parse(ev.data as string) as AgentToUi;
        } catch {
          return;
        }
        for (const fn of listeners.current) fn(parsed);
      };
      socket.onclose = () => {
        setStatus('offline');
        if (!closedByUs) retry = setTimeout(connect, 2500);
      };
      socket.onerror = () => socket.close();
    };

    connect();
    return () => {
      closedByUs = true;
      if (retry) clearTimeout(retry);
      socketRef.current?.close();
    };
  }, []);

  const send = useCallback((msg: UiToAgent) => {
    const s = socketRef.current;
    if (s && s.readyState === WebSocket.OPEN) s.send(JSON.stringify(msg));
    // Live input is never queued: events that could not be sent are discarded
    // and not replayed after the connection is re-established (Req 5.9).
    else if (shouldQueueWhileOffline(msg)) outbox.current.push(msg);
  }, []);

  const subscribe = useCallback((fn: Listener) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  return (
    <AgentContext.Provider value={{ status, send, subscribe }}>{children}</AgentContext.Provider>
  );
}

/**
 * Hook over the shared agent connection. Optionally pass an event handler to
 * receive every agent event; it's kept current across renders.
 */
export function useAgent(onEvent?: Listener): {
  status: AgentStatus;
  send: (msg: UiToAgent) => void;
} {
  const ctx = useContext(AgentContext);
  if (!ctx) throw new Error('useAgent must be used within AgentProvider');

  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!onEvent) return;
    const unsub = ctx.subscribe((e) => onEventRef.current?.(e));
    return unsub;
    // ctx.subscribe is stable; we intentionally subscribe once per consumer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { status: ctx.status, send: ctx.send };
}
