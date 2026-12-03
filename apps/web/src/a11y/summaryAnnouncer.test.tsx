import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { createSummaryAnnouncer } from './summaryAnnouncer';
import { useLiveRegion } from './useLiveRegion';

describe('createSummaryAnnouncer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('announces one summary after 1000 ms of quiet, not one per result', () => {
    const announce = vi.fn();
    const a = createSummaryAnnouncer({ quietMs: 1000, announce });
    a.arrived(1, 12);
    vi.advanceTimersByTime(400);
    a.arrived(2, 12);
    vi.advanceTimersByTime(999);
    expect(announce).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith('2 of 12 results in');
    vi.advanceTimersByTime(5000);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('uses "All N results in" when complete', () => {
    const announce = vi.fn();
    const a = createSummaryAnnouncer({ quietMs: 1000, announce });
    a.arrived(12, 12);
    vi.advanceTimersByTime(1000);
    expect(announce).toHaveBeenCalledWith('All 12 results in');
  });

  it('flush announces immediately; cancel drops the pending summary', () => {
    const announce = vi.fn();
    const a = createSummaryAnnouncer({ quietMs: 1000, announce, format: (d, t) => `${d}/${t}` });
    a.arrived(3, 5);
    a.flush();
    expect(announce).toHaveBeenCalledWith('3/5');
    a.flush();
    expect(announce).toHaveBeenCalledTimes(1);
    a.arrived(4, 5);
    a.cancel();
    vi.advanceTimersByTime(2000);
    expect(announce).toHaveBeenCalledTimes(1);
  });
});

describe('useLiveRegion', () => {
  function Harness({ onReady }: { onReady: (announce: (t: string) => void) => void }) {
    const { announce, regionProps } = useLiveRegion();
    onReady(announce);
    return <div data-testid="region" {...regionProps} />;
  }

  it('renders a polite atomic status region and re-announces identical text', () => {
    let announce: (t: string) => void = () => {};
    render(<Harness onReady={(fn) => (announce = fn)} />);
    const region = screen.getByTestId('region');
    expect(region).toHaveAttribute('role', 'status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveAttribute('aria-atomic', 'true');

    act(() => announce('7 of 12 results in'));
    const first = region.textContent;
    expect(first?.replace(/\u200B/g, '')).toBe('7 of 12 results in');
    act(() => announce('7 of 12 results in'));
    expect(region.textContent).not.toBe(first);
    expect(region.textContent?.replace(/\u200B/g, '')).toBe('7 of 12 results in');
  });
});
