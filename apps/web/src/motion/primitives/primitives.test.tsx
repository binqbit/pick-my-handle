import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MotionProvider } from '../MotionProvider.js';
import { UI_PREFS_KEY } from '../prefs.js';
import { CountUp, countUpValue } from './CountUp.js';
import { cancelAnimations } from './dom.js';
import { Flicker } from './Flicker.js';
import { Magnetic, magneticOffset, MAGNETIC_MAX_PX } from './Magnetic.js';
import { Reveal } from './Reveal.js';
import { Stagger } from './Stagger.js';
import { useSpotlight } from './useSpotlight.js';

function setReduced() {
  localStorage.setItem(UI_PREFS_KEY, JSON.stringify({ userOverride: 'reduce', fxQuality: 'high' }));
}

/** Controllable IntersectionObserver that counts instances. */
class FakeIO {
  static instances: FakeIO[] = [];
  observed = new Set<Element>();
  constructor(public cb: IntersectionObserverCallback) {
    FakeIO.instances.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
  takeRecords() {
    return [];
  }
  fire(el: Element) {
    this.cb([{ target: el, isIntersecting: true } as IntersectionObserverEntry], this as never);
  }
}

/** jsdom has no PointerEvent; build one from MouseEvent so clientX/pointerType survive. */
function pointer(el: Element, type: string, clientX = 0, clientY = 0, pointerType = 'mouse') {
  const e = new MouseEvent(type, { bubbles: true, clientX, clientY });
  Object.defineProperty(e, 'pointerType', { value: pointerType });
  act(() => {
    el.dispatchEvent(e);
  });
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Reveal', () => {
  it('enters on mount with the chosen style and settles to done after animationend', () => {
    const { getByText } = render(
      <Reveal from="blur" delay={90}>
        hi
      </Reveal>,
    );
    const el = getByText('hi');
    expect(el).toHaveClass('m-reveal');
    expect(el.dataset.reveal).toBe('blur');
    expect(el.dataset.revealState).toBe('in');
    expect(el.style.getPropertyValue('--reveal-delay')).toBe('90ms');
    fireEvent.animationEnd(el);
    expect(el.dataset.revealState).toBe('done');
  });

  it('uses one shared IntersectionObserver for every inView Reveal and enters once seen', () => {
    FakeIO.instances = [];
    vi.stubGlobal('IntersectionObserver', FakeIO);
    const { getByText } = render(
      <>
        <Reveal inView>a</Reveal>
        <Reveal inView>b</Reveal>
      </>,
    );
    expect(FakeIO.instances).toHaveLength(1);
    const io = FakeIO.instances[0]!;
    const a = getByText('a');
    expect(a.dataset.revealState).toBe('pending');
    expect(io.observed.size).toBe(2);
    act(() => io.fire(a));
    expect(a.dataset.revealState).toBe('in');
    expect(getByText('b').dataset.revealState).toBe('pending');
    expect(io.observed.has(a)).toBe(false);
  });

  it('drops the delay under reduced motion', () => {
    setReduced();
    const { getByText } = render(
      <MotionProvider>
        <Reveal delay={200}>x</Reveal>
      </MotionProvider>,
    );
    expect(getByText('x').style.getPropertyValue('--reveal-delay')).toBe('');
  });
});

