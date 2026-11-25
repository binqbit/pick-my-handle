import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentToUi, SandboxInput, ServiceId } from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';

/**
 * Live view of a backend (headless) sandbox session, embedded in the app.
 *
 * Receives JPEG frames over the control channel and paints them to a <canvas>.
 * Mouse/keyboard events on the canvas are normalized to the frame's device
 * pixels and proxied back into the session (manual control) — so the user
 * drives the agent's browser from inside the app, with NO separate OS window.
 */
export function SandboxView({ service, onClose }: { service: ServiceId; onClose: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const frameSize = useRef<{ w: number; h: number }>({ w: 1280, h: 800 });
  const [connected, setConnected] = useState(false);

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type === 'screencastFrame' && e.service === service) {
        frameSize.current = { w: e.width, h: e.height };
        const canvas = canvasRef.current;
        if (!canvas) return;
        const img = imgRef.current ?? new Image();
        imgRef.current = img;
        img.onload = () => {
          if (canvas.width !== e.width) canvas.width = e.width;
          if (canvas.height !== e.height) canvas.height = e.height;
          const ctx = canvas.getContext('2d');
          ctx?.drawImage(img, 0, 0, e.width, e.height);
        };
        img.src = `data:image/jpeg;base64,${e.data}`;
      }
      if (e.type === 'sandboxViewOpened' && e.service === service) {
        setConnected(e.ok);
      }
    },
    [service],
  );

  const { send } = useAgent(onEvent);

  useEffect(() => {
    send({ type: 'openSandboxView', service });
    return () => send({ type: 'closeSandboxView', service });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service]);

  /** Map a DOM pointer event to frame device pixels. */
  const toFrameCoords = (e: React.MouseEvent): { x: number; y: number } => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * frameSize.current.w;
    const y = ((e.clientY - rect.top) / rect.height) * frameSize.current.h;
    return { x: Math.round(x), y: Math.round(y) };
  };

  const input = (ev: SandboxInput) => send({ type: 'sandboxInput', service, input: ev });

  const onClick = (e: React.MouseEvent) => {
    const { x, y } = toFrameCoords(e);
    input({ kind: 'click', x, y });
  };
  const onWheel = (e: React.WheelEvent) => {
    const { x, y } = toFrameCoords(e as unknown as React.MouseEvent);
    input({ kind: 'scroll', x, y, deltaY: e.deltaY });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    e.preventDefault();
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) input({ kind: 'text', text: e.key });
    else input({ kind: 'key', key: e.key });
  };

  return (
    <div className="pmh-sandbox-view">
      <div className="pmh-sv-bar">
        <span className="pmh-sv-dot" data-on={connected} />
        <span className="pmh-sv-title">🖥️ {service} — live session {connected ? '' : '(connecting…)'}</span>
        <span className="pmh-sv-hint">Click & type to take control</span>
        <button className="pmh-btn ghost sm" onClick={onClose}>Close</button>
      </div>
      <canvas
        ref={canvasRef}
        className="pmh-sv-canvas"
        tabIndex={0}
        onClick={onClick}
        onWheel={onWheel}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}
