import { useCallback, useMemo, useRef, useState } from 'react';
import {
  resolveAvailability,
  MockServiceProvider,
  SERVICE_CATALOG,
  type AgentToUi,
  type AvailabilityResult,
} from '@pmh/core';
import { AvailabilityCard } from '../components/AvailabilityCard.js';
import { useAgent } from '../agent/useAgent.js';

/**
 * Username search across the full service catalog.
 *
 * - When the agent is ONLINE, it performs REAL public HTTP/API checks and
 *   streams a result per service.
 * - When OFFLINE, it falls back to the deterministic core MockServiceProvider
 *   so the four-state behavior is still demonstrable without a backend.
 *
 * A failed/blocked/ambiguous check shows as `unverified` — never `available`.
 */
export function SearchPage() {
  const [name, setName] = useState('kiroween');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Record<string, AvailabilityResult>>({});
  const [running, setRunning] = useState(false);
  const requestIdRef = useRef<string>('');

  const serviceById = useMemo(
    () => new Map(SERVICE_CATALOG.map((s) => [s.id, s])),
    [],
  );

  const onEvent = useCallback((e: AgentToUi) => {
    if (e.type === 'availabilityResult' && e.requestId === requestIdRef.current) {
      setResults((prev) => ({ ...prev, [e.result.service]: e.result }));
    }
    if (e.type === 'availabilityDone' && e.requestId === requestIdRef.current) {
      setRunning(false);
    }
  }, []);

  const { status, send } = useAgent(onEvent);

  const runCheck = async () => {
    const trimmed = name.trim();
    if (!trimmed || running) return;
    setQuery(trimmed);
    setResults({});

    if (status === 'online') {
      // Live path: ask the agent to check and stream results.
      const requestId = `chk_${Date.now()}`;
      requestIdRef.current = requestId;
      setRunning(true);
      send({ type: 'checkAvailability', requestId, name: trimmed });
      return;
    }

    // Offline fallback: deterministic local checks via the core mock provider.
    requestIdRef.current = '';
    setRunning(true);
    const out = await Promise.all(
      SERVICE_CATALOG.map((svc) =>
        resolveAvailability(trimmed, svc, new MockServiceProvider(svc.id)),
      ),
    );
    setResults(Object.fromEntries(out.map((r) => [r.service, r])));
    setRunning(false);
  };

  const ordered = SERVICE_CATALOG.map((s) => results[s.id]).filter(
    (r): r is AvailabilityResult => !!r,
  );

  return (
    <div>
      <h1 className="pmh-page-title">Find your handle 🎃</h1>
      <p className="pmh-page-sub">
        Checks the name across {SERVICE_CATALOG.length}+ services. A failed or
        blocked check shows as <strong>unverified</strong> — never as available.{' '}
        {status === 'online' ? (
          <span style={{ color: 'var(--state-available)' }}>Live checks active.</span>
        ) : (
          <span style={{ color: 'var(--state-unverified)' }}>
            Agent offline — using deterministic demo checks.
          </span>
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
          {running ? 'Summoning…' : 'Check'}
        </button>
      </div>

      {query && (
        <p className="pmh-page-sub">
          Results for <strong>{query}</strong> ({ordered.length}/{SERVICE_CATALOG.length})
        </p>
      )}

      <div className="pmh-card-grid">
        {ordered.map((r) => (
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
