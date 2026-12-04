import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { SealGate } from './SealGate';

function Harness({
  onConfirm = () => {},
  onUnconfirm = () => {},
}: {
  onConfirm?: () => void;
  onUnconfirm?: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <SealGate
      confirmed={confirmed}
      onConfirm={() => {
        onConfirm();
        setConfirmed(true);
      }}
      onUnconfirm={() => {
        onUnconfirm();
        setConfirmed(false);
      }}
    />
  );
}

describe('SealGate', () => {
  it('"Confirm plan" is reachable by Tab and confirms on a single Enter', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);
    const btn = screen.getByRole('button', { name: 'Confirm plan' });
    // Tab order: the seal first, then "Confirm plan".
    await user.tab();
    await user.tab();
    expect(btn).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Plan sealed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm plan' })).toBeNull();
  });

  it('a keyboard click on the seal confirms in one activation', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);
    await user.tab();
    expect(screen.getByRole('button', { name: 'Hold to seal the plan' })).toHaveFocus();
    await user.keyboard(' ');
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('"Break the seal" un-confirms and restores the unconfirmed gate', async () => {
    const user = userEvent.setup();
    const onUnconfirm = vi.fn();
    render(<Harness onUnconfirm={onUnconfirm} />);
    await user.click(screen.getByRole('button', { name: 'Confirm plan' }));
    await user.click(screen.getByRole('button', { name: 'Break the seal' }));
    expect(onUnconfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Confirm plan' })).toBeInTheDocument();
    expect(screen.queryByText('Plan sealed')).toBeNull();
  });

  it('disabled keeps controls focusable but inert, with the reason described', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <SealGate
        confirmed={false}
        onConfirm={onConfirm}
        onUnconfirm={() => {}}
        disabled
        disabledReason="Pick a service"
      />,
    );
    const btn = screen.getByRole('button', { name: 'Confirm plan' });
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).toHaveAccessibleDescription('Pick a service');
    await user.click(btn);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  describe('press and hold', () => {
    let clock = 0;
    let frames: FrameRequestCallback[] = [];
    const flush = (to: number) =>
      act(() => {
        clock = to;
        const run = frames;
        frames = [];
        run.forEach((f) => f(clock));
      });

    beforeEach(() => {
      clock = 0;
      frames = [];
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
      vi.stubGlobal('cancelAnimationFrame', () => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it('confirms once after a 600 ms hold', () => {
      const onConfirm = vi.fn();
      render(<Harness onConfirm={onConfirm} />);
      const seal = screen.getByRole('button', { name: 'Hold to seal the plan' });
      fireEvent.pointerDown(seal, { button: 0 });
      flush(300);
      expect(onConfirm).not.toHaveBeenCalled();
      flush(600);
      expect(onConfirm).toHaveBeenCalledTimes(1);
      flush(900);
      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Plan sealed')).toBeInTheDocument();
    });

    it('an early release does not confirm and drains the ring within 200 ms', () => {
      const onConfirm = vi.fn();
      const { container } = render(<Harness onConfirm={onConfirm} />);
      const seal = screen.getByRole('button', { name: 'Hold to seal the plan' });
      const fill = container.querySelector('.ui-seal__ring-fill') as SVGCircleElement;
      const full = parseFloat(fill.style.strokeDashoffset);
      fireEvent.pointerDown(seal, { button: 0 });
      flush(300);
      expect(parseFloat(fill.style.strokeDashoffset)).toBeLessThan(full);
      clock = 400;
      fireEvent.pointerUp(seal);
      flush(500);
      flush(600);
      expect(onConfirm).not.toHaveBeenCalled();
      expect(parseFloat(fill.style.strokeDashoffset)).toBeCloseTo(full);
      expect(seal).toBeInTheDocument();
    });
  });
});
