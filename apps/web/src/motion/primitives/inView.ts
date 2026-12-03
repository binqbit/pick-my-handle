/**
 * One IntersectionObserver shared by every `Reveal`. Each target is watched
 * until it first intersects, then dropped. The observer is created on the
 * first `observeInView` call and disconnected when nothing is left to watch.
 */

type Callback = () => void;

const OPTIONS: IntersectionObserverInit = { rootMargin: '0px 0px -8% 0px', threshold: 0 };

const targets = new Map<Element, Callback>();
let observer: IntersectionObserver | null = null;

function release(el: Element): void {
  if (!targets.delete(el)) return;
  observer?.unobserve(el);
  if (targets.size === 0 && observer) {
    observer.disconnect();
    observer = null;
  }
}

function handle(entries: IntersectionObserverEntry[]): void {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const cb = targets.get(entry.target);
    if (!cb) continue;
    release(entry.target);
    cb();
  }
}

const noop = (): void => {};

/**
 * Calls `cb` once, the first time `el` enters the viewport. Without
 * IntersectionObserver support `cb` runs immediately. Returns a function that
 * stops watching.
 */
export function observeInView(el: Element, cb: Callback): () => void {
  if (typeof IntersectionObserver !== 'function') {
    cb();
    return noop;
  }
  observer ??= new IntersectionObserver(handle, OPTIONS);
  targets.set(el, cb);
  observer.observe(el);
  return () => release(el);
}
