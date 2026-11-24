import { useMemo, useState } from 'react';
import {
  resolveAvailability,
  MockServiceProvider,
  type AvailabilityResult,
} from '@pmh/core';
import { AvailabilityCard } from '../components/AvailabilityCard.js';
import { DEMO_SERVICES } from '../data/services.js';

/**
 * Demo availability check. Uses the REAL core `resolveAvailability` against the
 * canonical deterministic `MockServiceProvider` so the four-state behavior
 * (including invalid naming rules and the unverified path) is exercised
 * honestly in the browser without a live backend.
 *
 * Try: "taken" (taken), "error-name" (unverified), "ambig" (unverified),
 * "ab" on Reddit (invalid — too short).
 */
export function SearchPage() {
  const [name, setName] = useState('nightjar');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AvailabilityResult[]>([]);
  const [loading, setLoading] = useState(false);

  const serviceById = useMemo(
    () => new Map(DEMO_SERVICES.map((s) => [s.id, s])),
    [],
  );

  const runCheck = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setLoading(true);
    setQuery(trimmed);
    const out = await Promise.all(
      DEMO_SERVICES.map((svc) =>
        resolveAvailability(trimmed, svc, new MockServiceProvider(svc.id)),
      ),
    );
    setResults(out);
    setLoading(false);
  };

  return (
    <div>
      <h1 className="pmh-page-title">Find your handle 🎃</h1>
      <p className="pmh-page-sub">
        Enter a name to see where it's available. A failed check shows as{' '}
        <strong>unverified</strong> — never as available.
      </p>

      <div className="pmh-search">
        <input
          className="pmh-input"
          value={name}
          placeholder="your brand name…"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && runCheck()}
        />
        <button className="pmh-btn" onClick={runCheck} disabled={loading}>
          {loading ? 'Summoning…' : 'Check'}
        </button>
      </div>

      {query && (
        <p className="pmh-page-sub">
          Results for <strong>{query}</strong>
        </p>
      )}

      <div className="pmh-card-grid">
        {results.map((r) => (
          <AvailabilityCard
            key={r.service}
            result={r}
            displayName={serviceById.get(r.service)?.displayName ?? r.service}
          />
        ))}
      </div>
    </div>
  );
}
