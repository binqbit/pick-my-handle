import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  AgentToUi,
  MouseButton,
  NavigationCommand,
  NavigationState,
  SandboxInput,
  ServiceId,
} from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';
import { registerSandbox } from '../motion/sandboxPresence.js';

const MAX_URL_LENGTH = 2048;

/**
 * Normalize and validate Address_Field input. Text without a `scheme://` prefix
 * gets `https://`. Only http/https URLs of 1..2048 chars that parse are accepted.
 */
export function normalizeAndValidateUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; reason: string } {
  const text = raw.trim();
  if (text.length === 0) return { ok: false, reason: 'URL is empty' };
  if (text.length > MAX_URL_LENGTH) return { ok: false, reason: 'URL is too long' };
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  if (url.length > MAX_URL_LENGTH) return { ok: false, reason: 'URL is too long' };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: 'Invalid URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only http and https URLs are supported' };
  }
  return { ok: true, url };
}

/** Next Address_Field value: follow the live URL only while the user is not editing. */
export function nextAddressFieldValue(
  incomingUrl: string,
  editing: boolean,
  draft: string,
): string {
  return editing ? draft : incomingUrl;
}

/**
 * Back / Forward / Reload buttons and an address field for a Sandbox.
 * The field mirrors `state.url` only while the user is not editing it.
 * Invalid input shows an inline error, sends nothing, and keeps the user's text.
 */
