import { isValidElement, type HTMLAttributes, type ReactNode } from 'react';
import type { StageId } from '../stages/stages';
import { Button } from './Button';
import { cx } from './cx';
import { Icon, sigilFor, type SigilId } from './icons';
import './StageEmpty.css';

export type StageEmptyVariant = 'locked' | 'soon' | 'empty';

export interface StageEmptyAction {
  label: string;
  onClick: () => void;
  icon?: SigilId;
}

export interface StageEmptyProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  variant: StageEmptyVariant;
  /** Stage whose sigil is shown. `locked` always shows the padlock. */
  stage?: StageId;
  /** Overrides the sigil derived from `variant` / `stage`. */
  sigil?: SigilId;
  title: string;
  text?: ReactNode;
  /** One call to action: a `{ label, onClick }` rendered as a Button, or any node (e.g. a link). */
  action?: StageEmptyAction | ReactNode;
  /** Heading level for the title. Defaults to `h2`. */
  headingLevel?: 'h1' | 'h2' | 'h3';
}

const TAG: Partial<Record<StageEmptyVariant, string>> = {
  soon: 'Coming soon',
  locked: 'Locked',
};

function isAction(a: unknown): a is StageEmptyAction {
  return (
    typeof a === 'object' && a !== null && !isValidElement(a) && 'label' in a && 'onClick' in a
  );
}

/**
 * Designed empty state for a stage: `locked` (missing prerequisite, padlock
 * shakes once), `soon` (planned stage), or `empty` (nothing to show yet).
 */
export function StageEmpty({
  variant,
  stage,
  sigil,
  title,
  text,
  action,
  headingLevel: Heading = 'h2',
  className,
  ...rest
}: StageEmptyProps) {
  const name: SigilId =
    sigil ?? (variant === 'locked' ? 'lock' : stage ? sigilFor(stage) : 'lantern');
  const tag = TAG[variant];
  return (
    <section
      {...rest}
      className={cx('ui-stage-empty', `ui-stage-empty--${variant}`, className)}
      data-variant={variant}
    >
      <div className="ui-stage-empty__sigil">
        <span className="ui-stage-empty__halo" aria-hidden="true" />
        <Icon name={name} size={44} strokeWidth={1.4} className="ui-stage-empty__icon" />
      </div>
      {tag && <span className="ui-stage-empty__tag">{tag}</span>}
      <Heading className="ui-stage-empty__title">{title}</Heading>
      {text != null && <div className="ui-stage-empty__text">{text}</div>}
      {action != null && (
        <div className="ui-stage-empty__action">
          {isAction(action) ? (
            <Button variant="primary" icon={action.icon} onClick={action.onClick}>
              {action.label}
            </Button>
          ) : (
            action
          )}
        </div>
      )}
    </section>
  );
}
