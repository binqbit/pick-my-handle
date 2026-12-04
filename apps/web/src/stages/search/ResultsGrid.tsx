import {
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import { SERVICE_CATALOG, type AvailabilityResult, type ServiceCategory } from '@pmh/core';
import { SpiritCard } from '../../ui/SpiritCard.js';
import { Skeleton } from '../../ui/Skeleton.js';
import type { VerdictFilter } from '../../ui/verdict.js';

// Display group order (domains are rendered separately, above these).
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

const serviceById = new Map(SERVICE_CATALOG.map((s) => [s.id, s]));

/** Catalog services per display category; the catalog is static, so group it once. */
const CATALOG_BY_CATEGORY = CATEGORY_ORDER.map((cat) => ({
  cat,
  services: SERVICE_CATALOG.filter((s) => displayCategory(s.category) === cat),
}));

export interface ResultsGridProps {
  /** Every result received for the current search, keyed by service id. */
  results: Record<string, AvailabilityResult>;
  /** Entrance delay per service id (from `arrivalDelay`). */
  delays: ReadonlyMap<string, number>;
  filter: VerdictFilter;
  /** Services still awaiting a result; one skeleton each while running. */
  pendingCount: number;
  /** Claiming an available handle: same action as Continue. */
  onClaim: (handle?: string) => void;
}

/**
 * Grouped Spirit cards plus the "checking" skeletons.
 *
 * Filtering is a FLIP, not a re-render of a filtered list: every card that has
 * arrived stays mounted, and the filter only toggles a `data-hidden` attribute
 * (opacity + transform, ≤ 200 ms in search.css). Cards that have already played
 * their entrance are marked `data-entered`, so toggling the filter never replays
 * the SpiritCard entrance animation.
 */
export function ResultsGrid({ results, delays, filter, pendingCount, onClaim }: ResultsGridProps) {
  const matchesFilter = (r: AvailabilityResult) => filter === 'all' || r.state === filter;

  // Mark a card as "entered" shortly after its first mount so a later filter
  // change (which keeps it mounted) does not restart its entrance animation.
  const enteredRef = useRef<Set<string>>(new Set());

  // Depends only on `results`, so filter/delay/pending changes reuse it.
  const grouped = useMemo(
    () =>
      CATALOG_BY_CATEGORY.map(({ cat, services }) => ({
        cat,
        items: services.map((s) => results[s.id]).filter((r): r is AvailabilityResult => !!r),
      })).filter((g) => g.items.length > 0),
    [results],
  );

  return (
    <div className="search-results">
      {grouped.map((g) => (
        <section key={g.cat} className="search-results__group">
          <h3 className="search-results__title">{CATEGORY_LABEL[g.cat]}</h3>
          <div className="search-grid">
            {g.items.map((r) => {
              const svc = serviceById.get(r.service);
              return (
                <CardSlot
                  key={r.service}
                  id={r.service}
                  hidden={!matchesFilter(r)}
                  enteredRef={enteredRef}
                >
                  <SpiritCard
                    result={r}
                    displayName={svc?.displayName ?? r.service}
                    {...(svc?.category ? { category: svc.category } : {})}
                    delayMs={delays.get(r.service) ?? 0}
                    {...(r.state === 'available' ? { onClaim: () => onClaim(r.name) } : {})}
                  />
                </CardSlot>
              );
            })}
          </div>
        </section>
      ))}

      {pendingCount > 0 && (
        <section className="search-results__group" aria-busy="true">
          <h3 className="search-results__title">⏳ Summoning…</h3>
          <div className="search-grid">
            {Array.from({ length: Math.min(pendingCount, 8) }, (_, i) => (
              <div key={i} className="search-skeleton" style={{ '--i': i } as CSSProperties}>
                <Skeleton width="55%" height={14} />
                <Skeleton width="38%" height={10} />
                <Skeleton width="80%" height={10} />
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

interface CardSlotProps {
  id: string;
  hidden: boolean;
  enteredRef: MutableRefObject<Set<string>>;
  children: ReactNode;
}

/**
 * Wrapper that owns the FLIP state for one card. On first mount it lets the
 * card play its entrance; after a frame it stamps `data-entered`, so a later
 * filter toggle (which flips `data-hidden`) cannot re-trigger the entrance.
 */
function CardSlot({ id, hidden, enteredRef, children }: CardSlotProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const alreadyEntered = enteredRef.current.has(id);

  useEffect(() => {
    const set = enteredRef.current;
    if (set.has(id)) return;
    const raf = requestAnimationFrame(() => {
      set.add(id);
      ref.current?.setAttribute('data-entered', 'true');
    });
    return () => cancelAnimationFrame(raf);
  }, [id, enteredRef]);

  return (
    <div
      ref={ref}
      className="search-grid__cell"
      data-hidden={hidden || undefined}
      {...(alreadyEntered ? { 'data-entered': 'true' } : {})}
    >
      {children}
    </div>
  );
}
