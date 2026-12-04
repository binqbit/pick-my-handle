import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import type { AvailabilityResult } from '@pmh/core';
import { CountUp } from '../motion/primitives/CountUp.js';
import { Magnetic } from '../motion/primitives/Magnetic.js';
import { useMotion } from '../motion/MotionProvider.js';
import { Button } from './Button';
import { Chip } from './Chip';
import { cx } from './cx';
import {
  VERDICT_BURST_MS,
  VERDICT_STATES,
  VERDICT_STATE_META,
  shouldCelebrate,
  verdictCounts,
  verdictHeadline,
  verdictHeadlineText,
  verdictSegments,
  type VerdictFilter,
} from './verdict';
import './VerdictBar.css';

export interface VerdictBarProps {
  results: readonly AvailabilityResult[];
  filter: VerdictFilter;
  onFilter: (filter: VerdictFilter) => void;
  onContinue: () => void;
  continueDisabled?: boolean;
  /** Identifies the search. The ember burst plays at most once per key. */
  searchKey: string;
  /** The handle that was searched, shown next to the CTA. */
  handle?: string;
  className?: string;
}

const FILTERS: readonly VerdictFilter[] = ['all', ...VERDICT_STATES];
const SPARKS = 10;

/**
 * Key of the last search that played the burst. Module-level so remounting
 * the bar (leaving Search and coming back) does not replay it.
 */
let lastBurstKey: string | null = null;

/**
 * Summary region shown when a search completes: a worded headline with
 * counting numbers, a patterned proportion bar, filter chips that double as
 * the legend, and the "Continue to plan" CTA.
 */
export function VerdictBar({
  results,
  filter,
  onFilter,
  onContinue,
  continueDisabled = false,
  searchKey,
  handle,
  className,
}: VerdictBarProps) {
  const { reduced } = useMotion();
  const counts = useMemo(() => verdictCounts(results), [results]);
  const segments = useMemo(() => verdictSegments(counts), [counts]);
  const headline = verdictHeadline(counts);
  const summary = verdictHeadlineText(counts);
  const celebrate = shouldCelebrate(results);

  const [burstKey, setBurstKey] = useState<string | null>(null);
  useEffect(() => {
    if (!celebrate || reduced || lastBurstKey === searchKey) return;
    lastBurstKey = searchKey;
    setBurstKey(searchKey);
  }, [celebrate, reduced, searchKey]);
  useEffect(() => {
    if (burstKey === null) return;
    const t = setTimeout(() => setBurstKey(null), VERDICT_BURST_MS);
    return () => clearTimeout(t);
  }, [burstKey]);
  // Never show a burst left over from a previous search, or one that should not play.
  const bursting = burstKey !== null && burstKey === searchKey && celebrate && !reduced;

  // Roving tabindex: only the selected chip is in the tab order; arrows move focus.
  const chipRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const onChipKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = FILTERS.length - 1;
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = index === last ? 0 : index + 1;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = index === 0 ? last : index - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next === null) return;
    e.preventDefault();
    chipRefs.current[next]?.focus();
  };
  const selectedIndex = Math.max(0, FILTERS.indexOf(filter));
  const [focusIndex, setFocusIndex] = useState(selectedIndex);
  useEffect(() => setFocusIndex(selectedIndex), [selectedIndex]);

  return (
    <section className={cx('ui-verdict', className)} aria-label="Verdict">
      <h2 className="ui-verdict__headline" data-celebrate={bursting || undefined}>
        <span className="ui-verdict__lead">
          {headline.total > 0 ? (
            <>
              <CountUp to={headline.total} /> {headline.noun} answered
              {headline.allUnverified ? (
                <>, but {headline.total === 1 ? 'it could not' : 'none could'} be verified.</>
              ) : (
                '.'
              )}
            </>
          ) : (
            'No spirits answered.'
          )}
        </span>
        {headline.parts.length > 0 && (
          <span className="ui-verdict__parts">
            {headline.parts.map((p, i) => (
              <span key={p.state} className="ui-verdict__part" data-state={p.state}>
                <CountUp to={p.count} /> {p.word}
                {i < headline.parts.length - 1 ? ', ' : ''}
              </span>
            ))}
          </span>
        )}
        {bursting && (
          <span
            key={burstKey}
            className="ui-verdict__burst"
            data-testid="verdict-burst"
            aria-hidden="true"
          >
            {Array.from({ length: SPARKS }, (_, i) => (
              <span key={i} className="ui-verdict__spark" style={{ '--i': i } as CSSProperties} />
            ))}
          </span>
        )}
      </h2>

      <div className="ui-verdict__bar" role="img" aria-label={summary}>
        {segments.map((s, i) =>
          s.count > 0 ? (
            <span
              key={s.state}
              className="ui-verdict__seg"
              data-state={s.state}
              data-pattern={s.pattern}
              data-fraction={s.fraction}
              style={{ '--seg-fraction': s.fraction, '--i': i } as CSSProperties}
            />
          ) : null,
        )}
      </div>

      <div className="ui-verdict__row">
        <div className="ui-verdict__chips" role="toolbar" aria-label="Filter results by state">
          {FILTERS.map((f, i) => {
            const meta = f === 'all' ? null : VERDICT_STATE_META[f];
            return (
              <Chip
                key={f}
                ref={(el) => {
                  chipRefs.current[i] = el;
                }}
                tone={f === 'all' ? 'default' : f}
                active={filter === f}
                tabIndex={i === focusIndex ? 0 : -1}
                onFocus={() => setFocusIndex(i)}
                onKeyDown={(e) => onChipKey(e, i)}
                onClick={() => onFilter(f)}
                count={<CountUp to={f === 'all' ? headline.total : counts[f]} />}
                data-filter={f}
              >
                {meta && (
                  <span
                    className="ui-verdict__swatch"
                    data-pattern={meta.pattern}
                    data-state={f}
                    aria-hidden="true"
                  />
                )}
                {meta ? meta.label : 'All'}
              </Chip>
            );
          })}
        </div>

        <div className="ui-verdict__cta">
          {handle && (
            <span className="ui-verdict__ask">
              Happy with <strong>{handle}</strong>?
            </span>
          )}
          <Magnetic className="ui-verdict__magnet">
            <Button variant="primary" size="lg" disabled={continueDisabled} onClick={onContinue}>
              Continue to plan →
            </Button>
          </Magnetic>
        </div>
      </div>
    </section>
  );
}
