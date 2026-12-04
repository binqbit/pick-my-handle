import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Presence } from '../motion/primitives/Presence';
import { cx } from './cx';
import { Icon, type SigilId } from './icons';
import './Toast.css';

export type ToastKind = 'info' | 'success' | 'error';

export interface ToastOptions {
  kind?: ToastKind;
  /** Optional bold first line. */
  title?: string;
  message: ReactNode;
  /** Auto-dismiss delay. Defaults to 6000 ms. */
  durationMs?: number;
}

interface ToastItem extends Required<Pick<ToastOptions, 'kind' | 'durationMs'>> {
  id: number;
  title?: string;
  message: ReactNode;
  leaving: boolean;
}

export interface ToastApi {
  /** Shows a toast and returns its id. */
  show: (options: ToastOptions) => number;
  dismiss: (id: number) => void;
}

export const TOAST_DURATION_MS = 6000;

const ToastContext = createContext<ToastApi | null>(null);

const KIND_ICON: Record<ToastKind, SigilId> = { info: 'lantern', success: 'check', error: 'warn' };

/**
 * Renders the bottom-centre toast stack. Informational and success toasts use
 * `role="status"` (polite); errors use `role="alert"` (assertive). Each toast
 * auto-dismisses after 6 s; the timer pauses while the toast is hovered or
 * focused and resumes with the remaining time.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setItems((list) => list.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
  }, []);

  const remove = useCallback((id: number) => {
    setItems((list) => list.filter((t) => t.id !== id));
  }, []);

  const show = useCallback((options: ToastOptions) => {
    const id = nextId.current++;
    setItems((list) => [
      ...list,
      {
        id,
        kind: options.kind ?? 'info',
        title: options.title,
        message: options.message,
        durationMs: options.durationMs ?? TOAST_DURATION_MS,
        leaving: false,
      },
    ]);
    return id;
  }, []);

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="ui-toasts" aria-label="Notifications">
        {items.map((t) => (
          <ToastView key={t.id} item={t} onDismiss={dismiss} onExited={remove} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastView({
  item,
  onDismiss,
  onExited,
}: {
  item: ToastItem;
  onDismiss: (id: number) => void;
  onExited: (id: number) => void;
}) {
  const { id, kind, title, message, durationMs, leaving } = item;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const remaining = useRef(durationMs);

  useEffect(() => {
    if (leaving || paused) return;
    const started = Date.now();
    const timer = window.setTimeout(() => onDismiss(id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - started));
    };
  }, [id, leaving, paused, onDismiss]);

  return (
    <Presence
      show={!leaving}
      onExited={() => onExited(id)}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-live={kind === 'error' ? 'assertive' : 'polite'}
      aria-atomic="true"
      className={cx('ui-toast', `ui-toast--${kind}`, paused && 'is-paused')}
      data-kind={kind}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <Icon name={KIND_ICON[kind]} size={20} className="ui-toast__icon" />
      <div className="ui-toast__body">
        {title && <p className="ui-toast__title">{title}</p>}
        <div className="ui-toast__msg">{message}</div>
      </div>
      <button
        type="button"
        className="ui-toast__close"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(id)}
      >
        <span aria-hidden="true">×</span>
      </button>
      <span
        className="ui-toast__timer"
        aria-hidden="true"
        style={{ animationDuration: `${durationMs}ms` }}
      />
    </Presence>
  );
}

const noopApi: ToastApi = { show: () => -1, dismiss: () => {} };

/** Toast API from the nearest `ToastProvider` (no-op outside one). */
export function useToast(): ToastApi {
  return useContext(ToastContext) ?? noopApi;
}
