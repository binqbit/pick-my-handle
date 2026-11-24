import { Fragment } from 'react';
import { NavLink, useLocation } from 'react-router-dom';

interface Stage {
  to: string;
  label: string;
  icon: string;
  end?: boolean;
}

/** The brand-launch journey as an ordered, navigable stepper. */
export const STAGES: Stage[] = [
  { to: '/', label: 'Search', icon: '🔍', end: true },
  { to: '/plan', label: 'Plan', icon: '📜' },
  { to: '/prepare', label: 'Prepare', icon: '🧪' },
  { to: '/launch', label: 'Register', icon: '🪄' },
  { to: '/brand', label: 'Brand', icon: '🎨' },
  { to: '/security', label: 'Security', icon: '🛡️' },
  { to: '/registry', label: 'Registry', icon: '🗂️' },
];

export function Stepper() {
  const { pathname } = useLocation();
  const activeIx = STAGES.findIndex((s) =>
    s.end ? pathname === s.to : pathname.startsWith(s.to),
  );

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
            <span className="ix">{s.icon}</span>
            <span className="lbl">{s.label}</span>
          </NavLink>
        </Fragment>
      ))}
    </nav>
  );
}
