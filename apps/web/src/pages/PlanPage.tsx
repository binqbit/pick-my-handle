import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  resolveServices,
  buildPlan,
  SERVICE_CATALOG,
  type AvailabilityState,
  type CoverageMode,
  type PlannedService,
  type ServiceId,
} from '@pmh/core';
import { useLaunch } from '../state/LaunchContext.js';

const MODES: { id: CoverageMode; name: string; emoji: string; desc: string }[] = [
  { id: 'mandatoryOnly', name: 'Mandatory only', emoji: '🎯', desc: 'Just the services your brand needs right now.' },
  { id: 'mandatoryPlusFuture', name: 'Mandatory + future', emoji: '🌱', desc: 'The essentials plus a few picked for later.' },
  { id: 'all', name: 'All supported', emoji: '🛡️', desc: 'Claim the name everywhere to protect the brand.' },
];

const selection = {
  mandatory: SERVICE_CATALOG.filter((s) => s.tier === 'mandatory').map((s) => s.id),
  future: SERVICE_CATALOG.filter((s) => s.tier === 'future').map((s) => s.id),
};

const STATE_LABEL: Record<AvailabilityState, string> = {
  available: 'Available',
  taken: 'Taken',
  invalid: 'Invalid',
  unverified: 'Unverified',
};

export function PlanPage() {
  const launch = useLaunch();
  const navigate = useNavigate();
  const [mode, setMode] = useState<CoverageMode>('mandatoryPlusFuture');
  const [planned, setPlanned] = useState<PlannedService[]>([]);
  const [confirmed, setConfirmed] = useState(false);

  const displayName = useMemo(
    () => new Map(SERVICE_CATALOG.map((s) => [s.id, s.displayName])),
    [],
  );

  const hasSearch = launch.handle && Object.keys(launch.results).length > 0;

  // Rebuild the planned-service list whenever the mode changes.
  useEffect(() => {
    if (!hasSearch) return;
    const services = resolveServices(mode, selection);
    const results = Object.values(launch.results);
    const plan = buildPlan(launch.handle, services, results);
    setPlanned(plan.services);
    setConfirmed(false); // changing scope invalidates a prior confirmation
  }, [mode, hasSearch, launch.handle, launch.results]);

  const toggle = (service: ServiceId) =>
    setPlanned((prev) =>
      prev.map((p) => (p.service === service ? { ...p, willAttempt: !p.willAttempt } : p)),
    );

  const attempting = planned.filter((p) => p.willAttempt);

  const confirmAndContinue = () => {
    const plan = { name: launch.handle, services: planned, confirmed: true };
    launch.setPlan(plan);
    navigate('/launch');
  };

  if (!hasSearch) {
    return (
      <div className="pmh-soon">
        <span className="emoji">📜</span>
        <h2>No search yet</h2>
        <p>Run an availability search first, then come back to build and confirm your launch plan.</p>
        <button className="pmh-btn" style={{ marginTop: '1rem' }} onClick={() => navigate('/')}>
          ← Go to search
        </button>
      </div>
    );
  }

  return (
    <div>
      <h1 className="pmh-page-title">Plan your launch 📜</h1>
      <p className="pmh-page-sub">
        Choose how wide to cast the net for <strong>{launch.handle}</strong>, review the
        exact list, then confirm. <strong>Nothing runs until you confirm.</strong>
      </p>

      <div className="pmh-modes">
        {MODES.map((m) => {
          const count = resolveServices(m.id, selection).length;
          return (
            <button
              key={m.id}
              className={`pmh-mode ${mode === m.id ? 'active' : ''}`}
              onClick={() => setMode(m.id)}
            >
              <div className="m-top">
                <span className="m-name">{m.emoji} {m.name}</span>
                <span className="m-radio" />
              </div>
              <div className="m-desc">{m.desc}</div>
              <div style={{ marginTop: '0.5rem' }}>
                <span className="m-count">{count} services</span>
              </div>
            </button>
          );
        })}
      </div>

      <h3 className="pmh-group-title">
        Services — {attempting.length} of {planned.length} will be attempted
      </h3>
      <div className="pmh-plan-list">
        {planned.map((p) => {
          const skippable = p.availability === 'taken' || p.availability === 'invalid';
          return (
            <div key={p.service} className={`pmh-plan-row ${p.willAttempt ? '' : 'skip'}`}>
              <span className="p-name">{displayName.get(p.service) ?? p.service}</span>
              <span className={`p-state ${p.availability}`}>{STATE_LABEL[p.availability]}</span>
              <span className="p-spacer" />
              {skippable && !p.willAttempt && (
                <span className="p-note">
                  {p.availability === 'taken' ? 'already taken' : 'invalid name'} — skipped by default
                </span>
              )}
              <button
                className={`pmh-toggle ${p.willAttempt ? 'on' : ''}`}
                onClick={() => toggle(p.service)}
                aria-label={`toggle ${p.service}`}
                title={p.willAttempt ? 'Will attempt' : 'Skipped'}
              />
            </div>
          );
        })}
      </div>

      <div className={`pmh-gate ${confirmed ? 'confirmed' : ''}`}>
        <label className="pmh-checkbox">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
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
