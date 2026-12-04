import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { CoverageMode } from '@pmh/core';
import { CoverageDial, dialRings } from './CoverageDial';
import { CoverageModes, radioKeyTarget, type CoverageModeOption } from './CoverageModes';

const IDS: CoverageMode[] = ['mandatoryOnly', 'mandatoryPlusFuture', 'all'];
const MODES: CoverageModeOption<CoverageMode>[] = [
  { id: 'mandatoryOnly', label: 'Mandatory', description: 'Top services.', count: 5 },
  { id: 'mandatoryPlusFuture', label: 'Mandatory + future', description: 'Plus growth.', count: 8 },
  { id: 'all', label: 'All supported', description: 'Everywhere.', count: 12 },
];

function Harness({ initial = 'mandatoryOnly' as CoverageMode }) {
  const [mode, setMode] = useState<CoverageMode>(initial);
  return (
    <>
      <CoverageDial modes={IDS} value={mode} />
      <CoverageModes modes={MODES} value={mode} onChange={setMode} />
    </>
  );
}

const litRings = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-ring]')]
    .filter((g) => g.hasAttribute('data-lit'))
    .map((g) => g.getAttribute('data-ring'));

describe('dialRings', () => {
  it('lights the selected ring and all inner rings', () => {
    expect(dialRings(IDS, 'mandatoryOnly').map((r) => r.lit)).toEqual([true, false, false]);
    expect(dialRings(IDS, 'mandatoryPlusFuture').map((r) => r.lit)).toEqual([true, true, false]);
    expect(dialRings(IDS, 'all').map((r) => r.lit)).toEqual([true, true, true]);
    expect(dialRings(IDS, 'all').map((r) => r.selected)).toEqual([false, false, true]);
  });
});

describe('radioKeyTarget', () => {
  it('wraps arrows and handles Home/End', () => {
    expect(radioKeyTarget('ArrowRight', 2, 3)).toBe(0);
    expect(radioKeyTarget('ArrowDown', 0, 3)).toBe(1);
    expect(radioKeyTarget('ArrowLeft', 0, 3)).toBe(2);
    expect(radioKeyTarget('ArrowUp', 2, 3)).toBe(1);
    expect(radioKeyTarget('Home', 2, 3)).toBe(0);
    expect(radioKeyTarget('End', 0, 3)).toBe(2);
    expect(radioKeyTarget('a', 0, 3)).toBeNull();
  });
});

describe('CoverageModes + CoverageDial', () => {
  it('renders a radiogroup with exactly one checked, tabbable radio', () => {
    render(<Harness initial="mandatoryPlusFuture" />);
    expect(screen.getByRole('radiogroup', { name: 'Coverage mode' })).toBeInTheDocument();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(radios.filter((r) => r.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    expect(screen.getByRole('radio', { checked: true })).toHaveTextContent('Mandatory + future');
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
  });

  it('dial is decorative and marks inner rings lit', () => {
    const { container } = render(<Harness initial="mandatoryPlusFuture" />);
    expect(screen.getByTestId('coverage-dial')).toHaveAttribute('aria-hidden', 'true');
    expect(litRings(container)).toEqual(['mandatoryOnly', 'mandatoryPlusFuture']);
  });

  it('arrow keys move selection and focus; the dial follows in the same render', () => {
    const { container } = render(<Harness />);
    const radios = screen.getAllByRole('radio');
    radios[0]!.focus();
    fireEvent.keyDown(radios[0]!, { key: 'ArrowRight' });
    expect(radios[1]).toHaveAttribute('aria-checked', 'true');
    expect(document.activeElement).toBe(radios[1]);
    expect(litRings(container)).toEqual(['mandatoryOnly', 'mandatoryPlusFuture']);

    fireEvent.keyDown(radios[1]!, { key: 'End' });
    expect(radios[2]).toHaveAttribute('aria-checked', 'true');
    expect(litRings(container)).toEqual(IDS);

    fireEvent.keyDown(radios[2]!, { key: 'ArrowDown' });
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    expect(litRings(container)).toEqual(['mandatoryOnly']);

    fireEvent.keyDown(radios[0]!, { key: 'ArrowUp' });
    expect(radios[2]).toHaveAttribute('aria-checked', 'true');
    expect(screen.getAllByRole('radio', { checked: true })).toHaveLength(1);
  });

  it('click, Space and Enter select', () => {
    const onChange = vi.fn();
    render(<CoverageModes modes={MODES} value="mandatoryOnly" onChange={onChange} />);
    const radios = screen.getAllByRole('radio');
    fireEvent.click(radios[2]!);
    expect(onChange).toHaveBeenLastCalledWith('all');
    fireEvent.keyDown(radios[1]!, { key: ' ' });
    expect(onChange).toHaveBeenLastCalledWith('mandatoryPlusFuture');
    fireEvent.keyDown(radios[0]!, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('mandatoryOnly');
  });
});