describe('cancelAnimations', () => {
  it('cancels every running animation in the subtree', () => {
    const cancel = vi.fn();
    const el = document.createElement('div');
    const getAnimations = vi.fn(() => [{ cancel }, { cancel }] as unknown as Animation[]);
    Object.defineProperty(el, 'getAnimations', { value: getAnimations });
    cancelAnimations(el);
    expect(getAnimations).toHaveBeenCalledWith({ subtree: true });
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('runs on unmount of a Reveal', () => {
    const cancel = vi.fn();
    // jsdom lacks getAnimations; install one for this test only.
    const proto = Element.prototype as { getAnimations?: unknown };
    const original = proto.getAnimations;
    proto.getAnimations = () => [{ cancel }];
    try {
      const { unmount } = render(<Reveal>gone</Reveal>);
      unmount();
      expect(cancel).toHaveBeenCalled();
    } finally {
      if (original) proto.getAnimations = original;
      else delete proto.getAnimations;
    }
  });
});

describe('Stagger', () => {
  it('sets a zero-based --i on each element child and passes step/max as CSS vars', () => {
    const { container } = render(
      <Stagger step={30} max={90}>
        <span>a</span>
        {null}
        <span style={{ color: 'red' }}>b</span>
        <span>c</span>
      </Stagger>,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveClass('m-stagger');
    expect(root.style.getPropertyValue('--stagger-step')).toBe('30ms');
    expect(root.style.getPropertyValue('--stagger-cap')).toBe('90ms');
    const kids = Array.from(root.children) as HTMLElement[];
    expect(kids.map((k) => k.style.getPropertyValue('--i'))).toEqual(['0', '1', '2']);
    expect(kids[1]!.style.color).toBe('red');
  });
});

describe('Magnetic', () => {
  it('clamps drift to 6px per axis', () => {
    expect(magneticOffset(8, -4, 0.25)).toEqual({ x: 2, y: -1 });
    expect(magneticOffset(1000, -1000, 1)).toEqual({ x: MAGNETIC_MAX_PX, y: -MAGNETIC_MAX_PX });
    expect(magneticOffset(Number.NaN, 10, -1)).toEqual({ x: 0, y: 0 });
  });

  it('writes CSS vars once per frame for mouse and ignores touch', () => {
    vi.useFakeTimers();
    const { getByText } = render(<Magnetic strength={1}>btn</Magnetic>);
    const el = getByText('btn');
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 40 }) as DOMRect;

    pointer(el, 'pointermove', 90, 20, 'touch');
    act(() => vi.advanceTimersByTime(20));
    expect(el.style.getPropertyValue('--mag-x')).toBe('');

    pointer(el, 'pointermove', 52, 20);
    pointer(el, 'pointermove', 100, 0);
    act(() => vi.advanceTimersByTime(20));
    expect(el.style.getPropertyValue('--mag-x')).toBe('6.00px');
    expect(el.style.getPropertyValue('--mag-y')).toBe('-6.00px');
    expect(el.dataset.magneticActive).toBe('');

    pointer(el, 'pointerleave');
    expect(el.style.getPropertyValue('--mag-x')).toBe('');
    expect(el.dataset.magneticActive).toBeUndefined();
  });

  it('does nothing under reduced motion', () => {
    vi.useFakeTimers();
    setReduced();
    const { getByText } = render(
      <MotionProvider>
        <Magnetic strength={1}>btn</Magnetic>
      </MotionProvider>,
    );
    const el = getByText('btn');
    pointer(el, 'pointermove', 100, 0);
    act(() => vi.advanceTimersByTime(20));
    expect(el.style.getPropertyValue('--mag-x')).toBe('');
  });
});

describe('CountUp', () => {
  it('countUpValue starts at from and ends exactly at to', () => {
    expect(countUpValue(0, 40, 0, 600)).toBe(0);
    expect(countUpValue(0, 40, 600, 600)).toBe(40);
    const mid = countUpValue(0, 40, 300, 600);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(40);
    expect(countUpValue(5, 9, 10, 0)).toBe(9);
  });

  it('animates to the final value with tabular figures', () => {
    vi.useFakeTimers();
    const { container } = render(<CountUp to={12} ms={200} />);
    const root = container.firstElementChild as HTMLElement;
    const visual = root.querySelector('[aria-hidden="true"]')!;
    expect(root).toHaveClass('m-countup');
    expect(root.querySelector('.m-countup-sr')!.textContent).toBe('12');
    expect(visual.textContent).toBe('0');
    act(() => vi.advanceTimersByTime(400));
    expect(visual.textContent).toBe('12');
  });

  it('shows the final value immediately under reduced motion', () => {
    setReduced();
    const { container } = render(
      <MotionProvider>
        <CountUp to={7} format={(n) => `${n} names`} />
      </MotionProvider>,
    );
    expect(container.querySelector('[aria-hidden="true"]')!.textContent).toBe('7 names');
  });
});

describe('Flicker', () => {
  it('enforces a cycle of at least 3s and turns off under reduced motion', () => {
    const { getByText, unmount } = render(<Flicker cycleMs={500}>f</Flicker>);
    const el = getByText('f');
    expect(el.style.getPropertyValue('--flicker-dur')).toBe('3000ms');
    expect(el.dataset.flicker).toBe('on');
    unmount();

    setReduced();
    const r = render(
      <MotionProvider>
        <Flicker>g</Flicker>
      </MotionProvider>,
    );
    expect(r.getByText('g').dataset.flicker).toBe('off');
  });
});

describe('useSpotlight', () => {
  it('writes --mx/--my once per frame without re-rendering', () => {
    vi.useFakeTimers();
    let renders = 0;
    function Spot() {
      renders += 1;
      const ref = useSpotlight<HTMLDivElement>();
      return <div ref={ref}>spot</div>;
    }
    const { getByText } = render(<Spot />);
    const el = getByText('spot');
    el.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 100 }) as DOMRect;
    const before = renders;

    pointer(el, 'pointermove', 15, 25);
    pointer(el, 'pointermove', 60, 70);
    expect(el.style.getPropertyValue('--mx')).toBe('');
    act(() => vi.advanceTimersByTime(20));
    expect(el.style.getPropertyValue('--mx')).toBe('50px');
    expect(el.style.getPropertyValue('--my')).toBe('50px');
    expect(renders).toBe(before);
  });
});
