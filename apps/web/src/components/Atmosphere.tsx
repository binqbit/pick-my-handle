import { useMemo } from 'react';

const EMOJI = ['🎃', '👻', '🦇', '🕸️', '🕷️', '🌙', '💀', '🍬'];

/** Fixed, non-interactive Halloween atmosphere: gradient fog + drifting emoji. */
export function Atmosphere({ count = 14 }: { count?: number }) {
  const particles = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        emoji: EMOJI[i % EMOJI.length],
        left: Math.round((i / count) * 100 + (i % 3) * 7) % 100,
        size: 14 + ((i * 7) % 20),
        dur: 16 + ((i * 5) % 18),
        delay: -((i * 3.3) % 20),
      })),
    [count],
  );

  return (
    <>
      <div className="pmh-bg" aria-hidden="true" />
      <div className="pmh-particles" aria-hidden="true">
        {particles.map((p, i) => (
          <span
            key={i}
            className="pmh-particle"
            style={
              {
                '--p-left': `${p.left}%`,
                '--p-size': `${p.size}px`,
                '--p-dur': `${p.dur}s`,
                '--p-delay': `${p.delay}s`,
              } as React.CSSProperties
            }
          >
            {p.emoji}
          </span>
        ))}
      </div>
    </>
  );
}
