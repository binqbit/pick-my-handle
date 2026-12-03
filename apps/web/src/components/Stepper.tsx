import { Fragment } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { STAGES, matchesStage, type StageId } from '../stages/stages.js';

/** Re-exported so existing imports from this module keep working. */
export { STAGES };

const ICONS: Record<StageId, string> = {
  search: '🔍',
  plan: '📜',
  prepare: '🧪',
  launch: '🪄',
  brand: '🎨',
  security: '🛡️',
  registry: '🗂️',
};

/** The brand-launch journey as an ordered, navigable stepper. */
export function Stepper() {
  const { pathname } = useLocation();
  const activeIx = STAGES.findIndex((s) => matchesStage(s, pathname));

  return (
    <nav className="pmh-stepper" aria-label="Launch stages">
      {STAGES.map((s, i) => (
        <Fragment key={s.to}>
          {i > 0 && <span className="pmh-step-sep" aria-hidden="true" />}
          <NavLink
            to={s.to}
            end={s.end}
            className={({ isActive }) => `pmh-step ${isActive || i === activeIx ? 'active' : ''}`}
          >
            <span className="ix">{ICONS[s.id]}</span>
            <span className="lbl">{s.label}</span>
          </NavLink>
        </Fragment>
      ))}
    </nav>
  );
}
