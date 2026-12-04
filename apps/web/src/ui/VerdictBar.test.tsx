import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { AvailabilityResult, AvailabilityState, ResultSource } from '@pmh/core';
import { MotionProvider } from '../motion/MotionProvider';
import { UI_PREFS_KEY, serializePrefs } from '../motion/prefs';
import { VerdictBar } from './VerdictBar';
import {
  VERDICT_BURST_MS,
  shouldCelebrate,
  verdictCounts,
  verdictHeadlineText,
  verdictSegments,
} from './verdict';

const LIVE: ResultSource = { kind: 'platform', via: 'api' };
const TEST: ResultSource = { kind: 'test' };

let n = 0;
function r(state: AvailabilityState, source: ResultSource = LIVE): AvailabilityResult {
  n += 1;
  return {
    service: `svc${n}`,
    name: 'kiroween',
    state,
    source,
    checkedAt: 0,
    ...(state === 'invalid' || state === 'unverified' ? { reason: 'x' } : {}),
  };
}
function many(state: AvailabilityState, count: number, source: ResultSource = LIVE) {
  return Array.from({ length: count }, () => r(state, source));
}

const MIXED = [...many('available', 7), ...many('taken', 3), r('invalid'), r('unverified')];

describe('verdict helpers', () => {
  it('counts per state and builds the worded headline', () => {
    const counts = verdictCounts(MIXED);
    expect(counts).toEqual({ available: 7, taken: 3, invalid: 1, unverified: 1 });
    expect(verdictHeadlineText(counts)).toBe(
      '12 spirits answered. 7 free, 3 taken, 1 haunted by rules, 1 silent.',
    );
  });

  it('says all-unverified results could not be verified', () => {
    expect(verdictHeadlineText(verdictCounts(many('unverified', 4)))).toBe(
      '4 spirits answered, but none could be verified.',
    );
    expect(verdictHeadlineText(verdictCounts([]))).toBe('No spirits answered.');
  });

  it('segment fractions equal count / total and sum to 1', () => {
    const segs = verdictSegments(verdictCounts(MIXED));
    expect(segs.map((s) => s.state)).toEqual(['available', 'taken', 'invalid', 'unverified']);
    expect(segs.map((s) => s.fraction)).toEqual([7 / 12, 3 / 12, 1 / 12, 1 / 12]);
    expect(segs.map((s) => s.pattern)).toEqual(['solid', 'hatched', 'dotted', 'dashed']);
    expect(segs.reduce((a, s) => a + s.fraction, 0)).toBeCloseTo(1);
    expect(verdictSegments(verdictCounts([])).every((s) => s.fraction === 0)).toBe(true);
  });

  it('shouldCelebrate needs a non-test available result', () => {
    expect(shouldCelebrate(MIXED)).toBe(true);
    expect(shouldCelebrate([r('available', { kind: 'manual' })])).toBe(true);
    expect(shouldCelebrate([])).toBe(false);
    expect(shouldCelebrate(many('unverified', 3))).toBe(false);
    expect(shouldCelebrate([...many('available', 3, TEST), r('taken')])).toBe(false);
    expect(shouldCelebrate([r('taken'), r('invalid'), r('unverified')])).toBe(false);
  });
});

describe('VerdictBar', () => {
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  const base = { filter: 'all' as const, onFilter: () => {}, onContinue: () => {} };

  it('renders headline, patterned segments, chips and the CTA', () => {
    const onContinue = vi.fn();
    const { container } = render(
      <VerdictBar {...base} results={MIXED} searchKey="k-render" onContinue={onContinue} />,
    );
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('12 spirits answered.');
    expect(screen.getByRole('img')).toHaveAccessibleName(
      '12 spirits answered. 7 free, 3 taken, 1 haunted by rules, 1 silent.',
    );
    const segs = container.querySelectorAll('.ui-verdict__seg');
    expect([...segs].map((s) => s.getAttribute('data-pattern'))).toEqual([
      'solid',
      'hatched',
      'dotted',
      'dashed',
    ]);
    expect(segs[0]).toHaveAttribute('data-fraction', String(7 / 12));
    expect(screen.getAllByRole('button', { pressed: false })).toHaveLength(4);
    expect(screen.getByRole('button', { pressed: true })).toHaveTextContent('All');
    fireEvent.click(screen.getByRole('button', { name: 'Continue to plan →' }));
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it('chips filter and use a roving tabindex with arrow keys', () => {
    const onFilter = vi.fn();
    render(
      <VerdictBar
        {...base}
        filter="taken"
        onFilter={onFilter}
        results={MIXED}
        searchKey="k-chips"
      />,
    );
    const chips = screen.getAllByRole('button').filter((b) => b.hasAttribute('data-filter'));
    expect(chips.map((c) => c.tabIndex)).toEqual([-1, -1, 0, -1, -1]);
    chips[2]!.focus();
    fireEvent.keyDown(chips[2]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(chips[3]);
    expect(chips.map((c) => c.tabIndex)).toEqual([-1, -1, -1, 0, -1]);
    fireEvent.keyDown(chips[3]!, { key: 'End' });
    fireEvent.keyDown(chips[4]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(chips[0]);
    fireEvent.click(chips[1]!);
    expect(onFilter).toHaveBeenCalledWith('available');
  });

  it('plays the burst once per search key and ends within 3s', () => {
    vi.useFakeTimers();
    const { rerender } = render(<VerdictBar {...base} results={MIXED} searchKey="k-burst" />);
    expect(screen.getByTestId('verdict-burst')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(VERDICT_BURST_MS);
    });
    expect(screen.queryByTestId('verdict-burst')).toBeNull();
    // Same search: re-render or remount does not replay.
    rerender(<VerdictBar {...base} results={[...MIXED]} searchKey="k-burst" />);
    expect(screen.queryByTestId('verdict-burst')).toBeNull();
    // Next search plays again.
    rerender(<VerdictBar {...base} results={MIXED} searchKey="k-burst-2" />);
    expect(screen.getByTestId('verdict-burst')).toBeInTheDocument();
  });

  it('does not celebrate test-only or all-unverified results', () => {
    const { rerender } = render(
      <VerdictBar {...base} results={many('available', 3, TEST)} searchKey="k-test" />,
    );
    expect(screen.queryByTestId('verdict-burst')).toBeNull();
    rerender(<VerdictBar {...base} results={many('unverified', 3)} searchKey="k-unv" />);
    expect(screen.queryByTestId('verdict-burst')).toBeNull();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'spirits answered, but none could be verified.',
    );
  });

  it('skips the burst under reduced motion', () => {
    localStorage.setItem(
      UI_PREFS_KEY,
      serializePrefs({ userOverride: 'reduce', fxQuality: 'high' }),
    );
    render(
      <MotionProvider>
        <VerdictBar {...base} results={MIXED} searchKey="k-reduced" />
      </MotionProvider>,
    );
    expect(screen.queryByTestId('verdict-burst')).toBeNull();
  });
});
