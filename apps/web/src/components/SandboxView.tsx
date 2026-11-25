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
export function SandboxView({ service, onClose }: { service: ServiceId; onClose: () => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const frameSize = useRef<{ w: number; h: number }>({ w: 1280, h: 800 });
  const dragging = useRef(false);
  const [connected, setConnected] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fs, setFs] = useState(false);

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
          canvas.getContext('2d')?.drawImage(img, 0, 0, e.width, e.height);
        };
        img.src = `data:image/jpeg;base64,${e.data}`;
      }
      if (e.type === 'sandboxViewOpened' && e.service === service) setConnected(e.ok);
    },
    [service],
  );

  const { send } = useAgent(onEvent);

  useEffect(() => {
    send({ type: 'openSandboxView', service });
    return () => send({ type: 'closeSandboxView', service });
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

  const toggleFs = () => {
    const el = wrapRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      void el.requestFullscreen?.().then(() => setFs(true)).catch(() => undefined);
    } else {
      void document.exitFullscreen?.().then(() => setFs(false)).catch(() => undefined);
    }
  };
  useEffect(() => {
    const onFsChange = () => setFs(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  return (
    <div className={`pmh-sandbox-view ${fs ? 'fs' : ''}`} ref={wrapRef}>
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
        <button className="pmh-btn ghost sm" onClick={toggleFs}>{fs ? '🡼 Exit' : '⛶ Fullscreen'}</button>
        <button className="pmh-btn ghost sm" onClick={onClose}>Close</button>
      </div>
      <div className="pmh-sv-scroll">
        <canvas
          ref={canvasRef}
          className="pmh-sv-canvas"
          style={{ width: `${zoom * 100}%` }}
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
}
