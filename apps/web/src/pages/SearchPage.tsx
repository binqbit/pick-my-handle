import { useCallback, useMemo, useRef, useState } from 'react';
import {
  resolveAvailability,
  MockServiceProvider,
  SERVICE_CATALOG,
  type AgentToUi,
  type AvailabilityResult,
  type AvailabilityState,
  type ServiceCategory,
} from '@pmh/core';
import { useNavigate } from 'react-router-dom';
import { AvailabilityCard, AvailabilitySkeleton } from '../components/AvailabilityCard.js';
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
  const requestIdRef = useRef<string>('');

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
    },
    [launch],
  );

  const { status, send } = useAgent(onEvent);

  const runCheck = async () => {
    const trimmed = name.trim();
    if (!trimmed || running) return;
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

  // Group filtered results by category, in catalog order.
  const grouped = CATEGORY_ORDER.map((cat) => {
    const items = SERVICE_CATALOG.filter((s) => (s.category ?? 'social') === cat)
      .map((s) => results[s.id])
      .filter((r): r is AvailabilityResult => !!r)
      .filter((r) => filter === 'all' || r.state === filter);
    return { cat, items };
  }).filter((g) => g.items.length > 0);

  const started = query.length > 0;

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
          placeholder="your brand name…"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && runCheck()}
        />
        <button className="pmh-btn" onClick={runCheck} disabled={running}>
          {running ? '🔮 Summoning…' : 'Check'}
        </button>
      </div>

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
