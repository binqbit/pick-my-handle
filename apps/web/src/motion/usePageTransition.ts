import { useCallback, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import type { NavigateOptions } from 'react-router-dom';
import { STAGES, matchesStage } from '../stages/stages';
import { useMotion } from './MotionProvider';
import {
  createPageTransitionController,
  decideTransition,
  supportsViewTransitions,
} from './pageTransition';
import type { PageTransitionController } from './pageTransition';
import { isSandboxMounted } from './sandboxPresence';

/** One controller for the whole app, so at most one transition is ever active. */
export const pageTransitions: PageTransitionController = createPageTransitionController({
  flush: flushSync,
});

/** Stage index for a route path, or -1 when no stage matches. */
export function stageIndexOf(path: string): number {
  const pathname = path.split(/[?#]/, 1)[0] || '/';
  return STAGES.findIndex((s) => matchesStage(s, pathname));
}

export type TransitionNavigate = (to: string, options?: NavigateOptions) => void;

/**
 * A router `navigate(to)` that plays a direction-aware view transition when
 * allowed (motion on, API supported, no live sandbox, different stage). The
 * route change always happens synchronously inside the call.
 */
export function usePageTransition(): TransitionNavigate {
  const routerNavigate = useNavigate();
  const { pathname } = useLocation();
  const { reduced } = useMotion();
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  return useCallback(
    (to, options) => {
      const kind = decideTransition({
        fromIndex: stageIndexOf(pathRef.current),
        toIndex: stageIndexOf(to),
        reduced,
        supported: supportsViewTransitions(),
        sandboxMounted: isSandboxMounted(),
      });
      pageTransitions.run(kind, () => {
        routerNavigate(to, options);
        pathRef.current = to;
      });
    },
    [routerNavigate, reduced],
  );
}
