import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Badge, Button, Card, Checkbox, Chip, Input, Skeleton, Textarea, Toggle } from './index';

describe('Button', () => {
  it('renders variant, size, and legacy pmh-btn alias classes', () => {
    render(
      <Button variant="secondary" size="sm">
        Go
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Go' });
    expect(btn).toHaveClass('ui-btn', 'ui-btn--secondary', 'ui-btn--sm', 'pmh-btn', 'candy', 'sm');
    expect(btn).toHaveAttribute('type', 'button');
  });

  it('loading keeps the label as the name, shows the spinner, locks the idle width, and ignores clicks', () => {
    const onClick = vi.fn();
    const spy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ width: 137, height: 40 } as DOMRect);
    const { rerender, container } = render(<Button onClick={onClick}>Summon</Button>);
    rerender(
      <Button onClick={onClick} loading>
        Summon
      </Button>,
    );
    spy.mockRestore();
    const btn = screen.getByRole('button', { name: 'Summon' });
    expect(btn).toHaveAttribute('aria-busy', 'true');
    expect(btn.style.width).toBe('137px');
    expect(container.querySelector('.ui-flame-spinner')).not.toBeNull();
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('softDisabled stays focusable with aria-disabled and blocks activation', async () => {
    const onClick = vi.fn();
    render(
      <Button softDisabled onClick={onClick}>
        Continue
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Continue' });
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    await userEvent.tab();
    expect(btn).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('Input / Textarea', () => {
  it('associates label, hint, and invalid status', () => {
    render(
      <Input label="Handle" mono status="invalid" hint="Too short" statusIcon={<span>!</span>} />,
    );
    const input = screen.getByLabelText('Handle');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Too short');
    expect(input.getAttribute('placeholder')).toBe(' ');
    expect(input.closest('.ui-field')).toHaveClass('ui-field--mono', 'has-status-icon');
  });

  it('textarea renders with a label and counter', () => {
    render(<Textarea label="Bio" counter="3 / 160" defaultValue="abc" />);
    expect(screen.getByLabelText('Bio').tagName).toBe('TEXTAREA');
    expect(screen.getByText('3 / 160')).toBeInTheDocument();
  });
});

describe('Chip, Toggle, Checkbox', () => {
  it('chip exposes aria-pressed and legacy aliases', () => {
    render(
      <Chip active tone="available" count={3}>
        Free
      </Chip>,
    );
    const chip = screen.getByRole('button', { name: /Free/ });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(chip).toHaveClass('pmh-chip', 'active', 'state-available');
  });

  it('toggle is a labelled switch that flips on click', async () => {
    function Harness() {
      const [on, setOn] = useState(false);
      return <Toggle label="Include GitHub" checked={on} onChange={setOn} />;
    }
    render(<Harness />);
    const sw = screen.getByRole('switch', { name: 'Include GitHub' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(sw);
    expect(sw).toHaveAttribute('aria-checked', 'true');
  });

  it('checkbox is a native checkbox with label and description', async () => {
    const onChange = vi.fn();
    render(
      <Checkbox label="I understand" description="This cannot be undone" onChange={onChange} />,
    );
    const cb = screen.getByRole('checkbox', { name: 'I understand' });
    expect(cb).toHaveAccessibleDescription('This cannot be undone');
    await userEvent.click(cb);
    expect(cb).toBeChecked();
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('Card, Badge, Skeleton', () => {
  it('card renders the surface and keeps pmh-card only for flat/raised', () => {
    const { rerender, container } = render(
      <Card surface="raised" interactive spotlight as="section" />,
    );
    const el = container.firstElementChild!;
    expect(el.tagName).toBe('SECTION');
    expect(el).toHaveClass('ui-card--raised', 'is-interactive', 'has-spotlight', 'pmh-card');
    rerender(<Card surface="parchment" />);
    expect(container.firstElementChild).not.toHaveClass('pmh-card');
  });

  it('badges have default text and legacy aliases', () => {
    render(
      <>
        <Badge kind="test" />
        <Badge kind="ai" />
        <Badge kind="category">social</Badge>
        <Badge kind="live" />
      </>,
    );
    expect(screen.getByText('TEST')).toHaveClass('pmh-badge-test');
    expect(screen.getByText('AI')).toHaveClass('pmh-badge-ai');
    expect(screen.getByText('social')).toHaveClass('pmh-badge-cat');
    expect(screen.getByText('LIVE').querySelector('.ui-badge__dot')).not.toBeNull();
  });

  it('skeleton has fixed dimensions and is hidden from AT', () => {
    const { container } = render(<Skeleton width={120} height={14} />);
    const el = container.firstElementChild as HTMLElement;
    expect(el).toHaveAttribute('aria-hidden', 'true');
    expect(el.style.inlineSize).toBe('120px');
    expect(el.style.blockSize).toBe('14px');
  });
});

describe('primitive CSS', () => {
  const dir = resolve(process.cwd(), 'src/ui');
  const files = readdirSync(dir).filter((f) => f.endsWith('.css'));
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');

  it.each(files)('%s puts rules in the components layer', (file) => {
    const css = strip(readFileSync(resolve(dir, file), 'utf8'));
    expect(css).toMatch(/@layer components\s*\{/);
  });

  it.each(files)('%s transitions only transform and opacity', (file) => {
    const css = strip(readFileSync(resolve(dir, file), 'utf8'));
    for (const m of css.matchAll(/transition\s*:\s*([^;]+);/g)) {
      const value = m[1]!.trim();
      if (value === 'none') continue;
      for (const part of value.split(',')) {
        expect(part.trim().split(/\s+/)[0]).toMatch(/^(transform|opacity)$/);
      }
    }
  });
});
