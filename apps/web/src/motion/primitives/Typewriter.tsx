import { useEffect, useMemo, useRef, useState } from 'react';
import type { HTMLAttributes } from 'react';
import { useMotion } from '../MotionProvider.js';
import './Typewriter.css';

/** Splits text into user-perceived characters so emoji and combining marks stay intact. */
export function splitGraphemes(text: string): string[] {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (typeof Segmenter === 'function') {
    return Array.from(
      new Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
      (s) => s.segment,
    );
  }
  return Array.from(text);
}

export const DEFAULT_TYPEWRITER_SPEED = 45;

type TypewriterTag = 'span' | 'p' | 'div';

export interface TypewriterProps extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  text: string;
  /** Graphemes per second. */
  speed?: number;
  /** Called once the full text is visible (immediately under reduced motion). */
  onDone?: () => void;
  as?: TypewriterTag;
}

/**
 * Types `text` out grapheme by grapheme. Assistive tech gets the full text on
 * the first render through a visually hidden span; the animated copy is
 * `aria-hidden`. Under reduced motion the full text shows at once. Text is
 * rendered as React text nodes only, so agent strings are never parsed as HTML.
 */
export function Typewriter({
  text,
  speed = DEFAULT_TYPEWRITER_SPEED,
  onDone,
  as: Tag = 'span',
  className,
  ...rest
}: TypewriterProps) {
  const { reduced } = useMotion();
  const graphemes = useMemo(() => splitGraphemes(text), [text]);
  const total = graphemes.length;
  const [progress, setProgress] = useState({ text, count: 0 });
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  // A new text restarts from zero within the same render.
  const count = reduced ? total : progress.text === text ? Math.min(progress.count, total) : 0;
  const done = count >= total;

  useEffect(() => {
    if (reduced || total === 0) return;
    setProgress({ text, count: 0 });
    const stepMs = 1000 / Math.max(1, speed);
    let n = 0;
    const id = window.setInterval(() => {
      n += 1;
      setProgress({ text, count: n });
      if (n >= total) window.clearInterval(id);
    }, stepMs);
    return () => window.clearInterval(id);
  }, [text, total, speed, reduced]);

  useEffect(() => {
    if (done) onDoneRef.current?.();
  }, [done, text]);

  const visible = done ? text : graphemes.slice(0, count).join('');

  return (
    <Tag {...rest} className={className} data-typing={done ? undefined : ''}>
      <span className="m-typewriter-sr">{text}</span>
      <span aria-hidden="true">
        {visible}
        {done ? null : <span className="m-typewriter-caret" />}
      </span>
    </Tag>
  );
}
