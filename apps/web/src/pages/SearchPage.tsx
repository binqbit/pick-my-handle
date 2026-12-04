import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  resolveAvailability,
  MockServiceProvider,
  SERVICE_CATALOG,
  classifyInput,
  generateCandidates,
  type AgentToUi,
  type AvailabilityResult,
  type InputKind,
} from '@pmh/core';
import { usePageTransition } from '../motion/usePageTransition.js';
import { arrivalDelay } from '../motion/delays.js';
import { Presence } from '../motion/primitives/Presence.js';
import { Stagger } from '../motion/primitives/Stagger.js';
import { Badge } from '../ui/Badge.js';
import { Button } from '../ui/Button.js';
import { VerdictBar } from '../ui/VerdictBar.js';
import { StatePill } from '../components/StatePill.js';
import { useAgent } from '../agent/useAgent.js';
import { useLaunch } from '../state/LaunchContext.js';
import { useLiveRegion } from '../a11y/useLiveRegion.js';
import { createSummaryAnnouncer } from '../a11y/summaryAnnouncer.js';
import { SearchHero, type Interpretation } from '../stages/search/SearchHero.js';
import { ResultsGrid } from '../stages/search/ResultsGrid.js';
import type { VerdictFilter } from '../ui/verdict.js';
import '../stages/search/search.css';

type Filter = VerdictFilter;

/** How often the idle hero rotates its example prompt. */
const PROMPT_ROTATE_MS = 2600;

