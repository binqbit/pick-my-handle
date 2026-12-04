import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { StageEmpty, StageHeader } from './index';

describe('StageHeader', () => {
  it('renders eyebrow, focusable h1 with sigil, subtitle and aside', () => {
    const { container } = render(
      <StageHeader
        stage="plan"
        title="Plan your launch"
        subtitle="Pick your platforms"
        aside={<span>live</span>}
      />,
    );
    expect(container.querySelector('.ui-stage-header__eyebrow')).toHaveTextContent(
      'Stage 2 · Draw the circle',
    );
    const h1 = screen.getByRole('heading', { level: 1, name: 'Plan your launch' });
    expect(h1).toHaveAttribute('tabindex', '-1');
    const sigil = h1.querySelector('svg');
    expect(sigil).toHaveAttribute('data-sigil', 'plan');
    expect(sigil).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Pick your platforms')).toBeInTheDocument();
    expect(screen.getByText('live')).toBeInTheDocument();
  });

  it('omits subtitle and aside when not given', () => {
    const { container } = render(<StageHeader stage="launch" title="Register" />);
    expect(container.querySelector('.ui-stage-header__eyebrow')).toHaveTextContent(
      'Stage 4 · Cast the spells',
    );
    expect(container.querySelector('.ui-stage-header__subtitle')).toBeNull();
    expect(container.querySelector('.ui-stage-header__aside')).toBeNull();
  });
});

describe('StageEmpty', () => {
  it('soon variant shows the stage sigil, title, text and tag', () => {
    const { container } = render(
      <StageEmpty variant="soon" stage="brand" title="Brand setup" text="Dress up each account." />,
    );
    expect(container.querySelector('svg')).toHaveAttribute('data-sigil', 'brand');
    expect(screen.getByRole('heading', { level: 2, name: 'Brand setup' })).toBeInTheDocument();
    expect(screen.getByText('Dress up each account.')).toBeInTheDocument();
    expect(screen.getByText('Coming soon')).toBeInTheDocument();
  });

  it('locked variant shows the padlock and runs the CTA', () => {
    const onClick = vi.fn();
    const { container } = render(
      <StageEmpty
        variant="locked"
        stage="launch"
        title="The door is sealed"
        action={{ label: 'Go to Plan', onClick }}
      />,
    );
    expect(container.querySelector('svg')).toHaveAttribute('data-sigil', 'lock');
    expect(container.firstElementChild).toHaveAttribute('data-variant', 'locked');
    fireEvent.click(screen.getByRole('button', { name: 'Go to Plan' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('empty variant accepts a node as the action', () => {
    render(<StageEmpty variant="empty" title="Nothing yet" action={<a href="/">Search</a>} />);
    expect(screen.queryByText('Coming soon')).toBeNull();
    expect(screen.getByRole('link', { name: 'Search' })).toBeInTheDocument();
  });
});
