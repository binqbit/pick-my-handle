import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import fc from 'fast-check';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

function Counter() {
  const [n, setN] = useState(0);
  return (
    <button type="button" onClick={() => setN((v) => v + 1)}>
      count {n}
    </button>
  );
}

describe('test infrastructure', () => {
  it('renders React into jsdom and handles user events', async () => {
    render(<Counter />);
    const button = screen.getByRole('button', { name: 'count 0' });
    expect(button).toBeInTheDocument();
    await userEvent.click(button);
    expect(button).toHaveTextContent('count 1');
  });

  it('provides matchMedia, IntersectionObserver and requestAnimationFrame stubs', async () => {
    expect(window.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(false);
    const io = new IntersectionObserver(() => {});
    expect(() => io.observe(document.body)).not.toThrow();
    const t = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    expect(typeof t).toBe('number');
  });

  it('runs fast-check properties', () => {
    fc.assert(fc.property(fc.integer(), fc.integer(), (a, b) => a + b === b + a));
  });
});
