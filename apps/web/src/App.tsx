import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode, RefObject } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { useAgent } from './agent/useAgent.js';
import { Atmosphere } from './atmosphere/Atmosphere.js';
import { isPipelineActive } from './atmosphere/scene.js';
import { usePageTransition } from './motion/usePageTransition.js';
import { SearchPage } from './pages/SearchPage.js';
import { stageFromPath } from './stages/stages.js';
import { useLaunch } from './state/LaunchContext.js';
import { PipelineStatusProvider, usePipelineStatus } from './state/PipelineStatusContext.js';
import { AccountStatusProvider } from './state/AccountStatusContext.js';
import { BrandDraftProvider } from './state/BrandDraftContext.js';
import { SecurityChecklistProvider } from './state/SecurityChecklistContext.js';
import { ChatDrawer, Header, Icon, Journey, Skeleton, ToastProvider } from './ui/index.js';
import './styles/shell.css';

// Every stage after Search loads on demand (Search stays eager: home route, LCP).
const PlanPage = lazy(() => import('./pages/PlanPage.js').then((m) => ({ default: m.PlanPage })));
const PreparationPage = lazy(() =>
  import('./pages/PreparationPage.js').then((m) => ({ default: m.PreparationPage })),
);
const LaunchPage = lazy(() =>
  import('./pages/LaunchPage.js').then((m) => ({ default: m.LaunchPage })),
);
const BrandPage = lazy(() =>
  import('./pages/BrandPage.js').then((m) => ({ default: m.BrandPage })),
);
const SecurityPage = lazy(() =>
  import('./pages/SecurityPage.js').then((m) => ({ default: m.SecurityPage })),
);
const RegistryPage = lazy(() =>
  import('./pages/RegistryPage.js').then((m) => ({ default: m.RegistryPage })),
);

/**
 * How long to wait for a lazily loaded page's `<h1>` before focusing `main`
 * instead. Keeps focus and the announcement inside the 500 ms budget.
 */
export const HEADING_WAIT_MS = 400;

/** Live-region text for a route, e.g. "Plan stage". */
export function stageAnnouncement(pathname: string): string {
  return `${stageFromPath(pathname).label} stage`;
}

/** Stage-shaped placeholder shown while a lazy route chunk loads. */
function PageSkeleton() {
  return (
    <div className="shell__skeleton" aria-busy="true" aria-label="Loading stage">
      <Skeleton width={140} height={12} />
      <Skeleton width="min(420px, 80%)" height={36} />
      <Skeleton width="min(560px, 95%)" />
      <Skeleton shape="block" height={180} />
    </div>
  );
}

/**
 * The per-route page wrapper (`view-transition-name: page` while a transition
 * runs). A page mounted inside a view transition gets `data-vt`, which turns
 * off the remount entrance; otherwise the `pageIn` fallback plays.
 */
function PageFrame({ children }: { children: ReactNode }) {
  const [viaTransition] = useState(
    () => typeof document !== 'undefined' && document.documentElement.dataset.dir !== undefined,
  );
  return (
    <div className="pmh-page shell__page" data-vt={viaTransition || undefined}>
      {children}
    </div>
  );
}

