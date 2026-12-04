/**
 * Direction-aware page transitions on top of the View Transitions API.
 *
 * `decideTransition` is pure. The controller owns the one active transition:
 * it skips the previous one, sets `html[data-dir]` for the CSS in motion.css,
 * runs the route change inside `startViewTransition`, and removes `data-dir`
 * when the transition finishes or is skipped. Any failure falls back to a
 * plain `navigate()`, so a route change is never lost.
 */

/** `none` means: navigate without a view transition (CSS remount fallback). */
export type TransitionKind = 'none' | 'fwd' | 'back' | 'fade';

export interface TransitionInput {
  /** Origin stage index, or -1 for an unknown route. */
  fromIndex: number;
  /** Destination stage index, or -1 for an unknown route. */
  toIndex: number;
  reduced: boolean;
  /** Whether `document.startViewTransition` exists. */
  supported: boolean;
  sandboxMounted: boolean;
}

export function decideTransition({
  fromIndex,
  toIndex,
  reduced,
  supported,
  sandboxMounted,
}: TransitionInput): TransitionKind {
  if (reduced || !supported || sandboxMounted) return 'none';
  if (fromIndex < 0 || toIndex < 0) return 'fade';
  if (fromIndex === toIndex) return 'none';
  return toIndex > fromIndex ? 'fwd' : 'back';
}

/** The subset of `ViewTransition` the controller uses. */
export interface ViewTransitionLike {
  finished: Promise<unknown>;
  ready?: Promise<unknown>;
  updateCallbackDone?: Promise<unknown>;
  skipTransition(): void;
}

export interface TransitionHost {
  documentElement: HTMLElement;
  startViewTransition?: (update: () => void) => ViewTransitionLike;
}

export interface PageTransitionController {
  /**
   * Runs `navigate` with the given transition kind. With `none`, any active
   * transition is skipped and `navigate` runs immediately.
   */
  run(kind: TransitionKind, navigate: () => void): void;
  /** The transition currently running, if any. */
  readonly active: ViewTransitionLike | null;
  /** The kind of the transition currently running, or `none`. */
  readonly activeKind: TransitionKind;
}

export interface ControllerOptions {
  /** Defaults to the global `document`. */
  host?: () => TransitionHost | undefined;
  /** Commits the route change synchronously. Pass react-dom's `flushSync`. */
  flush?: (fn: () => void) => void;
}

const ignore = (): void => {};

export function supportsViewTransitions(
  host: TransitionHost | undefined = globalDocument(),
): boolean {
  return typeof host?.startViewTransition === 'function';
}

function globalDocument(): TransitionHost | undefined {
  return typeof document === 'undefined' ? undefined : (document as unknown as TransitionHost);
}

export function createPageTransitionController({
  host = globalDocument,
  flush = (fn) => fn(),
}: ControllerOptions = {}): PageTransitionController {
  let active: ViewTransitionLike | null = null;
  let activeKind: TransitionKind = 'none';
  // Bumped on every run so a stale `finished` never clears a newer `data-dir`.
  let generation = 0;
  // The active transition's route change, until the browser has run it.
  let pendingUpdate: (() => void) | null = null;

  const clear = (doc: TransitionHost | undefined, gen: number) => {
    if (gen !== generation) return;
    active = null;
    activeKind = 'none';
    if (doc) delete doc.documentElement.dataset.dir;
  };

  return {
    get active() {
      return active;
    },
    get activeKind() {
      return activeKind;
    },
    run(kind, navigate) {
      const doc = host();
      const gen = ++generation;
      const previous = active;
      active = null;
      activeKind = 'none';
      // Browsers call the update callback after capturing the old snapshot. If
      // that hasn't happened yet, commit the previous route change now so
      // navigations stay in order; its late callback then does nothing.
      const prevUpdate = pendingUpdate;
      pendingUpdate = null;
      prevUpdate?.();
      if (previous) {
        try {
          previous.skipTransition();
        } catch {
          // Already finished; nothing to skip.
        }
      }

      const start = doc?.startViewTransition;
      if (kind === 'none' || !doc || typeof start !== 'function') {
        if (doc) delete doc.documentElement.dataset.dir;
        navigate();
        return;
      }

      doc.documentElement.dataset.dir = kind;
      let navigated = false;
      const update = () => {
        if (navigated) return;
        navigated = true;
        if (pendingUpdate === update) pendingUpdate = null;
        flush(navigate);
      };
      pendingUpdate = update;

      let transition: ViewTransitionLike;
      try {
        transition = start.call(doc, update);
      } catch {
        clear(doc, gen);
        pendingUpdate = null;
        // Plain navigation: no flushSync needed outside a transition.
        if (!navigated) {
          navigated = true;
          navigate();
        }
        return;
      }

      active = transition;
      activeKind = kind;
      // A skipped transition rejects `ready`; keep that out of the console.
      transition.ready?.catch(ignore);
      transition.updateCallbackDone?.catch(ignore);
      transition.finished.then(
        () => clear(doc, gen),
        () => clear(doc, gen),
      );
    },
  };
}
