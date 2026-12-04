import type { HTMLAttributes, ReactNode } from 'react';
import { STAGES, type StageId } from '../stages/stages';
import { cx } from './cx';
import { Icon, sigilFor } from './icons';
import './StageHeader.css';

export interface StageHeaderProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  stage: StageId;
  title: string;
  subtitle?: ReactNode;
  /** Optional content beside the heading, e.g. a live status chip. */
  aside?: ReactNode;
}

/**
 * Page heading block: eyebrow ("Stage N · Ritual"), Display title with a
 * drawn-on stage sigil, and subtitle. The `<h1>` takes `tabIndex={-1}` so the
 * shell can move focus to it after navigation, and carries
 * `view-transition-name: page-title` for page transitions.
 */
export function StageHeader({
  stage,
  title,
  subtitle,
  aside,
  className,
  ...rest
}: StageHeaderProps) {
  const def = STAGES.find((s) => s.id === stage) ?? STAGES[0]!;
  return (
    <header
      {...rest}
      className={cx('ui-stage-header', aside != null && 'has-aside', className)}
      data-stage-id={stage}
    >
      <div className="ui-stage-header__main">
        <p className="ui-stage-header__eyebrow">
          <span className="ui-stage-header__step">Stage {def.index + 1}</span>{' '}
          <span className="ui-stage-header__dot" aria-hidden="true">
            ·
          </span>{' '}
          <span className="ui-stage-header__ritual">{def.ritual}</span>
        </p>
        <h1 className="ui-stage-header__title" tabIndex={-1}>
          <span className="ui-stage-header__sigil">
            <Icon name={sigilFor(stage)} size="1em" strokeWidth={1.6} />
          </span>
          <span className="ui-stage-header__text">{title}</span>
        </h1>
        {subtitle != null && <div className="ui-stage-header__subtitle">{subtitle}</div>}
      </div>
      {aside != null && <div className="ui-stage-header__aside">{aside}</div>}
    </header>
  );
}
