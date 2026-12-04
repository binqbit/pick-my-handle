import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AvailabilityResult, AvailabilityState } from '@pmh/core';
import { describe, expect, it, vi } from 'vitest';
import { StatePill } from '../components/StatePill';
import { SpiritCard } from './SpiritCard';
import { EMBER_SPARK_COUNT, EMBER_SPARK_MS, SPIRIT_STATES, entranceDelay } from './spiritStates';

const STATES: AvailabilityState[] = ['available', 'taken', 'invalid', 'unverified'];

function result(
  state: AvailabilityState,
  extra: Partial<AvailabilityResult> = {},
): AvailabilityResult {
  return {
    service: 'github',
    name: 'pmh',
    state,
    source: { kind: 'live' },
    checkedAt: 0,
    ...(state === 'invalid' || state === 'unverified' ? { reason: `${state} because` } : {}),
    ...extra,
  } as AvailabilityResult;
}

describe('SpiritCard', () => {
  it.each(STATES)(
    '%s renders its own label, glyph, and class and none of the other states',
    (state) => {
      const { container } = render(<SpiritCard result={result(state)} displayName="GitHub" />);
      const card = screen.getByRole('article', { name: `GitHub: ${SPIRIT_STATES[state].label}` });
      expect(card).toHaveAttribute('data-state', state);
      expect(card).toHaveClass(`ui-spirit--${state}`);
      expect(card).toHaveTextContent(SPIRIT_STATES[state].label);

      const html = container.innerHTML;
      for (const other of STATES.filter((s) => s !== state)) {
        expect(card).not.toHaveClass(`ui-spirit--${other}`);
        expect(html).not.toContain(`ui-spirit--${other}`);
        expect(html).not.toContain(`data-state="${other}"`);
        expect(card.textContent).not.toContain(SPIRIT_STATES[other].label);
        expect(card.textContent).not.toContain(SPIRIT_STATES[other].emoji);
      }
    },
  );

  it('only available gets ember sparks; non-available never shows the available glyph or Claim', () => {
    for (const state of STATES) {
      const { container, unmount } = render(
        <SpiritCard result={result(state)} displayName="GitHub" onClaim={() => {}} />,
      );
      const sparks = container.querySelectorAll('.ui-spirit__spark');
      expect(sparks).toHaveLength(state === 'available' ? EMBER_SPARK_COUNT : 0);
      if (state !== 'available') {
        expect(container.textContent).not.toContain('🎃');
        expect(screen.queryByRole('button', { name: 'Claim' })).toBeNull();
      }
      unmount();
    }
    expect(EMBER_SPARK_MS).toBeLessThanOrEqual(600);
  });

  it('unverified uses a dashed border and a "?" watermark; emoji are aria-hidden', () => {
    const { container } = render(<SpiritCard result={result('unverified')} displayName="X" />);
    const card = screen.getByRole('article');
    expect(card).toHaveAttribute('data-border', 'dashed');
    const mark = container.querySelector('.ui-spirit__watermark');
    expect(mark).toHaveTextContent('?');
    expect(mark).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('.ui-spirit__glyph')).toHaveAttribute('aria-hidden', 'true');
  });

  it('invalid draws a cobweb and always shows the full reason', () => {
    const { container } = render(<SpiritCard result={result('invalid')} displayName="X" />);
    expect(container.querySelector('.ui-spirit__web')).not.toBeNull();
    expect(screen.getByText('invalid because')).toHaveClass('is-full');
  });

  it('shows the reason as visible text and in a keyboard-reachable tooltip', async () => {
    const user = userEvent.setup();
    render(<SpiritCard result={result('unverified')} displayName="X" />);
    expect(screen.getByText('unverified because')).toBeVisible();
    await user.tab();
    const why = screen.getByRole('button', { name: 'Why unverified?' });
    expect(why).toHaveFocus();
    expect(screen.getByRole('tooltip')).toHaveTextContent('unverified because');
  });

  it('applies the entrance delay and shows the test badge for test sources', () => {
    render(
      <SpiritCard
        result={result('available', { source: { kind: 'test' } } as Partial<AvailabilityResult>)}
        displayName="X"
        category={'social' as never}
        delayMs={135}
      />,
    );
    const card = screen.getByRole('article');
    expect(card.style.getPropertyValue('--spirit-delay')).toBe('135ms');
    expect(screen.getByText('TEST')).toBeInTheDocument();
  });

  it('Claim calls onClaim for available', () => {
    const onClaim = vi.fn();
    render(<SpiritCard result={result('available')} displayName="X" onClaim={onClaim} />);
    fireEvent.click(screen.getByRole('button', { name: 'Claim' }));
    expect(onClaim).toHaveBeenCalledTimes(1);
  });

  it('entranceDelay clamps invalid input to 0', () => {
    expect(entranceDelay(undefined)).toBe(0);
    expect(entranceDelay(-5)).toBe(0);
    expect(entranceDelay(Number.NaN)).toBe(0);
    expect(entranceDelay(44.6)).toBe(45);
  });
});

describe('StatePill', () => {
  it('exposes the reason via a focusable tooltip trigger instead of title', async () => {
    const user = userEvent.setup();
    render(<StatePill result={result('taken', { reason: 'Registered in 2019' })} label=".com" />);
    const pill = screen.getByRole('button', { name: /\.com/ });
    expect(pill).not.toHaveAttribute('title');
    expect(pill).toHaveTextContent('Taken');
    await user.tab();
    expect(pill).toHaveFocus();
    expect(screen.getByRole('tooltip')).toHaveTextContent('Registered in 2019');
    await act(async () => {
      await user.keyboard('{Escape}');
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it.each(STATES)('%s pill has no other state glyph or label', (state) => {
    render(<StatePill result={result(state)} label=".io" />);
    const pill = screen.getByRole('button');
    expect(pill).toHaveAttribute('data-state', state);
    for (const other of STATES.filter((s) => s !== state)) {
      expect(pill.textContent).not.toContain(SPIRIT_STATES[other].emoji);
      expect(pill.textContent).not.toContain(SPIRIT_STATES[other].label);
    }
  });
});
