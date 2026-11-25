import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  EMAIL_PROVIDERS,
  REGISTRARS,
  validateProfile,
  type BrandProfile,
  type EmailProviderId,
  type PreparationConfig,
  type RegistrarId,
} from '@pmh/core';
import { useLaunch } from '../state/LaunchContext.js';
import { DatePicker } from '../components/DatePicker.js';

/**
 * Preparation — the step BEFORE registration. Collects the non-secret brand
 * profile the agent fills on signup forms, the primary email provider (where
 * every account registers), and — if the plan includes domains — the registrar.
 * These foundations are set up first in the pipeline.
 */
export function PreparationPage() {
  const launch = useLaunch();
  const navigate = useNavigate();

  const existing = launch.preparation;
  const [profile, setProfile] = useState<BrandProfile>(
    existing?.profile ?? {
      // Carry forward what we already know from Search/Plan: the chosen handle
      // becomes the default brand name, and a brand description (if the search
      // was a description, or set on the Plan step) seeds the bio.
      brandName: launch.plan?.name || launch.handle || '',
      birthDate: '',
      ...(launch.description.trim() ? { shortDescription: launch.description.trim() } : {}),
    },
  );
  const [email, setEmail] = useState<EmailProviderId>(existing?.email ?? 'gmail');
  const [existingEmail, setExistingEmail] = useState(existing?.existingEmail ?? '');
  const [hasMailAccount, setHasMailAccount] = useState(Boolean(existing?.emailLogin));
  const [emailLogin, setEmailLogin] = useState(existing?.emailLogin ?? '');
  const [emailPassword, setEmailPassword] = useState(existing?.emailPassword ?? '');
  const [registrar, setRegistrar] = useState<RegistrarId>(existing?.registrar ?? 'namecheap');
  const [touched, setTouched] = useState(false);

  const hasDomains = useMemo(
    () => (launch.plan?.services ?? []).some((s) => s.service.startsWith('domain:') && s.willAttempt),
    [launch.plan],
  );

  const hasPlan = Boolean(launch.plan?.confirmed);
  const errors = validateProfile(profile);
  const emailError = email === 'custom' && !existingEmail.trim() ? ['Enter your existing email.'] : [];
  const allErrors = [...errors, ...emailError];

  const set = <K extends keyof BrandProfile>(k: K, v: BrandProfile[K]) =>
    setProfile((p) => ({ ...p, [k]: v }));

  const save = () => {
    setTouched(true);
    if (allErrors.length > 0) return;
    const prep: PreparationConfig = {
      email,
      profile,
      ...(email === 'custom' ? { existingEmail: existingEmail.trim() } : {}),
      // Existing mailbox credentials → the agent SIGNS IN instead of creating.
      ...(hasMailAccount && emailLogin.trim() ? { emailLogin: emailLogin.trim() } : {}),
      ...(hasMailAccount && emailPassword ? { emailPassword } : {}),
      ...(hasDomains ? { registrar } : {}),
    };
    launch.setPreparation(prep);
    navigate('/launch');
  };

  if (!hasPlan) {
    return (
      <div className="pmh-soon">
        <span className="emoji">🧪</span>
        <h2>Confirm a plan first</h2>
        <p>Preparation sets up the foundations for your confirmed plan. Build and confirm a plan, then come back.</p>
        <button className="pmh-btn" style={{ marginTop: '1rem' }} onClick={() => navigate('/plan')}>
          → Go to plan
        </button>
      </div>
    );
  }

  return (
    <div>
      <h1 className="pmh-page-title">Preparation 🧪</h1>
      <p className="pmh-page-sub">
        Set up the foundations the agent needs before it registers anything — your
        non-secret profile, the mailbox everything registers to, and (if you're claiming
        domains) the registrar. <strong>No passwords or codes are stored here.</strong>
      </p>

      {/* Brand profile */}
      <div className="pmh-prep-card">
        <div className="pmh-prep-title">🏷️ Brand profile</div>
        <p className="pmh-prep-hint">
          <strong>Brand name</strong> is your single-name identity used on most platforms. On
          sites that force a first/last split, the agent uses your first name (or falls back to
          the brand name). Either a brand name or a first name is required.
        </p>
        <div className="pmh-prep-grid">
          <label className="pmh-field">
            <span>Brand name</span>
            <input
              className="pmh-input"
              value={profile.brandName ?? ''}
              placeholder="e.g. Nightjar"
              onChange={(e) => set('brandName', e.target.value)}
            />
          </label>
          <label className="pmh-field">
            <span>First name <em>(optional)</em></span>
            <input
              className="pmh-input"
              value={profile.firstName ?? ''}
              placeholder="e.g. Alex"
              onChange={(e) => set('firstName', e.target.value)}
            />
          </label>
          <label className="pmh-field">
            <span>Last name <em>(optional)</em></span>
            <input
              className="pmh-input"
              value={profile.lastName ?? ''}
              placeholder="e.g. Nightingale"
              onChange={(e) => set('lastName', e.target.value)}
            />
          </label>
          <label className="pmh-field">
            <span>Birth date <strong className="req">*</strong></span>
            <DatePicker
              value={profile.birthDate}
              onChange={(iso) => set('birthDate', iso)}
              placeholder="Select your birth date"
            />
          </label>
          <label className="pmh-field">
            <span>Phone <em>(optional)</em></span>
            <input
              className="pmh-input"
              type="tel"
              value={profile.phone ?? ''}
              placeholder="+1 555 123 4567"
              onChange={(e) => set('phone', e.target.value)}
            />
          </label>
          <label className="pmh-field">
            <span>Gender <em>(optional)</em></span>
            <select
              className="pmh-input"
              value={profile.gender ?? ''}
              onChange={(e) => set('gender', (e.target.value || undefined) as BrandProfile['gender'])}
            >
              <option value="">Prefer not to say</option>
              <option value="female">Female</option>
              <option value="male">Male</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label className="pmh-field pmh-field-wide">
            <span>Short description <em>(optional)</em></span>
            <input
              className="pmh-input"
              value={profile.shortDescription ?? ''}
              placeholder="One line for profile bios"
              onChange={(e) => set('shortDescription', e.target.value)}
            />
          </label>
        </div>
      </div>

      {/* Primary email */}
      <div className="pmh-prep-card">
        <div className="pmh-prep-title">📬 Primary email</div>
        <p className="pmh-prep-hint">
          The mailbox every account registers to. The agent can later read verification codes
          from this session — you enter the password yourself in the visible browser.
        </p>
        <div className="pmh-chips">
          {EMAIL_PROVIDERS.map((p) => (
            <button
              key={p.id}
              className={`pmh-chip ${email === p.id ? 'active' : ''}`}
              onClick={() => setEmail(p.id)}
            >
              {p.displayName}
            </button>
          ))}
        </div>
        {email === 'custom' && (
          <input
            className="pmh-input"
            style={{ marginTop: '0.5rem' }}
            placeholder="your-brand@example.com"
            value={existingEmail}
            onChange={(e) => setExistingEmail(e.target.value)}
          />
        )}

        {/* Already have this mailbox? Let the agent SIGN IN instead of creating. */}
        <label className="pmh-checkbox" style={{ marginTop: '0.75rem' }}>
          <input type="checkbox" checked={hasMailAccount} onChange={(e) => setHasMailAccount(e.target.checked)} />
          <span className="box">{hasMailAccount ? '✓' : ''}</span>
          I already have this mailbox — sign in instead of creating one
        </label>
        {hasMailAccount && (
          <div className="pmh-cred-fields">
            <input
              className="pmh-input"
              placeholder="login / email address"
              autoComplete="off"
              value={emailLogin}
              onChange={(e) => setEmailLogin(e.target.value)}
            />
            <input
              className="pmh-input"
              type="password"
              placeholder="password"
              autoComplete="new-password"
              value={emailPassword}
              onChange={(e) => setEmailPassword(e.target.value)}
            />
            <p className="pmh-prep-hint" style={{ margin: 0 }}>
              The agent will sign in to this existing account and reuse it (e.g. to read
              verification codes). Stored locally only, never exported.
            </p>
          </div>
        )}
      </div>

      {/* Registrar (only if domains in the plan) */}
      {hasDomains && (
        <div className="pmh-prep-card">
          <div className="pmh-prep-title">🌐 Domain registrar</div>
          <p className="pmh-prep-hint">
            Your plan includes domains. Pick where to authorize domain registration — you log
            in yourself in the visible browser.
          </p>
          <div className="pmh-chips">
            {REGISTRARS.map((r) => (
              <button
                key={r.id}
                className={`pmh-chip ${registrar === r.id ? 'active' : ''}`}
                onClick={() => setRegistrar(r.id)}
              >
                {r.displayName}
              </button>
            ))}
          </div>
        </div>
      )}

      {touched && allErrors.length > 0 && (
        <ul className="pmh-errors">
          {allErrors.map((e) => (
            <li key={e}>⚠️ {e}</li>
          ))}
        </ul>
      )}

      <div className="pmh-prep-actions">
        <button className="pmh-btn ghost" onClick={() => navigate('/plan')}>
          ← Back to plan
        </button>
        <button className="pmh-btn candy" onClick={save}>
          Continue to registration →
        </button>
      </div>
    </div>
  );
}