/** Focuses `el` without scrolling, adding `tabIndex=-1` when it isn't focusable. */
function focusQuietly(el: HTMLElement) {
  if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

/**
 * After each route change (not the first load), moves focus to the page's
 * `<h1>` and announces "{Stage} stage". Lazy pages may render their heading
 * late, so the hook watches `main` briefly and falls back to `main` itself.
 */
function useRouteFocus(
  pathname: string,
  mainRef: RefObject<HTMLElement>,
  announce: (text: string) => void,
) {
  const prevPath = useRef(pathname);

  useEffect(() => {
    if (prevPath.current === pathname) return;
    prevPath.current = pathname;
    announce(stageAnnouncement(pathname));

    const main = mainRef.current;
    if (!main) return;
    const tryHeading = () => {
      const h1 = main.querySelector<HTMLElement>('h1');
      if (h1) focusQuietly(h1);
      return h1 !== null;
    };
    if (tryHeading()) return;

    const observer = new MutationObserver(() => {
      if (tryHeading()) stop();
    });
    const timer = window.setTimeout(() => {
      stop();
      focusQuietly(main);
    }, HEADING_WAIT_MS);
    function stop() {
      observer.disconnect();
      window.clearTimeout(timer);
    }
    observer.observe(main, { childList: true, subtree: true });
    return stop;
  }, [pathname, mainRef, announce]);
}

function AppShell() {
  const { status } = useAgent();
  const { nodes } = usePipelineStatus();
  const { reset } = useLaunch();
  const navigate = usePageTransition();
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const [announcement, setAnnouncement] = useState('');

  // Stage identity drives `--stage-hue` / `--stage-glow`. Set before paint to avoid a hue flash.
  useLayoutEffect(() => {
    document.documentElement.dataset.stage = stageFromPath(pathname).id;
  }, [pathname]);

  useRouteFocus(pathname, mainRef, setAnnouncement);

  const stage = stageFromPath(pathname);
  const pipelineActive = isPipelineActive(nodes);
  const done = nodes.filter((n) => n.status === 'done').length;
  const progress = nodes.length > 0 ? done / nodes.length : 0;

  const onRestart = useCallback(() => {
    reset();
    navigate('/');
  }, [reset, navigate]);

  // Handle the skip link ourselves: a hash change would add a history entry.
  const skipToMain = (e: MouseEvent<HTMLAnchorElement>) => {
    const main = mainRef.current;
    if (!main) return;
    e.preventDefault();
    focusQuietly(main);
    main.scrollIntoView({ block: 'start' });
  };

  return (
    <div className="shell">
      <a className="skip-link" href="#main" onClick={skipToMain}>
        Skip to content
      </a>

      <Atmosphere stage={stage} agentStatus={status} pipelineActive={pipelineActive} />

      <Header agentStatus={status} progress={progress} onRestart={onRestart} />

      <div className="shell__journey">
        <Journey onNavigate={navigate} />
      </div>

      <main id="main" ref={mainRef} tabIndex={-1} className="shell__main">
        {/* key on pathname so each page re-mounts (the no-View-Transitions fallback entrance) */}
        <PageFrame key={pathname}>
          <Suspense fallback={<PageSkeleton />}>
            <Routes>
              <Route path="/" element={<SearchPage />} />
              <Route path="/plan" element={<PlanPage />} />
              <Route path="/prepare" element={<PreparationPage />} />
              <Route path="/launch" element={<LaunchPage />} />
              <Route path="/brand" element={<BrandPage />} />
              <Route path="/security" element={<SecurityPage />} />
              <Route path="/registry" element={<RegistryPage />} />
            </Routes>
          </Suspense>
        </PageFrame>
      </main>

      <footer className="shell__footer">
        <div className="shell__footer-inner">
          <span className="shell__footer-brand">
            <Icon name="lantern" size={16} className="shell__footer-icon" />
            PickMy<span className="shell__footer-accent">Handle</span>
          </span>
          <span className="shell__footer-sep" aria-hidden="true" />
          <span>Claim your name before the ghosts of the internet do.</span>
          <span className="shell__footer-sep" aria-hidden="true" />
          <span>Runs on your machine. Secrets never leave it.</span>
          <span className="shell__footer-sep" aria-hidden="true" />
          <span className="shell__footer-version">v0.1.0</span>
        </div>
      </footer>

      <ChatDrawer />

      <div className="shell__sr" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </div>
  );
}

/**
 * The app shell. `PipelineStatusProvider` needs the agent connection, so it
 * mounts here (inside `AgentProvider` from main.tsx); `ToastProvider` wraps
 * everything so any stage can raise a toast.
 */
export function App() {
  return (
    <PipelineStatusProvider>
      <AccountStatusProvider>
        <BrandDraftProvider>
          <SecurityChecklistProvider>
            <ToastProvider>
              <AppShell />
            </ToastProvider>
          </SecurityChecklistProvider>
        </BrandDraftProvider>
      </AccountStatusProvider>
    </PipelineStatusProvider>
  );
}
