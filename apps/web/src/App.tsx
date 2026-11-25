import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { useAgent } from './agent/useAgent.js';
import { Atmosphere } from './components/Atmosphere.js';
import { Stepper } from './components/Stepper.js';
import { ChatSidebar } from './components/ChatSidebar.js';
import { SearchPage } from './pages/SearchPage.js';
import { PlanPage } from './pages/PlanPage.js';
import { PreparationPage } from './pages/PreparationPage.js';
import { LaunchPage } from './pages/LaunchPage.js';
import { BrandPage } from './pages/BrandPage.js';
import { RegistryPage } from './pages/RegistryPage.js';
import { SecurityPage } from './pages/SecurityPage.js';

const NAV = [
  { to: '/', label: 'Search', end: true },
  { to: '/plan', label: 'Plan' },
  { to: '/prepare', label: 'Prepare' },
  { to: '/launch', label: 'Register' },
  { to: '/brand', label: 'Brand' },
  { to: '/security', label: 'Security' },
  { to: '/registry', label: 'Registry' },
];

export function App() {
  const { status } = useAgent();
  const { pathname } = useLocation();

  return (
    <div className="pmh-app">
      <Atmosphere />

      <header className="pmh-header">
        <span className="pmh-brand">
          <span className="pumpkin">🎃</span> PickMy<span className="pmh-accent">Handle</span>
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

      <Stepper />

      <main className="pmh-main">
        {/* key on pathname so each page re-mounts with its entrance animation */}
        <div className="pmh-page" key={pathname}>
          <Routes>
            <Route path="/" element={<SearchPage />} />
            <Route path="/plan" element={<PlanPage />} />
            <Route path="/prepare" element={<PreparationPage />} />
            <Route path="/launch" element={<LaunchPage />} />
            <Route path="/brand" element={<BrandPage />} />
            <Route path="/security" element={<SecurityPage />} />
            <Route path="/registry" element={<RegistryPage />} />
          </Routes>
        </div>
      </main>

      <footer className="pmh-footer">
        🎃 Claim your name before the ghosts of the internet do. · v0.1.0
      </footer>

      <ChatSidebar />
    </div>
  );
}
