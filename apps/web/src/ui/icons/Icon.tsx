import type { SVGProps } from 'react';
import { SIGIL_PATHS, type SigilId } from './sigils';

export interface IconProps extends Omit<
  SVGProps<SVGSVGElement>,
  'children' | 'role' | 'aria-label' | 'aria-hidden'
> {
  name: SigilId;
  /** Rendered width and height. Defaults to 24 (the design grid). */
  size?: number | string;
  /**
   * Accessible name. Set it only when the icon is the sole content of a control;
   * the icon then gets `role="img"` and `aria-label` instead of `aria-hidden`.
   */
  label?: string;
}

/**
 * Inline SVG sigil. Strokes use `currentColor`, so the icon follows the text
 * colour (and therefore the stage glow). Decorative by default (`aria-hidden`).
 */
export function Icon({ name, size = 24, label, className, strokeWidth = 1.5, ...rest }: IconProps) {
  const a11y = label
    ? ({ role: 'img', 'aria-label': label } as const)
    : ({ 'aria-hidden': true } as const);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      data-sigil={name}
      className={className ? `pmh-icon ${className}` : 'pmh-icon'}
      {...rest}
      {...a11y}
    >
      {SIGIL_PATHS[name].map((d, i) => (
        <path key={i} d={d} pathLength={1} />
      ))}
    </svg>
  );
}
