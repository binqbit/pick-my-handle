import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App.js';
import { LaunchProvider } from './state/LaunchContext.js';
import { AgentProvider } from './agent/AgentProvider.js';
import './styles/theme.css';

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('root element not found');

createRoot(rootEl).render(
  <StrictMode>
    <BrowserRouter>
      <AgentProvider>
        <LaunchProvider>
          <App />
        </LaunchProvider>
      </AgentProvider>
    </BrowserRouter>
  </StrictMode>,
);
