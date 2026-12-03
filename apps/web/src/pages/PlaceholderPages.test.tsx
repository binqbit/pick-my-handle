import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ComponentType } from 'react';
import { BrandPage } from './BrandPage';
import { SecurityPage } from './SecurityPage';

const CASES: Array<{ name: string; Page: ComponentType; heading: string; title: string; text: RegExp }> = [
  {
    name: 'BrandPage',
    Page: BrandPage,
    heading: 'Brand',
    title: 'Brand setup',
    text: /custom or generated avatar/,
  },
  {
    name: 'SecurityPage',
    Page: SecurityPage,
    heading: 'Security',
    title: 'Security recommendations',
    text: /two-factor authentication and account recovery/,
  },
];

describe.each(CASES)('$name', ({ Page, heading, title, text }) => {
  it('renders only a StageHeader and a "soon" StageEmpty', () => {
    const { container } = render(<Page />);
    const root = container.firstElementChild!;
    const children = Array.from(root.children);
    expect(children).toHaveLength(2);
    expect(children[0]).toHaveClass('ui-stage-header');
    expect(children[1]).toHaveClass('ui-stage-empty');
    expect(children[1]).toHaveAttribute('data-variant', 'soon');

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(heading);
    expect(screen.getByRole('heading', { level: 2, name: title })).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByText('Coming soon')).toBeInTheDocument();
  });

  it('has no artwork beyond the two stage sigils', () => {
    const { container } = render(<Page />);
    expect(container.querySelectorAll('img, picture, video, canvas')).toHaveLength(0);
    const svgs = Array.from(container.querySelectorAll('svg'));
    expect(svgs).toHaveLength(2);
    for (const svg of svgs) {
      expect(svg.closest('.ui-stage-header__sigil, .ui-stage-empty__sigil')).not.toBeNull();
    }
  });
});
