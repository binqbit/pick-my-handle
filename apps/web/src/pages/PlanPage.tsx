import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { usePageTransition } from '../motion/usePageTransition.js';
import {
  SERVICE_CATALOG,
  rankServicesDeterministic,
  servicesForMode,
  type AgentToUi,
  type CoverageMode,
  type PlannedService,
  type ServiceId,
  type ServiceRanking,
} from '@pmh/core';
import { useLaunch } from '../state/LaunchContext.js';
import { useAgent } from '../agent/useAgent.js';
import { CountUp } from '../motion/primitives/CountUp.js';
import { StageHeader } from '../ui/StageHeader.js';
import { StageEmpty } from '../ui/StageEmpty.js';
import { Card } from '../ui/Card.js';
import { Badge } from '../ui/Badge.js';
import { Button } from '../ui/Button.js';
import { Textarea } from '../ui/Field.js';
import { Icon } from '../ui/icons/index.js';
import { CoverageDial } from '../ui/CoverageDial.js';
import { CoverageModes, type CoverageModeOption } from '../ui/CoverageModes.js';
import { SealGate } from '../ui/SealGate.js';
import { PlanRow } from '../stages/plan/PlanRow.js';
import '../stages/plan/plan.css';

const MODES: { id: CoverageMode; name: string; desc: string }[] = [
  {
    id: 'mandatoryOnly',
    name: 'Mandatory',
    desc: 'The top services that fit your brand right now.',
  },
  {
    id: 'mandatoryPlusFuture',
    name: 'Mandatory + future',
    desc: 'The essentials plus ones to grow into.',
  },
  {
    id: 'all',
    name: 'All supported',
    desc: 'Claim the name everywhere — priority fit first, then the rest.',
  },
];

/** Dial rings, innermost first (each mode nests the previous one). */
const DIAL_ORDER: readonly CoverageMode[] = MODES.map((m) => m.id);

