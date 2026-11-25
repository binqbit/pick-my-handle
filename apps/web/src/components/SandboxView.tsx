import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentToUi, MouseButton, SandboxInput, ServiceId } from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';

/**
 * Live view of a backend (headless) sandbox session, embedded in the app.
 *
 * Paints JPEG frames to a <canvas> and proxies full input back into the session:
 * drag-selection (mousedown/move/up), single/double click, scroll, printable
 * text, and editing/navigation keys (Backspace, Delete, arrows, Enter, Tab) with
 * modifiers (Ctrl/Cmd+A/C/V/X/Z). Supports zoom and fullscreen.
 */
export function SandboxView({
  service,
  onClose,
  stopped,
  onStop,
  onContinue,
}: {
  service: ServiceId;
  onClose: () => void;
  /** Agent run controls, shown inside the live-view bar when provided. */
  stopped?: boolean;
  onStop?: () => void;
  onContinue?: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const frameSize = useRef<{ w: number; h: number }>({ w: 1280, h: 800 });
  const dragging = useRef(false);
  const [connected, setConnected] = useState(false);
  const connectedRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  /** In-page expanded mode: a large centered overlay (not OS fullscreen). */
  const [expanded, setExpanded] = useState(false);

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type === 'screencastFrame' && e.service === service) {
        // A frame means we're live — flip connected even if the open-ack was
        // missed or raced. This prevents "connecting…" from spinning forever.
        connectedRef.current = true;
        setConnected(true);
        setError(null);
        frameSize.current = { w: e.width, h: e.height };
        const canvas = canvasRef.current;
        if (!canvas) return;
        const img = imgRef.current ?? new Image();
        imgRef.current = img;
        img.onload = () => {
          if (canvas.width !== e.width) canvas.width = e.width;
          if (canvas.height !== e.height) canvas.height = e.height;
          canvas.getContext('2d')?.drawImage(img, 0, 0, e.width, e.height);
        };
        img.src = `data:image/jpeg;base64,${e.data}`;
      }
      if (e.type === 'sandboxViewOpened' && e.service === service) {
        if (e.ok) {
          connectedRef.current = true;
          setConnected(true);
          setError(null);
        } else {
          setError(e.reason ?? 'could not open the live session');
        }
      }
    },
    [service],
  );

  const { send } = useAgent(onEvent);

  // Open the view, and RETRY if nothing arrives (the session may still be
  // opening, or an open request raced the agent). Stops retrying once a frame
  // or ack flips `connected`.
  useEffect(() => {
    let tries = 0;
    const open = () => send({ type: 'openSandboxView', service });
    open();
    const retry = setInterval(() => {
      tries += 1;
      if (connectedRef.current || tries > 6) {
        clearInterval(retry);
        return;
      }
      open();
    }, 2500);
    return () => {
      clearInterval(retry);
      send({ type: 'closeSandboxView', service });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service]);

  const input = (ev: SandboxInput) => send({ type: 'sandboxInput', service, input: ev });

  /** Map a DOM pointer event to frame device pixels. */
  const toFrame = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * frameSize.current.w;
    const y = ((e.clientY - rect.top) / rect.height) * frameSize.current.h;
    return { x: Math.round(x), y: Math.round(y) };
  };

  const cdpButton = (b: number): MouseButton => (b === 2 ? 'right' : b === 1 ? 'middle' : 'left');

  // Drag selection: press → move (with buttons=1) → release.
  const onMouseDown = (e: React.MouseEvent) => {
    canvasRef.current?.focus();
    dragging.current = true;
    const { x, y } = toFrame(e);
    input({ kind: 'mousedown', x, y, button: cdpButton(e.button), clickCount: e.detail || 1 });
  };
  const onMouseMove = (e: React.MouseEvent) => {
    if (!dragging.current) return;
    const { x, y } = toFrame(e);
    input({ kind: 'mousemove', x, y, buttons: 1 });
  };
  const onMouseUp = (e: React.MouseEvent) => {
    dragging.current = false;
    const { x, y } = toFrame(e);
    input({ kind: 'mouseup', x, y, button: cdpButton(e.button), clickCount: e.detail || 1 });
  };
  const onWheel = (e: React.WheelEvent) => {
    const { x, y } = toFrame(e);
    input({ kind: 'scroll', x, y, deltaY: e.deltaY, deltaX: e.deltaX });
  };

  // CDP modifier bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8.
  const mods = (e: React.KeyboardEvent): number =>
    (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.preventDefault();
    const m = mods(e);
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (printable) input({ kind: 'text', text: e.key });
    else input({ kind: 'key', key: e.key, modifiers: m });
  };

  // Close expanded mode on Escape (when not focused in the canvas).
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && document.activeElement !== canvasRef.current) setExpanded(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [expanded]);

  const view = (
    <div className={`pmh-sandbox-view ${expanded ? 'expanded' : ''}`} ref={wrapRef}>
      <div className="pmh-sv-bar">
        <span className="pmh-sv-dot" data-on={connected} />
        <span className="pmh-sv-title">🖥️ {service} — live session {connected ? '' : '(connecting…)'}</span>
        <span className="pmh-sv-hint">Click & type to take control</span>
        <div className="pmh-sv-zoom">
          <button className="pmh-btn ghost sm" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))} title="Zoom out">−</button>
          <span className="pmh-sv-zlabel">{Math.round(zoom * 100)}%</span>
          <button className="pmh-btn ghost sm" onClick={() => setZoom((z) => Math.min(2, +(z + 0.1).toFixed(2)))} title="Zoom in">+</button>
          <button className="pmh-btn ghost sm" onClick={() => setZoom(1)} title="Reset zoom">1:1</button>
        </div>
        {onStop && onContinue && (
          stopped ? (
            <button className="pmh-btn candy sm" onClick={onContinue} title="Resume the agent">▶ Continue</button>
          ) : (
            <button className="pmh-btn ghost sm" onClick={onStop} title="Stop the agent">⏸ Stop</button>
          )
        )}
        <button className="pmh-btn ghost sm" onClick={() => setExpanded((v) => !v)}>
          {expanded ? '🗕 Shrink' : '🗖 Expand'}
        </button>
        <button className="pmh-btn ghost sm" onClick={onClose}>Close</button>
      </div>
      <div className="pmh-sv-scroll">
        {!connected && (
          <div className="pmh-sv-loading">
            {error ? (
              <>
                <span style={{ fontSize: '1.6rem' }}>🕸️</span>
                <span>{error}</span>
                <button className="pmh-btn ghost sm" onClick={() => send({ type: 'openSandboxView', service })}>
                  ↻ Retry
                </button>
              </>
            ) : (
              <>
                <span className="pmh-sv-spinner" aria-hidden />
                <span>Connecting to the live session…</span>
              </>
            )}
          </div>
        )}
        <canvas
          ref={canvasRef}
          className="pmh-sv-canvas"
          style={{ width: `${zoom * 100}%`, visibility: connected ? 'visible' : 'hidden' }}
          tabIndex={0}
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onMouseUp={onMouseUp}
          onMouseLeave={() => (dragging.current = false)}
          onContextMenu={(e) => e.preventDefault()}
          onWheel={onWheel}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );

  // Expanded mode renders the view inside a centered overlay (~most of the page,
  // not true OS fullscreen) with a dimmed backdrop.
  if (expanded) {
    return (
      <div className="pmh-sv-overlay" onClick={() => setExpanded(false)}>
        <div className="pmh-sv-overlay-inner" onClick={(e) => e.stopPropagation()}>
          {view}
        </div>
      </div>
    );
  }
  return view;
}
