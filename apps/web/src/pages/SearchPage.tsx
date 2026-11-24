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
import { useAgent } from '../agent/useAgent.js';
import { useLaunch } from '../state/LaunchContext.js';

const CATEGORY_ORDER: ServiceCategory[] = [
  'social',
  'developer',
  'content',
  'professional',
  'commerce',
  'gaming',
  'messaging',
];
const CATEGORY_LABEL: Record<ServiceCategory, string> = {
  social: '👥 Social',
  developer: '💻 Developer',
  content: '🎬 Content',
  professional: '💼 Professional',
  commerce: '🛒 Commerce',
  gaming: '🎮 Gaming',
  messaging: '💬 Messaging',
};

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

  /** Fetch suggestions (agent LLM when online, deterministic core when offline). */
  const getSuggestions = (raw: string) => {
    const trimmedRaw = raw.trim();
    setLastQuery(trimmedRaw); // remember the original brand query for "More"
    setName(trimmedRaw); // restore it into the input so it can be edited
    const cls = classifyInput(trimmedRaw);
    if (status === 'online') {
      const requestId = `sug_${Date.now()}`;
      suggestIdRef.current = requestId;
      setSuggesting(true);
      send({ type: 'suggestHandles', requestId, input: trimmedRaw });
      return;
    }
    // Offline: deterministic candidates from core (ASCII only).
    setSuggestions(generateCandidates(cls, trimmedRaw));
    setSuggestKind(cls.kind);
    setSuggestEnriched(false);
  };

  /**
   * Smart primary action.
   *
   * ONLINE: the agent (LLM) is the authoritative classifier — we always ask it
   * to classify + suggest. The response's `kind` drives what happens next
   * (handled in onEvent): a "username" intent auto-checks the handle; a
   * brand name / description shows candidate chips.
   *
   * OFFLINE: fall back to the deterministic heuristic locally.
   */
  const onSearch = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSuggestions([]);
    setSuggestKind(null);
    setSuggested(true);

    if (status === 'online') {
      getSuggestions(trimmed);
      return;
    }
    const cls = classifyInput(trimmed);
    if (cls.kind === 'username') void checkHandle(trimmed);
    else getSuggestions(trimmed);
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

  // Group filtered results by category, in catalog order.
  const grouped = CATEGORY_ORDER.map((cat) => {
    const items = SERVICE_CATALOG.filter((s) => (s.category ?? 'social') === cat)
      .map((s) => results[s.id])
      .filter((r): r is AvailabilityResult => !!r)
      .filter(matchesFilter);
    return { cat, items };
  }).filter((g) => g.items.length > 0);

  // Synthetic groups for results not in the service catalog (domains, email).
  const allResults = Object.values(results);
  const domainItems = allResults
    .filter((r) => r.service.startsWith('domain:'))
    .filter(matchesFilter)
    .sort((a, b) => a.service.localeCompare(b.service));
  const emailItems = allResults.filter((r) => r.service.startsWith('email:')).filter(matchesFilter);

  const started = query.length > 0;

  // A gentle hint describing how the current input is interpreted.
  const interpretation = (() => {
    const t = name.trim();
    if (!t || started) return null;
    const kind = classifyInput(t).kind;
    if (kind === 'username') return `Looks like a username — we'll check “${t}” directly.`;
    if (kind === 'brandName') return `Looks like a brand name — we'll suggest handle variants.`;
    return `Looks like a brand description — we'll suggest handles that fit.`;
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
                : '✨ Pick a handle to check'}
              {suggestEnriched && <span className="pmh-badge-ai">AI</span>}
            </span>
            <button
              className="pmh-btn ghost sm"
              onClick={() => getSuggestions(name.trim() || lastQuery)}
              disabled={suggesting}
            >
              {suggesting ? '✨ …' : '↻ More'}
            </button>
          </div>
          <div className="pmh-suggest-chips">
            {suggestions.map((h) => (
              <button key={h} className="pmh-suggest-chip" onClick={() => checkHandle(h)}>
                {h}
              </button>
            ))}
          </div>
          <p className="pmh-page-sub" style={{ margin: '0.75rem 0 0', fontSize: '0.8rem' }}>
            Tip: your request is kept in the box above — tweak or add to it and press{' '}
            <strong>More</strong> for fresh ideas, or click a handle to check it.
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

      {domainItems.length > 0 && (
        <section>
          <h3 className="pmh-group-title">🌐 Domains</h3>
          <div className="pmh-card-grid">
            {domainItems.map((r) => (
              <AvailabilityCard
                key={r.service}
                result={r}
                displayName={`${query}${r.service.replace('domain:', '.')}`}
                category="developer"
              />
            ))}
          </div>
        </section>
      )}

      {emailItems.length > 0 && (
        <section>
          <h3 className="pmh-group-title">📧 Email</h3>
          <div className="pmh-card-grid">
            {emailItems.map((r) => (
              <AvailabilityCard
                key={r.service}
                result={r}
                displayName={`${query}@${r.service.replace('email:', '')}.com`}
                category="professional"
              />
            ))}
          </div>
        </section>
      )}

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
