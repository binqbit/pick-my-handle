import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  SERVICE_CATALOG,
  rankServicesDeterministic,
  servicesForMode,
  type AgentToUi,
  type AvailabilityState,
  type CoverageMode,
  type PlannedService,
  type ServiceId,
  type ServiceRanking,
} from '@pmh/core';
import { useLaunch } from '../state/LaunchContext.js';
import { useAgent } from '../agent/useAgent.js';

const MODES: { id: CoverageMode; name: string; emoji: string; desc: string }[] = [
  { id: 'mandatoryOnly', name: 'Mandatory', emoji: '🎯', desc: 'The top services that fit your brand right now.' },
  { id: 'mandatoryPlusFuture', name: 'Mandatory + future', emoji: '🌱', desc: 'The essentials plus ones to grow into.' },
  { id: 'all', name: 'All supported', emoji: '🛡️', desc: 'Claim the name everywhere — priority fit first, then the rest.' },
];

const STATE_LABEL: Record<AvailabilityState, string> = {
  available: 'Available',
  taken: 'Taken',
  invalid: 'Invalid',
  unverified: 'Unverified',
};

export function PlanPage() {
  const launch = useLaunch();
  const navigate = useNavigate();

  const [description, setDescription] = useState(launch.description);
  const [ranking, setRanking] = useState<ServiceRanking | null>(null);
  const [rankEnriched, setRankEnriched] = useState(false);
  const [isRanking, setRanking_] = useState(false); // in-flight
  const [mode, setMode] = useState<CoverageMode>('mandatoryOnly');
  const [disabled, setDisabled] = useState<Set<ServiceId>>(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const rankIdRef = useRef('');

  const byId = useMemo(() => new Map(SERVICE_CATALOG.map((s) => [s.id, s])), []);
  const hasSearch = Boolean(launch.handle);

  const applyRanking = useCallback((r: ServiceRanking, enriched: boolean) => {
    setRanking(r);
    setRankEnriched(enriched);
    setDisabled(new Set());
    setConfirmed(false);
  }, []);

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type === 'serviceRanking' && e.requestId === rankIdRef.current) {
        applyRanking(
          { order: e.order, mandatoryCount: e.mandatoryCount, futureCount: e.futureCount },
          e.enriched,
        );
        setRanking_(false);
      }
    },
    [applyRanking],
  );

  const { status, send } = useAgent(onEvent);

  // Initial ranking on mount: ask the agent if online, else deterministic.
  useEffect(() => {
    if (!hasSearch || ranking) return;
    rankNow(description);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasSearch]);

  const rankNow = (desc: string) => {
    launch.setDescription(desc);
    if (status === 'online') {
      const requestId = `rank_${Date.now()}`;
      rankIdRef.current = requestId;
      setRanking_(true);
      send({ type: 'rankServices', requestId, description: desc });
      return;
    }
    applyRanking(rankServicesDeterministic(), false);
  };

  // Build the planned-service list for the current mode + ranking.
  const planned: PlannedService[] = useMemo(() => {
    if (!ranking) return [];
    const ids = servicesForMode(ranking, mode);
    const serviceRows = ids.map((service) => {
      const r = launch.results[service];
      const availability = r?.state ?? 'unverified';
      const willAttempt =
        !disabled.has(service) && availability !== 'taken' && availability !== 'invalid';
      return { service, availability, willAttempt };
    });

    // Domains checked in search (ids like "domain:com") are selectable too, so
    // they flow into the plan and trigger the registrar step in Preparation.
    const domainRows = Object.values(launch.results)
      .filter((r) => r.service.startsWith('domain:'))
      .sort((a, b) => a.service.localeCompare(b.service))
      .map((r) => ({
        service: r.service,
        availability: r.state,
        // Only an available domain can be registered; default on when available.
        willAttempt: !disabled.has(r.service) && r.state === 'available',
      }));

    return [...serviceRows, ...domainRows];
  }, [ranking, mode, disabled, launch.results]);

  const toggle = (service: ServiceId) =>
    setDisabled((prev) => {
      const next = new Set(prev);
      next.has(service) ? next.delete(service) : next.add(service);
      return next;
    });

  const attempting = planned.filter((p) => p.willAttempt);
  const serviceRows = planned.filter((p) => !p.service.startsWith('domain:'));
  const domainRows = planned.filter((p) => p.service.startsWith('domain:'));

  /** Human label for a plan row (domains show as handle.tld). */
  const rowLabel = (service: ServiceId): string => {
    if (service.startsWith('domain:')) return `${launch.handle}.${service.slice(7)}`;
    return byId.get(service)?.displayName ?? service;
  };

  const confirmAndContinue = () => {
    launch.setPlan({ name: launch.handle, services: planned, confirmed: true });
    navigate('/prepare');
  };

  if (!hasSearch) {
    return (
      <div className="pmh-soon">
        <span className="emoji">📜</span>
        <h2>No search yet</h2>
        <p>Run a search first, then come back to build and confirm your launch plan.</p>
        <button className="pmh-btn" style={{ marginTop: '1rem' }} onClick={() => navigate('/')}>
          ← Go to search
        </button>
      </div>
    );
  }

  const modeCount = (m: CoverageMode) => (ranking ? servicesForMode(ranking, m).length : 0);

  return (
    <div>
      <h1 className="pmh-page-title">Plan your launch 📜</h1>
      <p className="pmh-page-sub">
        Describe your brand so we can prioritize the services that fit it best, pick a
        coverage mode, review the list, then confirm. <strong>Nothing runs until you confirm.</strong>
      </p>

      {/* Brand description — prefilled from search if it was a description. */}
      <div className="pmh-brief">
        <div className="pmh-brief-head">
          <span className="pmh-brief-icon">🏷️</span>
          <div>
            <div className="pmh-brief-title">Brand description</div>
            <div className="pmh-brief-hint">
              Tell us what your brand is — we'll prioritize the services that fit it.
            </div>
          </div>
          <span className={`pmh-rank-badge ${rankEnriched ? 'ai' : ''}`}>
            {isRanking ? '✨ ranking…' : rankEnriched ? '✨ AI-ranked' : 'popularity'}
          </span>
        </div>
        <textarea
          className="pmh-brief-text"
          rows={3}
          placeholder="e.g. a cozy coffee roastery with a gothic aesthetic…"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className="pmh-brief-actions">
          <span className="pmh-brief-note">
            {rankEnriched
              ? 'Services ranked for your brand.'
              : status === 'online'
                ? 'Apply to rank services for your brand.'
                : 'Agent offline — ranked by general popularity.'}
          </span>
          <button
            className="pmh-btn candy sm"
            onClick={() => rankNow(description.trim())}
            disabled={isRanking || !description.trim()}
          >
            {isRanking ? '✨ Ranking…' : '✨ Apply'}
          </button>
        </div>
      </div>

      <div className="pmh-modes">
        {MODES.map((m) => (
          <button
            key={m.id}
            className={`pmh-mode ${mode === m.id ? 'active' : ''}`}
            onClick={() => {
              setMode(m.id);
              setConfirmed(false);
            }}
          >
            <div className="m-top">
              <span className="m-name">{m.emoji} {m.name}</span>
              <span className="m-radio" />
            </div>
            <div className="m-desc">{m.desc}</div>
            <div style={{ marginTop: '0.5rem' }}>
              <span className="m-count">{modeCount(m.id)} services</span>
            </div>
          </button>
        ))}
      </div>

      <h3 className="pmh-group-title">
        🧩 Services — {serviceRows.filter((p) => p.willAttempt).length} of {serviceRows.length} will be attempted
      </h3>
      <div className="pmh-plan-list">
        {serviceRows.map((p) => (
          <PlanRow key={p.service} p={p} label={rowLabel(p.service)} onToggle={() => toggle(p.service)} />
        ))}
      </div>

      {domainRows.length > 0 && (
        <>
          <h3 className="pmh-group-title">
            🌐 Domains — {domainRows.filter((p) => p.willAttempt).length} of {domainRows.length} to register
          </h3>
          <div className="pmh-plan-list">
            {domainRows.map((p) => (
              <PlanRow
                key={p.service}
                p={p}
                label={rowLabel(p.service)}
                onToggle={() => toggle(p.service)}
                takenNote="already registered"
              />
            ))}
          </div>
        </>
      )}

      <div className={`pmh-gate ${confirmed ? 'confirmed' : ''}`}>
        <label className="pmh-checkbox">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span className="box">{confirmed ? '✓' : ''}</span>
          I've reviewed the plan
        </label>
        <span className="g-text">
          Confirming locks in {attempting.length} service{attempting.length === 1 ? '' : 's'} for{' '}
          <strong>{launch.handle}</strong>. The agent only starts after this.
        </span>
        <button
          className="pmh-btn"
          disabled={!confirmed || attempting.length === 0}
          onClick={confirmAndContinue}
        >
          Confirm & continue →
        </button>
      </div>
    </div>
  );
}

/** One toggleable row in the plan (service or domain). */
function PlanRow({
  p,
  label,
  onToggle,
  takenNote = 'already taken',
}: {
  p: PlannedService;
  label: string;
  onToggle: () => void;
  takenNote?: string;
}) {
  const skippable = p.availability === 'taken' || p.availability === 'invalid';
  return (
    <div className={`pmh-plan-row ${p.willAttempt ? '' : 'skip'}`}>
      <span className="p-name">{label}</span>
      <span className={`p-state ${p.availability}`}>{STATE_LABEL[p.availability]}</span>
      <span className="p-spacer" />
      {skippable && !p.willAttempt && (
        <span className="p-note">{p.availability === 'taken' ? takenNote : 'invalid'} — skipped</span>
      )}
      <button
        className={`pmh-toggle ${p.willAttempt ? 'on' : ''}`}
        onClick={onToggle}
        aria-label={`toggle ${p.service}`}
        title={p.willAttempt ? 'Will attempt' : 'Skipped'}
      />
    </div>
  );
}
