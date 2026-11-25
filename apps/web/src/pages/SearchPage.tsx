import { useCallback, useMemo, useRef, useState } from 'react';
import {
  resolveAvailability,
  MockServiceProvider,
  SERVICE_CATALOG,
  classifyInput,
  generateCandidates,
  type AgentToUi,
  type AvailabilityResult,
  type AvailabilityState,
  type InputKind,
  type ServiceCategory,
} from '@pmh/core';
import { useNavigate } from 'react-router-dom';
import { AvailabilityCard, AvailabilitySkeleton, STATE_EMOJI } from '../components/AvailabilityCard.js';
import { StatePill } from '../components/StatePill.js';
import { useAgent } from '../agent/useAgent.js';
import { useLaunch } from '../state/LaunchContext.js';

// Display group order (domains are rendered first, above these).
// Messaging (Telegram, Discord) is folded into Social.
const CATEGORY_ORDER: ServiceCategory[] = [
  'social',
  'developer',
  'content',
  'professional',
  'commerce',
  'gaming',
];
const CATEGORY_LABEL: Record<ServiceCategory, string> = {
  social: '👥 Social & messaging',
  developer: '💻 Developer',
  content: '🎬 Content',
  professional: '💼 Professional',
  commerce: '🛒 Commerce',
  gaming: '🎮 Gaming',
  messaging: '👥 Social & messaging',
};

/** Fold messaging into social for display grouping. */
function displayCategory(cat: ServiceCategory | undefined): ServiceCategory {
  if (cat === 'messaging') return 'social';
  return cat ?? 'social';
}

type Filter = 'all' | AvailabilityState;

