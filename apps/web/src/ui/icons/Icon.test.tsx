import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { STAGES, type StageSigil } from '../../stages/stages';
import { Icon, SIGIL_IDS, SIGIL_PATHS, sigilFor, type SigilId } from './index';

// Compile-time check: every stage sigil name is a valid SigilId.
const _stageSigilIsSigilId: SigilId = 'search' as StageSigil;
void _stageSigilIsSigilId;

describe('Icon', () => {
  it('is decorative by default: aria-hidden, currentColor stroke, no fill, 24px', () => {
    const { container } = render(<Icon name="skull" />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).not.toHaveAttribute('role');
    expect(svg).not.toHaveAttribute('aria-label');
    expect(svg).toHaveAttribute('stroke', 'currentColor');
    expect(svg).toHaveAttribute('fill', 'none');
    expect(svg).toHaveAttribute('stroke-width', '1.5');
    expect(svg).toHaveAttribute('width', '24');
    expect(svg).toHaveAttribute('viewBox', '0 0 24 24');
    expect(svg).toHaveClass('pmh-icon');
  });

  it('with a label becomes an accessible image and drops aria-hidden', () => {
    render(
      <button type="button">
        <Icon name="lock" label="Locked" />
      </button>,
    );
    const img = screen.getByRole('img', { name: 'Locked' });
    expect(img).not.toHaveAttribute('aria-hidden');
    expect(screen.getByRole('button', { name: 'Locked' })).toBeInTheDocument();
  });

  it('renders every sigil as stroked paths normalised for draw-on', () => {
    for (const id of SIGIL_IDS) {
      const { container, unmount } = render(<Icon name={id} className="extra" />);
      const svg = container.querySelector('svg')!;
      expect(svg).toHaveClass('pmh-icon', 'extra');
      const paths = svg.querySelectorAll('path');
      expect(paths.length).toBe(SIGIL_PATHS[id].length);
      expect(paths.length).toBeGreaterThan(0);
      paths.forEach((p) => {
        expect(p.getAttribute('d')).toMatch(/^M/);
        expect(p).toHaveAttribute('pathLength', '1');
      });
      unmount();
    }
  });

  it('every sigil is decorative by default and strokes with currentColor only', () => {
    for (const id of SIGIL_IDS) {
      const { container, unmount } = render(<Icon name={id} />);
      const svg = container.querySelector('svg')!;
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      expect(svg).not.toHaveAttribute('role');
      expect(svg).not.toHaveAttribute('aria-label');
      expect(svg).toHaveAttribute('stroke', 'currentColor');
      expect(svg).toHaveAttribute('fill', 'none');
      // Paths must inherit the colour; no hard-coded stroke, fill, or color anywhere.
      svg.querySelectorAll('*').forEach((el) => {
        expect(el).not.toHaveAttribute('stroke');
        expect(el).not.toHaveAttribute('fill');
        expect(el).not.toHaveAttribute('color');
      });
      unmount();
    }
  });

  it('every sigil with a label exposes role="img" + aria-label and no aria-hidden', () => {
    for (const id of SIGIL_IDS) {
      const { unmount } = render(<Icon name={id} label={`${id} sigil`} />);
      const img = screen.getByRole('img', { name: `${id} sigil` });
      expect(img).toHaveAttribute('aria-label', `${id} sigil`);
      expect(img).not.toHaveAttribute('aria-hidden');
      expect(img).toHaveAttribute('stroke', 'currentColor');
      unmount();
    }
  });
});

describe('sigilFor', () => {
  it('maps every stage to its stage sigil (launch -> register)', () => {
    for (const stage of STAGES) {
      expect(sigilFor(stage.id)).toBe(stage.sigil);
    }
    expect(sigilFor('launch')).toBe('register');
  });
});
