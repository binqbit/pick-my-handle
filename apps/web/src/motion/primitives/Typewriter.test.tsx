import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MotionProvider } from '../MotionProvider.js';
import { UI_PREFS_KEY } from '../prefs.js';
import { Typewriter, splitGraphemes } from './Typewriter.js';

function parts(container: HTMLElement) {
  const root = container.firstElementChild as HTMLElement;
  const [sr, anim] = Array.from(root.children) as HTMLElement[];
  return { root, sr: sr!, anim: anim! };
}

describe('splitGraphemes', () => {
  it('keeps emoji and Cyrillic intact', () => {
    expect(splitGraphemes('при👍🏽')).toEqual(['п', 'р', 'и', '👍🏽']);
  });
});

describe('Typewriter', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('announces the full text on first render and types the aria-hidden copy', () => {
    const onDone = vi.fn();
    const { container } = render(<Typewriter text="hi 👻" speed={10} onDone={onDone} />);
    const { root, sr, anim } = parts(container);

    expect(sr.textContent).toBe('hi 👻');
    expect(anim.getAttribute('aria-hidden')).toBe('true');
    expect(anim.textContent).toBe('');
    expect(root.querySelector('.m-typewriter-caret')).not.toBeNull();

    act(() => vi.advanceTimersByTime(200));
    expect(anim.textContent).toBe('hi');
    expect(onDone).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(200));
    expect(anim.textContent).toBe('hi 👻');
    expect(root.querySelector('.m-typewriter-caret')).toBeNull();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('shows the full text immediately under reduced motion', () => {
    localStorage.setItem(
      UI_PREFS_KEY,
      JSON.stringify({ userOverride: 'reduce', fxQuality: 'high' }),
    );
    const onDone = vi.fn();
    const { container } = render(
      <MotionProvider>
        <Typewriter text="<b>raw</b>" onDone={onDone} />
      </MotionProvider>,
    );
    const { root, anim } = parts(container);
    expect(anim.textContent).toBe('<b>raw</b>');
    expect(root.querySelector('b')).toBeNull();
    expect(root.querySelector('.m-typewriter-caret')).toBeNull();
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