export function SearchPage() {
  const launch = useLaunch();
  const navigate = usePageTransition();
  const [name, setName] = useState(launch.handle || 'kiroween');
  const [query, setQuery] = useState(launch.handle);
  const [results, setResults] = useState<Record<string, AvailabilityResult>>(launch.results);
  const [running, setRunning] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [suggestKind, setSuggestKind] = useState<InputKind | null>(null);
  const [suggestEnriched, setSuggestEnriched] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [suggested, setSuggested] = useState(false);
  /** The original brand query that produced the current suggestions. */
  const [lastQuery, setLastQuery] = useState('');
  const requestIdRef = useRef<string>('');
  const suggestIdRef = useRef<string>('');

  // Identifies the current search so the VerdictBar burst plays at most once.
  const [searchKey, setSearchKey] = useState('initial');
  // First-arrival time per service for the current search (drives arrival delays).
  const arrivalRef = useRef<Map<string, number>>(new Map());
  const [arrivalTick, setArrivalTick] = useState(0);

  // Debounced, polite summary announcer for streaming results (Req 14.14).
  const { announce, regionProps } = useLiveRegion();
  const announcer = useMemo(() => createSummaryAnnouncer({ quietMs: 1000, announce }), [announce]);
  useEffect(() => () => announcer.cancel(), [announcer]);

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type === 'availabilityResult' && e.requestId === requestIdRef.current) {
        recordArrival(e.result.service);
        setResults((prev) => {
          const next = { ...prev, [e.result.service]: e.result };
          launch.setResults(next);
          announcer.arrived(Object.keys(next).length, SERVICE_CATALOG.length);
          return next;
        });
      }
      if (e.type === 'availabilityDone' && e.requestId === requestIdRef.current) {
        setRunning(false);
      }
      if (e.type === 'handleSuggestions' && e.requestId === suggestIdRef.current) {
        setSuggesting(false);
        setSuggestKind(e.kind);
        setSuggestEnriched(e.enriched);
        // The agent decided this is a concrete handle -> check it directly.
        if (e.kind === 'username' && e.candidates[0]) {
          setSuggestions([]);
          void checkHandle(e.candidates[0]);
        } else {
          setSuggestions(e.candidates);
        }
      }
    },
    [launch, announcer],
  );

  const { status, send } = useAgent(onEvent);

  /** Record the first time a service's result appears in the current search. */
  const recordArrival = (service: string) => {
    if (arrivalRef.current.has(service)) return;
    arrivalRef.current.set(service, performance.now());
    setArrivalTick((t) => t + 1);
  };

  /** Reset per-search streaming state (arrival times, announcer, search key). */
  const beginSearch = () => {
    arrivalRef.current = new Map();
    setArrivalTick((t) => t + 1);
    announcer.cancel();
    setSearchKey(`s_${Date.now()}`);
  };

  /** Run the actual availability check for a concrete handle. */
  const checkHandle = async (handle: string) => {
    const trimmed = handle.trim();
    if (!trimmed || running) return;
    // Note: we intentionally do NOT overwrite the input box here, so the user's
    // original brand query is preserved for "More".
    setQuery(trimmed);
    setResults({});
    setFilter('all');
    beginSearch();
    launch.setHandle(trimmed);
    launch.setResults({});
    launch.setPlan(null); // a new search invalidates any prior plan

    if (status === 'online') {
      const requestId = `chk_${Date.now()}`;
      requestIdRef.current = requestId;
      setRunning(true);
      send({ type: 'checkAvailability', requestId, name: trimmed });
      return;
    }

    requestIdRef.current = '';
    setRunning(true);
    const out = await Promise.all(
      SERVICE_CATALOG.map((svc) =>
        resolveAvailability(trimmed, svc, new MockServiceProvider(svc.id)),
      ),
    );
    const map = Object.fromEntries(out.map((r) => [r.service, r]));
    for (const r of out) recordArrival(r.service);
    setResults(map);
    launch.setResults(map);
    announcer.arrived(out.length, SERVICE_CATALOG.length);
    setRunning(false);
  };

  /** Ask the AGENT for candidates (used only for `description` inputs). */
  const askAgentForSuggestions = (raw: string) => {
    const trimmedRaw = raw.trim();
    setLastQuery(trimmedRaw);
    setName(trimmedRaw);
    launch.setDescription(trimmedRaw); // remember the brand description for Plan
    if (status === 'online') {
      const requestId = `sug_${Date.now()}`;
      suggestIdRef.current = requestId;
      setSuggesting(true);
      send({ type: 'suggestHandles', requestId, input: trimmedRaw });
      return;
    }
    // Offline: deterministic candidates (may be empty for non-Latin input).
    const cls = classifyInput(trimmedRaw);
    setSuggestions(generateCandidates(cls, trimmedRaw));
    setSuggestKind(cls.kind);
    setSuggestEnriched(false);
  };

  /**
   * Smart primary action — classification is LOCAL and deterministic:
   *   • username            -> check that handle directly.
   *   • brandName (2–3 EN)  -> auto-check the concat combo; offer dash/underscore
   *                            variants as chips (no agent needed).
   *   • description (4+ or  -> ask the agent to derive candidate handles.
   *     non-English words)
   */
  const onSearch = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSuggestions([]);
    setSuggestKind(null);
    setSuggested(true);
    setLastQuery(trimmed);
    // Remember the raw brand input so the Plan (ranking) and Preparation (bio)
    // steps can reuse it regardless of how it was classified.
    launch.setDescription(trimmed);

    const cls = classifyInput(trimmed);

    if (cls.kind === 'username') {
      void checkHandle(trimmed);
      return;
    }

    if (cls.kind === 'brandName') {
      // Deterministic combos in order: concat, dash, underscore.
      const combos = generateCandidates(cls, trimmed);
      setSuggestKind('brandName');
      setSuggestEnriched(false);
      // Show ALL variants as chips (concat included); auto-check the concat one
      // and mark it active so it's clear which results are on screen.
      setSuggestions(combos);
      if (combos[0]) void checkHandle(combos[0]);
      return;
    }

    // description -> agent
    askAgentForSuggestions(trimmed);
  };

  // Advance the rotating prompts while the idle hero is shown.
  const started = query.length > 0;
  const [promptIndex, setPromptIndex] = useState(0);
  useEffect(() => {
    if (started) return;
    const t = window.setInterval(() => setPromptIndex((i) => i + 1), PROMPT_ROTATE_MS);
    return () => window.clearInterval(t);
  }, [started]);

  // Stable identity per `results`, so VerdictBar's own memo (keyed on this array) holds.
  const all = useMemo(() => Object.values(results), [results]);

  // Domains are shown as a compact pill row (sequential pop), not spirit cards.
  const domainItems = useMemo(
    () =>
      all
        .filter((r) => r.service.startsWith('domain:'))
        .filter((r) => filter === 'all' || r.state === filter)
        .sort((a, b) => a.service.localeCompare(b.service)),
    [all, filter],
  );

  // Services still pending a result (skeleton count = pending services).
  const pendingCount = running ? SERVICE_CATALOG.filter((s) => !results[s.id]).length : 0;

  // Arrival-ordered entrance delays. Recomputed as results stream in.
  const delays = useMemo(
    () => arrivalDelay(arrivalRef.current, 600, 45, 420),
    // arrivalTick bumps on every first arrival; results identity covers offline batch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [arrivalTick, results],
  );

  // How the current (unsubmitted) input is interpreted, for the morphing chip.
  const interpretation: Interpretation = useMemo(() => {
    const t = name.trim();
    if (!t || started) return null;
    return classifyInput(t).kind;
  }, [name, started]);

  const statusLine =
    status === 'online' ? (
      <>
        Checks across {SERVICE_CATALOG.length}+ services. A blocked check reads as{' '}
        <strong>unverified</strong> — never available. <Badge kind="live">LIVE</Badge>
      </>
    ) : (
      <>
        Checks across {SERVICE_CATALOG.length}+ services. A blocked check reads as{' '}
        <strong>unverified</strong> — never available.{' '}
        <span className="search-offline">Agent offline — demo checks.</span>
      </>
    );

  /** Claim / Continue: both navigate to the plan stage. */
  const goToPlan = (handle?: string) => {
    if (handle && handle !== query) {
      setQuery(handle);
      launch.setHandle(handle);
    }
    navigate('/plan');
  };

  const showSuggestEmpty =
    suggested &&
    !suggesting &&
    suggestKind &&
    suggestKind !== 'username' &&
    suggestions.length === 0;

  return (
    <div className="search-stage" data-started={started || undefined}>
      <div {...regionProps} className="search-sr" />

      <SearchHero
        mode={started ? 'compact' : 'hero'}
        value={name}
        onValueChange={setName}
        onSubmit={onSearch}
        running={running}
        suggesting={suggesting}
        interpretation={interpretation}
        promptIndex={promptIndex}
        statusLine={statusLine}
      />

      <Presence show={!!showSuggestEmpty} as="div" className="search-suggest search-suggest--empty">
        <div className="search-suggest__head">
          <span>✨ Couldn't build handle suggestions</span>
        </div>
        <p className="search-suggest__note">
          {status === 'online'
            ? 'No candidates came back. Try rephrasing, or type a specific handle.'
            : 'For a non-Latin brand, start the agent so it can romanize your description into handles — or type a specific Latin handle to check directly.'}
        </p>
      </Presence>

      <Presence show={suggestions.length > 0} as="div" className="search-suggest">
        <div className="search-suggest__head">
          <span className="search-suggest__title">
            {suggestKind === 'description'
              ? '✨ Suggested handles for your brand'
              : '🔤 Name variants'}
            {suggestEnriched && <Badge kind="ai" />}
          </span>
          {suggestKind === 'description' && (
            <Button
              variant="ghost"
              size="sm"
              loading={suggesting}
              iconEnd="agent"
              onClick={() => askAgentForSuggestions(name.trim() || lastQuery)}
            >
              More
            </Button>
          )}
        </div>
        <Stagger className="search-suggest__chips">
          {suggestions.map((h) => (
            <button
              key={h}
              type="button"
              className={`search-token ${h === query ? 'is-active' : ''}`}
              onClick={() => checkHandle(h)}
            >
              {h}
            </button>
          ))}
        </Stagger>
        <p className="search-suggest__note">
          {suggestKind === 'description'
            ? 'Tip: your request is kept in the box above — tweak it and press More, or click a handle to check it.'
            : 'Click a variant to check it across all services.'}
        </p>
      </Presence>

      {started && !running && all.length > 0 && (
        <VerdictBar
          results={all}
          filter={filter}
          onFilter={setFilter}
          onContinue={() => goToPlan()}
          searchKey={searchKey}
          handle={query}
        />
      )}

      {started && domainItems.length > 0 && (
        <section className="search-domains" aria-label="Domains">
          <h3 className="search-results__title">🌐 Domains</h3>
          <Stagger className="search-domains__row">
            {domainItems.map((r) => (
              <StatePill key={r.service} result={r} label={`.${r.service.slice(7)}`} />
            ))}
          </Stagger>
        </section>
      )}

      {started && (all.length > 0 || pendingCount > 0) && (
        <ResultsGrid
          results={results}
          delays={delays}
          filter={filter}
          pendingCount={pendingCount}
          onClaim={goToPlan}
        />
      )}
    </div>
  );
}