export function NavigationBar({
  state,
  onCommand,
  error,
  inputRef,
}: {
  state: NavigationState | null;
  onCommand: (c: NavigationCommand) => void;
  error: string | null;
  /** Lets the parent focus/select the field (Ctrl/Cmd+L). */
  inputRef?: React.RefObject<HTMLInputElement>;
}) {
  const [draftValue, setDraftValue] = useState(state?.url ?? '');
  const [editing, setEditing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const incomingUrl = state?.url ?? '';

  useEffect(() => {
    setDraftValue((draft) => nextAddressFieldValue(incomingUrl, editing, draft));
  }, [incomingUrl, editing]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const result = normalizeAndValidateUrl(draftValue);
    if (!result.ok) {
      setLocalError(result.reason);
      return;
    }
    setLocalError(null);
    onCommand({ kind: 'goto', url: result.url });
  };

  const shownError = localError ?? error;

  return (
    <form className="pmh-sv-nav" onSubmit={submit}>
      <button
        type="button"
        className="pmh-btn ghost sm"
        title="Back"
        aria-label="Back"
        disabled={!state?.canGoBack}
        onClick={() => onCommand({ kind: 'back' })}
      >
        ←
      </button>
      <button
        type="button"
        className="pmh-btn ghost sm"
        title="Forward"
        aria-label="Forward"
        disabled={!state?.canGoForward}
        onClick={() => onCommand({ kind: 'forward' })}
      >
        →
      </button>
      <button
        type="button"
        className="pmh-btn ghost sm"
        title="Reload"
        aria-label="Reload"
        onClick={() => onCommand({ kind: 'reload' })}
      >
        {state?.loading ? '…' : '↻'}
      </button>
      <input
        ref={inputRef}
        className="pmh-sv-address"
        type="text"
        spellCheck={false}
        aria-label="Address"
        aria-invalid={shownError ? true : undefined}
        value={draftValue}
        onFocus={() => setEditing(true)}
        onBlur={() => setEditing(false)}
        onChange={(e) => {
          setDraftValue(e.target.value);
          setLocalError(null);
        }}
      />
      {shownError && (
        <span className="pmh-sv-nav-error" role="alert">
          {shownError}
        </span>
      )}
    </form>
  );
}

/** True once the agent socket has been online and is not online now. */
export function isConnectionLost(
  status: 'connecting' | 'online' | 'offline',
  everOnline: boolean,
): boolean {
  return everOnline && status !== 'online';
}

/** An undetermined form submission the user is asked to confirm. */
export interface SubmitPrompt {
  message: string;
  url?: string;
  frame?: string;
}

/** Status/error banners for a live view: connection, stream, input, restore, submit. */
export function SandboxNotices({
  connectionLost,
  streamInterrupted,
  inputError,
  restoreNotice,
  submitPrompt = null,
  onDismissInputError,
  onDismissRestore,
  onConfirmSubmit,
}: {
  connectionLost: boolean;
  streamInterrupted: string | null;
  inputError: string | null;
  restoreNotice: string | null;
  submitPrompt?: SubmitPrompt | null;
  onDismissInputError?: () => void;
  onDismissRestore?: () => void;
  onConfirmSubmit?: (outcome: 'accepted' | 'rejected') => void;
}) {
  if (!connectionLost && !streamInterrupted && !inputError && !restoreNotice && !submitPrompt)
    return null;
  return (
    <div className="pmh-sv-notices">
      {submitPrompt && (
        <div className="pmh-sv-notice" role="alert" data-kind="submit-unknown">
          <span className="pmh-sv-notice-text">
            {submitPrompt.message}
            {submitPrompt.url && (
              <span className="pmh-sv-notice-detail" title={submitPrompt.url}>
                {' '}
                Current page: {submitPrompt.url}
              </span>
            )}
          </span>
          {onConfirmSubmit && (
            <span className="pmh-sv-notice-actions">
              <button
                type="button"
                className="pmh-btn ghost sm"
                onClick={() => onConfirmSubmit('accepted')}
              >
                It went through
              </button>
              <button
                type="button"
                className="pmh-btn ghost sm"
                onClick={() => onConfirmSubmit('rejected')}
              >
                It didn't go through
              </button>
            </span>
          )}
        </div>
      )}
      {connectionLost && (
        <div className="pmh-sv-notice" role="alert" data-kind="connection-lost">
          <span className="pmh-sv-notice-text">
            Connection to the agent lost. Input is not being sent; reconnecting…
          </span>
        </div>
      )}
      {!connectionLost && streamInterrupted && (
        <div className="pmh-sv-notice" role="status" data-kind="stream-interrupted">
          <span className="pmh-sv-notice-text">{streamInterrupted}</span>
        </div>
      )}
      {inputError && (
        <div className="pmh-sv-notice" role="alert" data-kind="input-error">
          <span className="pmh-sv-notice-text">{inputError}</span>
          {onDismissInputError && (
            <span className="pmh-sv-notice-actions">
              <button
                type="button"
                className="pmh-btn ghost sm"
                onClick={onDismissInputError}
                aria-label="Dismiss"
              >
                ×
              </button>
            </span>
          )}
        </div>
      )}
      {restoreNotice && (
        <div className="pmh-sv-notice" role="status" data-kind="restored">
          <span className="pmh-sv-notice-text">{restoreNotice}</span>
          {onDismissRestore && (
            <span className="pmh-sv-notice-actions">
              <button
                type="button"
                className="pmh-btn ghost sm"
                onClick={onDismissRestore}
                aria-label="Dismiss"
              >
                ×
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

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
  const [navState, setNavState] = useState<NavigationState | null>(null);
  const [navError, setNavError] = useState<string | null>(null);
  const [controlMode, setControlMode] = useState<'agent' | 'manual'>('agent');
  /** Rejected input (e.g. paste over the length limit). */
  const [inputError, setInputError] = useState<string | null>(null);
  /** Frame stream stalled; cleared by the next frame. */
  const [streamInterrupted, setStreamInterrupted] = useState<string | null>(null);
  /** The Browser_Session was restarted from the profile (tabs may be lost). */
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);
  /** The last form submission's result is unknown; the agent waits for the user. */
  const [submitPrompt, setSubmitPrompt] = useState<SubmitPrompt | null>(null);
  const addressRef = useRef<HTMLInputElement>(null);

  // While mounted, page navigations skip view transitions (no snapshot over the live view).
  useEffect(() => registerSandbox(), []);

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type === 'screencastFrame' && e.service === service) {
        // A frame means we're live — flip connected even if the open-ack was
        // missed or raced. This prevents "connecting…" from spinning forever.
        connectedRef.current = true;
        setConnected(true);
        setError(null);
        setStreamInterrupted(null);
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
      if (e.type === 'navigationState' && e.state.service === service) {
        setNavState(e.state);
        setNavError(null);
      }
      if (e.type === 'navigationError' && e.service === service) {
        setNavError(e.reason);
      }
      if (
        e.type === 'controlState' &&
        (e.nodeId === service || e.nodeId === `service:${service}`)
      ) {
        setControlMode(e.mode);
      }
      if (e.type === 'sandboxInputError' && e.service === service) {
        setInputError(e.message);
      }
      if (e.type === 'sandboxStreamInterrupted' && e.service === service) {
        setStreamInterrupted(e.reason);
      }
      if (
        e.type === 'sandboxSessionRestored' &&
        (e.service === service || e.workspaceId === service)
      ) {
        setRestoreNotice(e.message);
      }
      if (e.type === 'submitOutcomeUnknown' && e.service === service) {
        setSubmitPrompt({
          message: e.message,
          ...(e.url ? { url: e.url } : {}),
          ...(e.frame ? { frame: e.frame } : {}),
        });
      }
      if (e.type === 'sandboxPageState' && e.service === service) {
        // Page state reported on Reconnect: show where the session is now.
        setNavState((prev) => (prev ? { ...prev, url: e.url } : prev));
        if (e.submitState !== 'undetermined') setSubmitPrompt(null);
        else setSubmitPrompt((p) => (p ? { ...p, url: e.url, frame: e.frame } : p));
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

  const { send, status } = useAgent(onEvent);
  // The provider flips to 'offline' on the socket's close event, so the
  // indicator shows as soon as the browser reports the drop (Req 5.9).
  const [everOnline, setEverOnline] = useState(status === 'online');
  const connectionLost = isConnectionLost(status, everOnline);

  // After the socket comes back, the agent has no screencast for this view on
  // the new connection: re-open it (Reconnect to the same Browser_Session).
  const wasOnline = useRef(status === 'online');
  useEffect(() => {
    if (status === 'online') setEverOnline(true);
    if (status === 'online' && !wasOnline.current && everOnline)
      send({ type: 'openSandboxView', service });
    wasOnline.current = status === 'online';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, service]);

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

  const navigate = (command: NavigationCommand) => send({ type: 'navigate', service, command });

  // Navigation shortcuts, captured before the canvas forwards keys to the page.
  const onShortcutCapture = (e: React.KeyboardEvent) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'ArrowLeft') {
        if (navState?.canGoBack) navigate({ kind: 'back' });
      } else if (navState?.canGoForward) {
        navigate({ kind: 'forward' });
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      e.stopPropagation();
      addressRef.current?.focus();
      addressRef.current?.select();
    }
  };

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
    <div
      className={`pmh-sandbox-view ${expanded ? 'expanded' : ''}`}
      ref={wrapRef}
      onKeyDownCapture={onShortcutCapture}
    >
      <div className="pmh-sv-bar">
        <span className="pmh-sv-dot" data-on={connected} />
        <span className="pmh-sv-title">
          🖥️ {service} — live session {connected ? '' : '(connecting…)'}
        </span>
        <span className="pmh-sv-hint">
          {controlMode === 'manual' ? 'Manual control' : 'Click & type to take control'}
        </span>
        <div className="pmh-sv-zoom">
          <button
            className="pmh-btn ghost sm"
            onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))}
            title="Zoom out"
          >
            −
          </button>
          <span className="pmh-sv-zlabel">{Math.round(zoom * 100)}%</span>
          <button
            className="pmh-btn ghost sm"
            onClick={() => setZoom((z) => Math.min(2, +(z + 0.1).toFixed(2)))}
            title="Zoom in"
          >
            +
          </button>
          <button className="pmh-btn ghost sm" onClick={() => setZoom(1)} title="Reset zoom">
            1:1
          </button>
        </div>
        {onStop &&
          onContinue &&
          (stopped ? (
            <button className="pmh-btn candy sm" onClick={onContinue} title="Resume the agent">
              ▶ Continue
            </button>
          ) : (
            <button className="pmh-btn ghost sm" onClick={onStop} title="Stop the agent">
              ⏸ Stop
            </button>
          ))}
        <button className="pmh-btn ghost sm" onClick={() => setExpanded((v) => !v)}>
          {expanded ? '🗕 Shrink' : '🗖 Expand'}
        </button>
        <button className="pmh-btn ghost sm" onClick={onClose}>
          Close
        </button>
      </div>
      <NavigationBar state={navState} onCommand={navigate} error={navError} inputRef={addressRef} />
      <SandboxNotices
        connectionLost={connectionLost}
        streamInterrupted={streamInterrupted}
        inputError={inputError}
        restoreNotice={restoreNotice}
        submitPrompt={submitPrompt}
        onDismissInputError={() => setInputError(null)}
        onDismissRestore={() => setRestoreNotice(null)}
        onConfirmSubmit={(outcome) => {
          send({ type: 'confirmSubmitOutcome', service, outcome });
          setSubmitPrompt(null);
        }}
      />
      <div className="pmh-sv-scroll">
        {!connected && (
          <div className="pmh-sv-loading">
            {error ? (
              <>
                <span style={{ fontSize: '1.6rem' }}>🕸️</span>
                <span>{error}</span>
                <button
                  className="pmh-btn ghost sm"
                  onClick={() => send({ type: 'openSandboxView', service })}
                >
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
  // not true OS fullscreen) with a dimmed backdrop. It is portalled to <body>:
  // the pipeline card it lives in is a stacking context (isolation) and, while it
  // needs the user, has a transform, which would trap the fixed overlay under the
  // sticky header/banner and clip it to the card.
  if (expanded) {
    return createPortal(
      <div className="pmh-sv-overlay" onClick={() => setExpanded(false)}>
        <div className="pmh-sv-overlay-inner" onClick={(e) => e.stopPropagation()}>
          {view}
        </div>
      </div>,
      document.body,
    );
  }
  return view;
}
