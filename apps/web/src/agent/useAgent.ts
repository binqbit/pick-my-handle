import { useEffect, useRef, useState, useCallback } from 'react';
import type { AgentToUi, UiToAgent } from '@pmh/core';

export type AgentStatus = 'connecting' | 'online' | 'offline';

const AGENT_URL = (import.meta.env.VITE_AGENT_URL as string | undefined) ?? 'ws://127.0.0.1:6767';

/**
 * Connects to the local Node agent over the loopback control channel and
 * exposes a typed send + an event subscription. Auto-reconnects on drop.
 */
export function useAgent(onEvent?: (event: AgentToUi) => void) {
  const [status, setStatus] = useState<AgentStatus>('connecting');
  const socketRef = useRef<WebSocket | null>(null);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  /** Messages sent before the socket is OPEN are queued and flushed on open. */
  const outboxRef = useRef<UiToAgent[]>([]);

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
        // Flush anything queued while connecting.
        const pending = outboxRef.current;
        outboxRef.current = [];
        for (const msg of pending) socket.send(JSON.stringify(msg));
      };
      socket.onmessage = (ev) => {
        try {
          onEventRef.current?.(JSON.parse(ev.data as string) as AgentToUi);
        } catch {
          /* ignore malformed */
        }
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
    if (s && s.readyState === WebSocket.OPEN) {
      s.send(JSON.stringify(msg));
    } else {
      // Not open yet (or reconnecting): queue and flush on open.
      outboxRef.current.push(msg);
    }
  }, []);

  return { status, send };
}
