import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { LiveViewFrame, LIVE_VIEW_CLOSE_MS } from './LiveViewFrame';

/** React stores a host element's props on `__reactProps$<id>`. */
function reactHandlerNames(el: Element): string[] {
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  const props = key ? ((el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}) : {};
  return Object.keys(props).filter((k) => /^on[A-Z]/.test(k) && typeof props[k] === 'function');
}

function renderFrame(mode: 'watch' | 'control' = 'watch') {
  const seen: string[] = [];
  const utils = render(
    <LiveViewFrame mode={mode} title="github" onClose={() => {}}>
      <canvas
        data-testid="sandbox"
        tabIndex={0}
        onClick={() => seen.push('click')}
        onKeyDown={() => seen.push('keydown')}
        onPointerDown={() => seen.push('pointerdown')}
        onWheel={() => seen.push('wheel')}
      />
    </LiveViewFrame>,
  );
  return { ...utils, seen };
}

describe('LiveViewFrame', () => {
  it('registers no React event handlers on the wrapper or its containers', () => {
    const { container } = renderFrame();
    const frame = container.querySelector('.ui-live-frame')!;
    const glass = container.querySelector('.ui-live-frame__glass')!;
    const head = container.querySelector('.ui-live-frame__head')!;
    expect(reactHandlerNames(frame)).toEqual([]);
    expect(reactHandlerNames(glass)).toEqual([]);
    expect(reactHandlerNames(head)).toEqual([]);
  });

  it('lets click, keydown, pointerdown, and wheel reach the sandbox untouched and keep bubbling', () => {
    const { seen } = renderFrame();
    const target = screen.getByTestId('sandbox');
    const outside = vi.fn();
    document.addEventListener('click', outside);
    document.addEventListener('keydown', outside);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('wheel', outside);

    const events = [
      new MouseEvent('click', { bubbles: true, cancelable: true }),
      new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }),
      new Event('pointerdown', { bubbles: true, cancelable: true }),
      new WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true }),
    ];
    for (const ev of events) {
      const notCanceled = target.dispatchEvent(ev);
      expect(notCanceled).toBe(true);
      expect(ev.defaultPrevented).toBe(false);
    }

    expect(seen).toEqual(['click', 'keydown', 'pointerdown', 'wheel']);
    expect(outside).toHaveBeenCalledTimes(4);
    document.removeEventListener('click', outside);
    document.removeEventListener('keydown', outside);
    document.removeEventListener('pointerdown', outside);
    document.removeEventListener('wheel', outside);
  });

  it('shows the LIVE badge and the mode indicator text', () => {
    const { rerender, container } = renderFrame('watch');
    const badge = container.querySelector('.ui-badge--live');
    expect(badge).toHaveTextContent('LIVE');
    expect(badge?.querySelector('.ui-badge__dot')).not.toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Watch mode');

    rerender(
      <LiveViewFrame mode="control" title="github">
        <canvas data-testid="sandbox" />
      </LiveViewFrame>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Control mode');
    expect(screen.queryByText('Watch mode')).toBeNull();
  });

  it('Close is a normal button that calls onClose after the iris closes', () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      const { container } = render(
        <LiveViewFrame mode="watch" title="github" onClose={onClose}>
          <canvas />
        </LiveViewFrame>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Close live view' }));
      expect(container.querySelector('.ui-live-frame')).toHaveClass('is-closing');
      expect(onClose).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(LIVE_VIEW_CLOSE_MS);
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('positions the iris at the origin relative to the frame', () => {
    const { container } = render(
      <LiveViewFrame mode="watch" origin={{ x: 40, y: 25 }}>
        <canvas />
      </LiveViewFrame>,
    );
    const frame = container.querySelector('.ui-live-frame') as HTMLElement;
    // jsdom lays out at 0,0, so the origin maps straight through.
    expect(frame.style.getPropertyValue('--iris-x')).toBe('40px');
    expect(frame.style.getPropertyValue('--iris-y')).toBe('25px');
  });

  it('defaults to watch mode with the iris at the frame centre', () => {
    const { container } = render(
      <LiveViewFrame title="github">
        <canvas />
      </LiveViewFrame>,
    );
    const frame = container.querySelector('.ui-live-frame') as HTMLElement;
    expect(frame).toHaveAttribute('data-mode', 'watch');
    // jsdom reports a 0x0 rect, so the centre is 0,0.
    expect(frame.style.getPropertyValue('--iris-x')).toBe('0px');
    expect(frame.style.getPropertyValue('--iris-y')).toBe('0px');
  });
});