export function SearchPage() {
  const launch = useLaunch();
  const navigate = useNavigate();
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

  const serviceById = useMemo(() => new Map(SERVICE_CATALOG.map((s) => [s.id, s])), []);

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type === 'availabilityResult' && e.requestId === requestIdRef.current) {
        setResults((prev) => {
          const next = { ...prev, [e.result.service]: e.result };
          launch.setResults(next);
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
    [launch],
  );

  const { status, send } = useAgent(onEvent);

  /** Run the actual availability check for a concrete handle. */
  const checkHandle = async (handle: string) => {
    const trimmed = handle.trim();
    if (!trimmed || running) return;
    // Note: we intentionally do NOT overwrite the input box here, so the user's
    // original brand query is preserved for "More".
    setQuery(trimmed);
    setResults({});
    setFilter('all');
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
      SERVICE_CATALOG.map((svc) => resolveAvailability(trimmed, svc, new MockServiceProvider(svc.id))),
    );
    const map = Object.fromEntries(out.map((r) => [r.service, r]));
    setResults(map);
    launch.setResults(map);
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

  const all = Object.values(results);
  const counts: Record<AvailabilityState, number> = {
    available: all.filter((r) => r.state === 'available').length,
    taken: all.filter((r) => r.state === 'taken').length,
    invalid: all.filter((r) => r.state === 'invalid').length,
    unverified: all.filter((r) => r.state === 'unverified').length,
  };

  // Services still pending a result (show skeletons while running).
  const pending = running
    ? SERVICE_CATALOG.filter((s) => !results[s.id])
    : [];

  const matchesFilter = (r: AvailabilityResult) => filter === 'all' || r.state === filter;

  // Group filtered results by display category (messaging folded into social).
  const grouped = CATEGORY_ORDER.map((cat) => {
    const items = SERVICE_CATALOG.filter((s) => displayCategory(s.category) === cat)
      .map((s) => results[s.id])
      .filter((r): r is AvailabilityResult => !!r)
      .filter(matchesFilter);
    return { cat, items };
  }).filter((g) => g.items.length > 0);

  // Synthetic group for results not in the service catalog (domains).
  const allResults = Object.values(results);
  const domainItems = allResults
    .filter((r) => r.service.startsWith('domain:'))
    .filter(matchesFilter)
    .sort((a, b) => a.service.localeCompare(b.service));

  const started = query.length > 0;

  // A gentle hint describing how the current input is interpreted.
  const interpretation = (() => {
    const t = name.trim();
    if (!t || started) return null;
    const kind = classifyInput(t).kind;
    if (kind === 'username') return `Looks like a username — we'll check “${t}” directly.`;
    if (kind === 'brandName') return `Looks like a brand name — we'll check combined / dashed / underscored variants.`;
    return `Looks like a brand description — the agent will suggest handles that fit.`;
  })();

  return (
    <div>
      <h1 className="pmh-page-title">Find your handle 🔮</h1>
      <p className="pmh-page-sub">
        Checks the name across {SERVICE_CATALOG.length}+ services, grouped by category. A
        failed or blocked check shows as <strong>unverified</strong> — never as available.{' '}
        {status === 'online' ? (
          <span style={{ color: 'var(--state-available)' }}>● Live checks active.</span>
        ) : (
          <span style={{ color: 'var(--state-unverified)' }}>● Agent offline — demo checks.</span>
        )}
      </p>

      <div className="pmh-search">
        <input
          className="pmh-input"
          value={name}
          placeholder="a username, a brand name, or describe your brand…"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onSearch()}
        />
        <button className="pmh-btn" onClick={onSearch} disabled={running || suggesting}>
          {running ? '🔮 Summoning…' : suggesting ? '✨ Thinking…' : 'Search'}
        </button>
      </div>

      {interpretation && (
        <p className="pmh-page-sub" style={{ marginTop: '-0.75rem' }}>
          {interpretation}
        </p>
      )}

      {suggested && !suggesting && suggestKind && suggestKind !== 'username' && suggestions.length === 0 && (
        <div className="pmh-suggest">
          <div className="pmh-suggest-head">
            <span>✨ Couldn't build handle suggestions</span>
          </div>
          <p className="pmh-page-sub" style={{ margin: 0 }}>
            {status === 'online'
              ? 'No candidates came back. Try rephrasing, or type a specific handle.'
              : 'For a non-Latin brand, start the agent so it can romanize your description into handles — or type a specific Latin handle to check directly.'}
          </p>
        </div>
      )}

      {suggestions.length > 0 && (
        <div className="pmh-suggest">
          <div className="pmh-suggest-head">
            <span>
              {suggestKind === 'description'
                ? '✨ Suggested handles for your brand'
                : '🔤 Name variants'}
              {suggestEnriched && <span className="pmh-badge-ai">AI</span>}
            </span>
            {suggestKind === 'description' && (
              <button
                className="pmh-btn ghost sm"
                onClick={() => askAgentForSuggestions(name.trim() || lastQuery)}
                disabled={suggesting}
              >
                {suggesting ? '✨ …' : '↻ More'}
              </button>
            )}
          </div>
          <div className="pmh-suggest-chips">
            {suggestions.map((h) => (
              <button
                key={h}
                className={`pmh-suggest-chip ${h === query ? 'active' : ''}`}
                onClick={() => checkHandle(h)}
              >
                {h}
              </button>
            ))}
          </div>
          <p className="pmh-page-sub" style={{ margin: '0.75rem 0 0', fontSize: '0.8rem' }}>
            {suggestKind === 'description'
              ? 'Tip: your request is kept in the box above — tweak it and press More for fresh ideas, or click a handle to check it.'
              : 'Click a variant to check it across all services.'}
          </p>
        </div>
      )}

      {started && !running && all.length > 0 && (
        <div className="pmh-cta-row">
          <span className="pmh-page-sub" style={{ margin: 0 }}>
            Happy with <strong>{query}</strong>? Build your launch plan.
          </span>
          <button className="pmh-btn candy" onClick={() => navigate('/plan')}>
            Continue to plan →
          </button>
        </div>
      )}

      {started && all.length > 0 && (
        <div className="pmh-chips">
          {(['all', 'available', 'taken', 'invalid', 'unverified'] as Filter[]).map((f) => (
            <button
              key={f}
              className={`pmh-chip ${f === 'all' ? '' : `state-${f}`} ${filter === f ? 'active' : ''}`}
              onClick={() => setFilter(f)}
            >
              <span className="chip-emoji">{f === 'all' ? '🗂️' : STATE_EMOJI[f]}</span>
              {f === 'all' ? 'All' : f[0]!.toUpperCase() + f.slice(1)}
              <span className="count">{f === 'all' ? all.length : counts[f]}</span>
            </button>
          ))}
        </div>
      )}

      {domainItems.length > 0 && (
        <div className="pmh-pill-group">
          <div className="pg-title">🌐 Domains</div>
          <div className="pmh-pill-row">
            {domainItems.map((r) => (
              <StatePill key={r.service} result={r} label={`.${r.service.slice(7)}`} />
            ))}
          </div>
        </div>
      )}

      {grouped.map((g) => (
        <section key={g.cat}>
          <h3 className="pmh-group-title">{CATEGORY_LABEL[g.cat]}</h3>
          <div className="pmh-card-grid">
            {g.items.map((r) => {
              const svc = serviceById.get(r.service);
              return (
                <AvailabilityCard
                  key={r.service}
                  result={r}
                  displayName={svc?.displayName ?? r.service}
                  {...(svc?.category ? { category: svc.category } : {})}
                />
              );
            })}
          </div>
        </section>
      ))}

      {pending.length > 0 && (
        <section>
          <h3 className="pmh-group-title">⏳ Checking…</h3>
          <div className="pmh-card-grid">
            {pending.slice(0, 8).map((s) => (
              <AvailabilitySkeleton key={s.id} displayName={s.displayName} />
            ))}
          </div>
        </section>
      )}

      {!started && (
        <div className="pmh-soon" style={{ padding: '2.5rem 1rem' }}>
          <span className="emoji">🕯️</span>
          <h2>Summon your brand name</h2>
          <p>Type a handle above and we'll conjure its availability across every supported service.</p>
        </div>
      )}
    </div>
  );
}
