import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DatePicker } from '../components/DatePicker';
import { MotionProvider } from '../motion/MotionProvider';
import { Tooltip } from './Tooltip';
import { computeAnchoredPosition, VIEWPORT_MARGIN } from './useAnchoredPosition';

// CSS imports are stubbed in tests, so read the sources directly.
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const tokens = read('src/styles/tokens.css');
const theme = read('src/styles/theme.css');

function z(name: string): number {
  const m = new RegExp(`--z-${name}:\\s*(-?\\d+)`).exec(tokens);
  if (!m) throw new Error(`--z-${name} missing`);
  return Number(m[1]);
}

describe('z-index layering', () => {
  it('orders the layers: sticky < header < popover < overlay < drawer < modal < popup < toast', () => {
    const order = [
      'sticky',
      'header',
      'popover',
      'overlay',
      'drawer',
      'modal',
      'popup',
      'toast',
    ].map(z);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(new Set(order).size).toBe(order.length);
  });

  it('legacy live view, chat and date picker rules use the token map, not raw numbers', () => {
    const rule = (sel: string) => {
      const i = theme.indexOf(`${sel} {`);
      return theme.slice(i, theme.indexOf('}', i));
    };
    expect(rule('.pmh-sv-overlay')).toMatch(/z-index:\s*var\(--z-overlay\)/);
    expect(rule('.pmh-dp-pop')).toMatch(/z-index:\s*var\(--z-popup\)/);
    for (const sel of ['.pmh-chat-fab', '.pmh-chat-scrim', '.pmh-chat']) {
      expect(rule(sel)).toMatch(/z-index:\s*(var|calc)\(.*--z-drawer/);
    }
  });
});

describe('computeAnchoredPosition', () => {
  const vp = { width: 1000, height: 800 };
  const anchor = (top: number, left: number, w = 100, h = 40) => ({
    top,
    left,
    width: w,
    height: h,
    right: left + w,
    bottom: top + h,
  });

  it('places the panel below the anchor, start-aligned', () => {
    expect(
      computeAnchoredPosition(
        anchor(100, 50),
        { width: 290, height: 300 },
        vp,
        'bottom',
        'start',
        6,
      ),
    ).toEqual({
      top: 146,
      left: 50,
      side: 'bottom',
    });
  });

  it('flips above when there is no room below', () => {
    const pos = computeAnchoredPosition(
      anchor(700, 50),
      { width: 290, height: 300 },
      vp,
      'bottom',
      'start',
      6,
    );
    expect(pos.side).toBe('top');
    expect(pos.top).toBe(700 - 6 - 300);
  });

  it('always keeps the panel inside the viewport', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 760 }),
        fc.integer({ min: 0, max: 900 }),
        fc.integer({ min: 20, max: 400 }),
        fc.integer({ min: 20, max: 400 }),
        fc.constantFrom('top' as const, 'bottom' as const),
        fc.constantFrom('start' as const, 'center' as const, 'end' as const),
        (top, left, w, h, side, align) => {
          const p = computeAnchoredPosition(
            anchor(top, left),
            { width: w, height: h },
            vp,
            side,
            align,
            8,
          );
          return (
            p.left >= VIEWPORT_MARGIN &&
            p.left + w <= vp.width - VIEWPORT_MARGIN &&
            p.top >= VIEWPORT_MARGIN &&
            p.top + h <= vp.height - VIEWPORT_MARGIN
          );
        },
      ),
    );
  });
});

describe('portalled popups escape clipping parents', () => {
  it('renders the date picker calendar in <body>, fixed, and keeps it open on inside clicks', () => {
    let value = '';
    const { container } = render(
      <MotionProvider>
        <div style={{ overflow: 'hidden', isolation: 'isolate' }} data-testid="card">
          <DatePicker value={value} onChange={(v) => (value = v)} placeholder="Pick" />
        </div>
      </MotionProvider>,
    );
    fireEvent.click(screen.getByText('Pick'));
    const dialog = screen.getByRole('dialog', { name: 'Choose date' });
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.style.top).toMatch(/px$/);

    // A mousedown inside the portalled panel is not an "outside" click.
    fireEvent.mouseDown(within(dialog).getByRole('button', { name: 'Previous month' }));
    expect(screen.getByRole('dialog', { name: 'Choose date' })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: '1' }));
    expect(value).toMatch(/^\d{4}-\d{2}-01$/);
  });

  it('renders the tooltip in <body> and still links it to the trigger', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <MotionProvider>
        <div style={{ overflow: 'hidden' }}>
          <Tooltip content="Why taken">
            <button type="button">why</button>
          </Tooltip>
        </div>
      </MotionProvider>,
    );
    await user.tab();
    const tip = screen.getByRole('tooltip');
    expect(container.contains(tip)).toBe(false);
    expect(tip.parentElement).toBe(document.body);
    expect(screen.getByRole('button', { name: 'why' })).toHaveAttribute('aria-describedby', tip.id);
    // jsdom rects are all 0 (no room above), so only check that a side was resolved.
    expect(['top', 'bottom']).toContain(tip.dataset.side);
    act(() => {
      fireEvent.keyDown(screen.getByRole('button', { name: 'why' }), { key: 'Escape' });
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
