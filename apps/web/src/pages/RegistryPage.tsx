import { useMemo, useState } from 'react';
import { useLaunch } from '../state/LaunchContext.js';

/**
 * Accounts registry — review and export the accounts created this session.
 *
 * Two exports:
 *  - "Registry (safe)": service, handle, URL, and a password-manager *reference*
 *    only — NEVER a plaintext password. Safe to keep / commit.
 *  - "Credentials (one-time)": the agent-generated login+password pairs, held in
 *    memory only this session. Save them to your password manager, then they
 *    vanish on reload. Shown only when the agent generated credentials.
 */
export function RegistryPage() {
  const launch = useLaunch();
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  const handle = launch.plan?.name ?? launch.handle;
  const creds = launch.credentials;

  // Safe registry rows derived from the confirmed plan (no secrets).
  const rows = useMemo(() => {
    const plan = launch.plan;
    if (!plan) return [];
    return plan.services
      .filter((s) => s.willAttempt)
      .map((s) => {
        const isDomain = s.service.startsWith('domain:');
        const label = isDomain ? `${plan.name}.${s.service.slice(7)}` : s.service;
        const cred = creds.find((c) => c.viewKey === s.service);
        return {
          service: s.service,
          label,
          login: cred?.login ?? plan.name,
          hasPassword: Boolean(cred?.password),
        };
      });
  }, [launch.plan, creds]);

  const exportSafe = () => {
    const payload = {
      brand: handle,
      exportedAt: new Date().toISOString(),
      accounts: rows.map((r) => ({
        service: r.service,
        name: r.label,
        login: r.login,
        // Reference only — the real secret lives in the password manager.
        passwordRef: r.hasPassword ? `pm://pick-my-handle/${r.service}` : null,
      })),
    };
    download(`${handle || 'registry'}.registry.json`, JSON.stringify(payload, null, 2));
  };

  const exportCredentials = () => {
    const lines = ['service,login,password'];
    for (const c of creds) {
      lines.push([c.viewKey, c.login, c.password].map(csv).join(','));
    }
    download(`${handle || 'accounts'}.credentials.csv`, lines.join('\n'));
  };

  return (
    <div>
      <h1 className="pmh-page-title">Accounts registry 🗂️</h1>
      <p className="pmh-page-sub">
        Accounts prepared this session. The <strong>safe registry</strong> never contains a
        password — only a reference. The agent-generated passwords are shown once below; save them
        to your password manager, then export. They are held in memory only and disappear on reload.
      </p>

      {rows.length === 0 ? (
        <div className="pmh-soon">
          <span className="emoji">🕸️</span>
          <h2>Nothing to export yet</h2>
          <p>Confirm a plan and run the Register step; accounts appear here as the agent creates them.</p>
        </div>
      ) : (
        <>
          <div className="pmh-search" style={{ marginBottom: '1rem' }}>
            <button className="pmh-btn" onClick={exportSafe}>⬇️ Export registry (safe)</button>
            {creds.length > 0 && (
              <button className="pmh-btn candy" onClick={exportCredentials}>
                🔑 Export credentials ({creds.length})
              </button>
            )}
          </div>

          <div className="pmh-pipe-grid">
            {rows.map((r) => {
              const cred = creds.find((c) => c.viewKey === r.service);
              const show = revealed[r.service];
              return (
                <div key={r.service} className="pmh-pipe-card">
                  <div className="pmh-pipe-top">
                    <span className="pmh-pipe-name">{r.label}</span>
                    {r.hasPassword && <span className="pmh-pipe-badge done">🔑 credential</span>}
                  </div>
                  <div className="pmh-pipe-detail">login: {r.login}</div>
                  {cred?.password && (
                    <div className="pmh-pipe-detail" style={{ fontFamily: 'monospace' }}>
                      password:{' '}
                      {show ? cred.password : '•'.repeat(Math.min(cred.password.length, 20))}{' '}
                      <button
                        className="pmh-btn ghost sm"
                        onClick={() => setRevealed((s) => ({ ...s, [r.service]: !s[r.service] }))}
                      >
                        {show ? 'hide' : 'reveal'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/** CSV-escape a field (quote if it has a comma/quote/newline). */
function csv(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Trigger a client-side file download. */
function download(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