export function PlanPage() {
  const launch = useLaunch();
  const navigate = usePageTransition();
  const ctaReasonId = useId();

  const [description, setDescription] = useState(launch.description);
  const [ranking, setRanking] = useState<ServiceRanking | null>(null);
  const [rankEnriched, setRankEnriched] = useState(false);
  const [isRanking, setRanking_] = useState(false); // in-flight
  const [mode, setMode] = useState<CoverageMode>('mandatoryOnly');
  const [disabled, setDisabled] = useState<Set<ServiceId>>(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const rankIdRef = useRef('');

  // Latest values for callbacks that must not go stale (agent events).
  const confirmedRef = useRef(confirmed);
  confirmedRef.current = confirmed;
  const launchRef = useRef(launch);
  launchRef.current = launch;

  const byId = useMemo(() => new Map(SERVICE_CATALOG.map((s) => [s.id, s])), []);
  const hasSearch = Boolean(launch.handle);

  /**
   * Un-seal: `plan.confirmed` becomes false and every other plan field stays as
   * it was. Used by "Break the seal" and whenever the plan changes after sealing.
   */
  const unseal = useCallback(() => {
    setConfirmed(false);
    const { plan, setPlan } = launchRef.current;
    if (confirmedRef.current && plan?.confirmed) setPlan({ ...plan, confirmed: false });
  }, []);

  const applyRanking = useCallback(
    (r: ServiceRanking, enriched: boolean) => {
      setRanking(r);
      setRankEnriched(enriched);
      setDisabled(new Set());
      unseal();
    },
    [unseal],
  );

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

  const toggle = (service: ServiceId) => {
    setDisabled((prev) => {
      const next = new Set(prev);
      next.has(service) ? next.delete(service) : next.add(service);
      return next;
    });
    // The sealed plan no longer matches the list: break the seal.
    unseal();
  };

  const attempting = planned.filter((p) => p.willAttempt);
  const serviceRows = planned.filter((p) => !p.service.startsWith('domain:'));
  const domainRows = planned.filter((p) => p.service.startsWith('domain:'));

  /** Human label for a plan row (domains show as handle.tld). */
  const rowLabel = (service: ServiceId): string => {
    if (service.startsWith('domain:')) return `${launch.handle}.${service.slice(7)}`;
    return byId.get(service)?.displayName ?? service;
  };

  /** Seal activation: `plan.confirmed` is written now, before any animation. */
  const seal = () => {
    if (attempting.length === 0) return;
    launch.setPlan({ name: launch.handle, services: planned, confirmed: true });
    setConfirmed(true);
  };

  const canContinue = confirmed && attempting.length > 0;
  const continueToPrepare = () => {
    // Nothing proceeds while the plan is unconfirmed.
    if (!canContinue) return;
    navigate('/prepare');
  };

  if (!hasSearch) {
    return (
      <div className="plan-stage">
        <StageEmpty
          variant="locked"
          stage="plan"
          headingLevel="h1"
          title="No search yet"
          text="Run a search first, then come back to build and confirm your launch plan."
          action={{ label: 'Go to search', icon: 'search', onClick: () => navigate('/') }}
        />
      </div>
    );
  }

  const modeOptions: CoverageModeOption<CoverageMode>[] = MODES.map((m) => ({
    id: m.id,
    label: m.name,
    description: m.desc,
    count: ranking ? servicesForMode(ranking, m.id).length : 0,
  }));

  const servicesOn = serviceRows.filter((p) => p.willAttempt).length;
  const domainsOn = domainRows.filter((p) => p.willAttempt).length;

  return (
    <div className="plan-stage" data-sealed={confirmed || undefined}>
      <StageHeader
        stage="plan"
        title="Plan your launch"
        subtitle={
          <>
            Describe your brand so we can prioritize the services that fit it best, pick a coverage
            mode, review the list, then seal it. <strong>Nothing runs until you confirm.</strong>
          </>
        }
      />

      {/* Brand description — prefilled from search if it was a description. */}
      <Card
        surface="parchment"
        as="section"
        className="plan-brief"
        aria-labelledby="plan-brief-title"
      >
        <div className="plan-brief__head">
          <span className="plan-brief__icon" aria-hidden="true">
            <Icon name="plan" size={22} />
          </span>
          <div className="plan-brief__heading">
            <h2 id="plan-brief-title" className="plan-brief__title">
              Brand description
            </h2>
            <p className="plan-brief__hint">
              Tell us what your brand is — we'll prioritize the services that fit it.
            </p>
          </div>
          <span
            className="plan-stamp"
            data-ai={rankEnriched || undefined}
            data-busy={isRanking || undefined}
          >
            {rankEnriched || isRanking ? (
              <Badge kind="ai">{isRanking ? 'ranking…' : 'AI-ranked'}</Badge>
            ) : (
              <Badge kind="category">popularity</Badge>
            )}
          </span>
        </div>
        <Textarea
          label="Brand description"
          rows={3}
          placeholder="e.g. a cozy coffee roastery with a gothic aesthetic…"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          wrapperClassName="plan-brief__field"
        />
        <div className="plan-brief__actions">
          <span className="plan-brief__note">
            {rankEnriched
              ? 'Services ranked for your brand.'
              : status === 'online'
                ? 'Apply to rank services for your brand.'
                : 'Agent offline — ranked by general popularity.'}
          </span>
          <Button
            variant="secondary"
            size="sm"
            icon="agent"
            loading={isRanking}
            onClick={() => rankNow(description.trim())}
            disabled={isRanking || !description.trim()}
          >
            {isRanking ? 'Ranking…' : 'Apply'}
          </Button>
        </div>
      </Card>

      <section className="plan-coverage" aria-labelledby="plan-coverage-title">
        <h2 id="plan-coverage-title" className="plan-section-title">
          Coverage
        </h2>
        <div className="plan-coverage__body">
          <CoverageDial modes={DIAL_ORDER} value={mode} className="plan-coverage__dial" />
          <CoverageModes
            modes={modeOptions}
            value={mode}
            label="Coverage mode"
            className="plan-coverage__modes"
            onChange={(id) => {
              setMode(id);
              unseal();
            }}
          />
        </div>
      </section>

      <section className="plan-group" aria-labelledby="plan-services-title">
        <h2 id="plan-services-title" className="plan-section-title">
          Services — <CountUp to={servicesOn} /> of <CountUp to={serviceRows.length} /> will be
          attempted
        </h2>
        <ul className="plan-list">
          {serviceRows.map((p, i) => (
            <PlanRow
              key={p.service}
              p={p}
              index={i}
              sealed={confirmed}
              label={rowLabel(p.service)}
              onToggle={() => toggle(p.service)}
            />
          ))}
        </ul>
      </section>

      {domainRows.length > 0 && (
        <section className="plan-group" aria-labelledby="plan-domains-title">
          <h2 id="plan-domains-title" className="plan-section-title">
            Domains — <CountUp to={domainsOn} /> of <CountUp to={domainRows.length} /> to register
          </h2>
          <ul className="plan-list">
            {domainRows.map((p, i) => (
              <PlanRow
                key={p.service}
                p={p}
                index={i}
                sealed={confirmed}
                label={rowLabel(p.service)}
                onToggle={() => toggle(p.service)}
                takenNote="already registered"
              />
            ))}
          </ul>
        </section>
      )}

      <section className="plan-confirm" aria-label="Confirm the plan">
        <SealGate
          confirmed={confirmed}
          onConfirm={seal}
          onUnconfirm={unseal}
          disabled={attempting.length === 0}
          disabledReason="Include at least one service or domain to seal the plan."
          description={
            <>
              Sealing locks in <CountUp to={attempting.length} /> service
              {attempting.length === 1 ? '' : 's'} for <strong>{launch.handle}</strong>. The agent
              only starts after this.
            </>
          }
        />
        <div className="plan-confirm__cta">
          <Button
            variant="primary"
            iconEnd="prepare"
            softDisabled={!canContinue}
            aria-describedby={canContinue ? undefined : ctaReasonId}
            onClick={continueToPrepare}
          >
            Continue to prepare
          </Button>
          {!canContinue && (
            <span id={ctaReasonId} className="plan-confirm__reason">
              {attempting.length === 0
                ? 'Include at least one service first.'
                : 'Seal the plan to continue.'}
            </span>
          )}
        </div>
      </section>
    </div>
  );
}
