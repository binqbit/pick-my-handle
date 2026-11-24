import { NavLink, Route, Routes } from 'react-router-dom';
import { useAgent } from './agent/useAgent.js';
import { SearchPage } from './pages/SearchPage.js';
import { PlanPage } from './pages/PlanPage.js';
import { LaunchPage } from './pages/LaunchPage.js';
import { RegistryPage } from './pages/RegistryPage.js';
import { SecurityPage } from './pages/SecurityPage.js';

const NAV = [
  { to: '/', label: 'Search', end: true },
  { to: '/plan', label: 'Plan' },
  { to: '/launch', label: 'Action Queue' },
  { to: '/security', label: 'Security' },
  { to: '/registry', label: 'Registry' },
];

export function App() {
  // Header-level connection indicator (shares the same auto-reconnecting client).
  const { status } = useAgent();

  return (
    <div className="pmh-app">
      <header className="pmh-header">
        <span className="pmh-brand">
          🎃 PickMy<span className="pmh-accent">Handle</span>
        </span>
        <nav className="pmh-nav">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end}>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <span className={`pmh-agent-dot ${status}`}>
          <span className="dot" />
          agent {status}
        </span>
      </header>

      <main className="pmh-main">
        <Routes>
          <Route path="/" element={<SearchPage />} />
          <Route path="/plan" element={<PlanPage />} />
          <Route path="/launch" element={<LaunchPage />} />
          <Route path="/security" element={<SecurityPage />} />
          <Route path="/registry" element={<RegistryPage />} />
        </Routes>
      </main>

      <footer className="pmh-footer">
        🎃 Claim your name before the ghosts of the internet do. · v0.1.0
      </footer>
    </div>
  );
}
