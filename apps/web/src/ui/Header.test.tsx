import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MotionProvider } from '../motion/MotionProvider';
import { UI_PREFS_KEY } from '../motion/prefs';
import { AgentPresence } from './AgentPresence';
import { Header, clampProgress } from './Header';

function renderHeader(props: Partial<Parameters<typeof Header>[0]> = {}) {
  const onRestart = props.onRestart ?? vi.fn();
  render(
    <MotionProvider>
      <Header agentStatus="online" onRestart={onRestart} {...props} />
    </MotionProvider>,
  );
  return { onRestart };
}

describe('Header', () => {
  beforeEach(() => localStorage.clear());

  it('renders the logotype and no stage route links', () => {
    renderHeader();
    const header = screen.getByRole('banner');
    expect(header).toHaveTextContent('PickMyHandle');
    expect(within(header).queryAllByRole('link')).toHaveLength(0);
    expect(within(header).queryByRole('navigation')).toBeNull();
  });

  it('motion menu offers exactly System / Reduce / Full and persists the choice', async () => {
    const user = userEvent.setup();
    renderHeader();
    await user.click(screen.getByRole('button', { name: 'Motion' }));
    const motion = screen.getByRole('group', { name: 'Motion' });
    const radios = within(motion).getAllByRole('radio');
    expect(radios.map((r) => r.parentElement?.textContent)).toEqual(['System', 'Reduce', 'Full']);
    await user.click(within(motion).getByLabelText('Reduce'));
    expect(JSON.parse(localStorage.getItem(UI_PREFS_KEY) ?? '{}').userOverride).toBe('reduce');
    expect(document.documentElement.dataset.motion).toBe('reduce');

    const fx = screen.getByRole('group', { name: 'Effects quality' });
    await user.click(within(fx).getByLabelText('Off'));
    expect(JSON.parse(localStorage.getItem(UI_PREFS_KEY) ?? '{}').fxQuality).toBe('off');
  });

  it('restart asks for confirmation before calling onRestart', async () => {
    const user = userEvent.setup();
    const { onRestart } = renderHeader();
    await user.click(screen.getByRole('button', { name: 'Restart' }));
    const dialog = screen.getByRole('dialog', { name: 'Start a new launch?' });
    await user.click(within(dialog).getByRole('button', { name: 'Keep going' }));
    expect(onRestart).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Restart' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restart' }));
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it('progress filament reports the clamped percentage', () => {
    renderHeader({ progress: 0.426 });
    const bar = screen.getByRole('progressbar', { name: 'Launch progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '43');
  });

  it('clampProgress always lands in [0, 1]', () => {
    fc.assert(
      fc.property(fc.oneof(fc.double(), fc.constant(undefined)), (v) => {
        const p = clampProgress(v);
        return p >= 0 && p <= 1;
      }),
    );
  });
});

describe('AgentPresence', () => {
  it.each([
    ['online', 'Agent online'],
    ['connecting', 'Agent connecting'],
  ] as const)('%s shows a text label and no button', (status, label) => {
    const { container } = render(<AgentPresence status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.querySelector(`[data-status="${status}"]`)).not.toBeNull();
  });

  it('offline opens a popover with the pnpm dev:agent hint', async () => {
    const user = userEvent.setup();
    render(<AgentPresence status="offline" />);
    const btn = screen.getByRole('button', { name: /Agent offline/ });
    await user.click(btn);
    const dialog = screen.getByRole('dialog', { name: 'The agent is asleep' });
    expect(dialog).toHaveTextContent('pnpm dev:agent');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(btn).toHaveFocus();
  });

  it('stops orb animations under reduced motion and loops only for online/connecting', () => {
    const css = readFileSync(resolve(__dirname, 'AgentPresence.css'), 'utf8');
    expect(css).toMatch(
      /:root\[data-motion='reduce'\] \.ui-presence__orb > span \{\s*animation: none !important;\s*\}/,
    );
    const infiniteRules = css.split('}').filter((r) => r.includes('infinite'));
    expect(infiniteRules.length).toBeGreaterThan(0);
    for (const rule of infiniteRules) expect(rule).toMatch(/data-status='(online|connecting)'/);
    const headerCss = readFileSync(resolve(__dirname, 'Header.css'), 'utf8');
    expect(headerCss).not.toMatch(/infinite/);
  });
});
