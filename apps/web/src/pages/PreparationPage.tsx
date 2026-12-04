import { useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { usePageTransition } from '../motion/usePageTransition.js';
import {
  EMAIL_PROVIDERS,
  REGISTRARS,
  type BrandProfile,
  type EmailProviderId,
  type PreparationConfig,
  type RegistrarId,
} from '@pmh/core';
import { useLaunch } from '../state/LaunchContext.js';
import { DatePicker } from '../components/DatePicker.js';
import { Reveal, Stagger } from '../motion/primitives';
import {
  Button,
  Card,
  Checkbox,
  Chip,
  Icon,
  Input,
  StageEmpty,
  StageHeader,
  Tooltip,
  type SigilId,
} from '../ui';
import { CauldronProgress } from '../stages/prepare/CauldronProgress';
import { prepareCompleteness, type PrepareField } from '../stages/prepare/completeness';
import '../stages/prepare/prepare.css';

const SUBTITLE = (
  <>
    Set up the foundations the agent needs before it registers anything — your non-secret profile,
    the mailbox everything registers to, and (if you're claiming domains) the registrar.{' '}
    <strong>No passwords or codes are stored here.</strong>
  </>
);

interface IngredientProps {
  sigil: SigilId;
  title: string;
  hint: ReactNode;
  /** Required fields of this card that are still missing or invalid. */
  missing: number;
  /** Whether this card has any required field at all. */
  hasRequired: boolean;
  /** Set by `Stagger` (`--i`). */
  style?: CSSProperties;
  children: ReactNode;
}

/** One labelled "ingredient" card: an apothecary label (visible heading) over its fields. */
function Ingredient({
  sigil,
  title,
  hint,
  missing,
  hasRequired,
  style,
  children,
}: IngredientProps) {
  const headingId = `ing-${useId().replace(/:/g, '')}`;
  const ready = hasRequired && missing === 0;
  return (
    <Reveal from="up" style={style}>
      <Card
        as="section"
        surface="raised"
        className="prep-ingredient pmh-prep-card"
        aria-labelledby={headingId}
        data-ready={ready || undefined}
      >
        <header className="prep-ingredient__label">
          <span className="prep-ingredient__jar" aria-hidden="true">
            <Icon name={sigil} size={20} />
          </span>
          <h2 className="prep-ingredient__title pmh-prep-title" id={headingId}>
            {title}
          </h2>
          {hasRequired && (
            <span className="prep-ingredient__status" data-ready={ready || undefined}>
              {ready ? (
                <>
                  <Icon name="check" size={14} /> Ready
                </>
              ) : (
                `${missing} needed`
              )}
            </span>
          )}
        </header>
        <p className="prep-ingredient__hint pmh-prep-hint">{hint}</p>
        {children}
      </Card>
    </Reveal>
  );
}

const PROFILE_FIELDS: readonly PrepareField[] = ['name', 'birthDate'];

/**
 * Preparation — the step BEFORE registration. Collects the non-secret brand
 * profile the agent fills on signup forms, the primary email provider (where
 * every account registers), and — if the plan includes domains — the registrar.
 * These foundations are set up first in the pipeline.
 */
export function PreparationPage() {
  const launch = useLaunch();
  const navigate = usePageTransition();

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
  const [autoConsent, setAutoConsent] = useState(existing?.autoConsent === true);
  const [touched, setTouched] = useState(false);

  const hasDomains = useMemo(
    () =>
      (launch.plan?.services ?? []).some((s) => s.service.startsWith('domain:') && s.willAttempt),
    [launch.plan],
  );

  const hasPlan = Boolean(launch.plan?.confirmed);
  // Same messages, in the same order, as validateProfile + the custom-email rule.
  const completeness = prepareCompleteness({ profile, email, existingEmail });
  const allErrors = completeness.errors;
  const incomplete = allErrors.length > 0;
  const missing = new Set(completeness.missingOrInvalid);
  const showInvalid = (f: PrepareField) => touched && missing.has(f);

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
      ...(autoConsent ? { autoConsent: true } : {}),
    };
    launch.setPreparation(prep);
    navigate('/launch');
  };

  if (!hasPlan) {
    return (
      <div className="prep-stage">
        <StageHeader stage="prepare" title="Preparation" />
        <StageEmpty
          variant="locked"
          stage="prepare"
          title="Confirm a plan first"
          text="Preparation sets up the foundations for your confirmed plan. Build and confirm a plan, then come back."
          action={{ label: 'Go to plan', icon: 'plan', onClick: () => navigate('/plan') }}
        />
      </div>
    );
  }

  // Explained-disabled: the button stays focusable, looks disabled, and a click
  // only reveals the errors list (save() returns early while anything is missing).
  const continueButton = (
    <Button
      variant="secondary"
      iconEnd="register"
      aria-disabled={incomplete || undefined}
      onClick={save}
    >
      Continue to registration
    </Button>
  );

  const profileMissing = PROFILE_FIELDS.filter((f) => missing.has(f)).length;

  return (
    <div className="prep-stage">
      <StageHeader stage="prepare" title="Preparation" subtitle={SUBTITLE} />

      <div className="prep-layout">
        <aside className="prep-aside" aria-label="Preparation progress">
          <CauldronProgress
            completed={completeness.completed}
            total={completeness.total}
            ratio={completeness.ratio}
          />
        </aside>

        <div className="prep-main">
          <Stagger className="prep-shelf">
            <Ingredient
              sigil="skull"
              title="Profile"
              missing={profileMissing}
              hasRequired
              hint={
                <>
                  <strong>Brand name</strong> is your single-name identity used on most platforms.
                  On sites that force a first/last split, the agent uses your first name (or falls
                  back to the brand name). Either a brand name or a first name is required.
                </>
              }
            >
              <div className="prep-grid pmh-prep-grid">
                <Input
                  label="Brand name"
                  value={profile.brandName ?? ''}
                  placeholder="e.g. Nightjar"
                  status={showInvalid('name') ? 'invalid' : 'none'}
                  onChange={(e) => set('brandName', e.target.value)}
                />
                <Input
                  label={
                    <>
                      First name <em>(optional)</em>
                    </>
                  }
                  value={profile.firstName ?? ''}
                  placeholder="e.g. Alex"
                  onChange={(e) => set('firstName', e.target.value)}
                />
                <Input
                  label={
                    <>
                      Last name <em>(optional)</em>
                    </>
                  }
                  value={profile.lastName ?? ''}
                  placeholder="e.g. Nightingale"
                  onChange={(e) => set('lastName', e.target.value)}
                />
                <label className="prep-static" data-invalid={showInvalid('birthDate') || undefined}>
                  <span className="prep-static__label">
                    Birth date{' '}
                    <strong className="req" aria-hidden="true">
                      *
                    </strong>
                  </span>
                  <DatePicker
                    value={profile.birthDate}
                    onChange={(iso) => set('birthDate', iso)}
                    placeholder="Select your birth date"
                  />
                </label>
                <Input
                  label={
                    <>
                      Phone <em>(optional)</em>
                    </>
                  }
                  type="tel"
                  value={profile.phone ?? ''}
                  placeholder="+1 555 123 4567"
                  onChange={(e) => set('phone', e.target.value)}
                />
                <label className="prep-static">
                  <span className="prep-static__label">
                    Gender <em>(optional)</em>
                  </span>
                  <select
                    className="pmh-input prep-select"
                    value={profile.gender ?? ''}
                    onChange={(e) =>
                      set('gender', (e.target.value || undefined) as BrandProfile['gender'])
                    }
                  >
                    <option value="">Prefer not to say</option>
                    <option value="female">Female</option>
                    <option value="male">Male</option>
                    <option value="other">Other</option>
                  </select>
                </label>
                <Input
                  wrapperClassName="prep-grid__wide pmh-field-wide"
                  label={
                    <>
                      Short description <em>(optional)</em>
                    </>
                  }
                  value={profile.shortDescription ?? ''}
                  placeholder="One line for profile bios"
                  onChange={(e) => set('shortDescription', e.target.value)}
                />
              </div>
            </Ingredient>

            <Ingredient
              sigil="lantern"
              title="Primary email"
              missing={missing.has('existingEmail') ? 1 : 0}
              hasRequired={email === 'custom'}
              hint="The mailbox every account registers to. The agent can later read verification codes from this session — you enter the password yourself in the visible browser."
            >
              <div className="prep-chips pmh-chips" role="group" aria-label="Email provider">
                {EMAIL_PROVIDERS.map((p) => (
                  <Chip key={p.id} active={email === p.id} onClick={() => setEmail(p.id)}>
                    {p.displayName}
                  </Chip>
                ))}
              </div>
              {email === 'custom' && (
                <Input
                  wrapperClassName="prep-gap"
                  label="Existing email"
                  type="email"
                  mono
                  aria-required="true"
                  placeholder="your-brand@example.com"
                  status={showInvalid('existingEmail') ? 'invalid' : 'none'}
                  value={existingEmail}
                  onChange={(e) => setExistingEmail(e.target.value)}
                />
              )}

              {/* Already have this mailbox? Let the agent SIGN IN instead of creating. */}
              <Checkbox
                wrapperClassName="prep-gap"
                checked={hasMailAccount}
                onChange={(e) => setHasMailAccount(e.target.checked)}
                label="I already have this mailbox — sign in instead of creating one"
              />
              {hasMailAccount && (
                <div className="prep-cred pmh-cred-fields">
                  <Input
                    label="Login / email address"
                    mono
                    autoComplete="off"
                    value={emailLogin}
                    onChange={(e) => setEmailLogin(e.target.value)}
                  />
                  <Input
                    label="Password"
                    type="password"
                    mono
                    autoComplete="new-password"
                    value={emailPassword}
                    onChange={(e) => setEmailPassword(e.target.value)}
                  />
                  <p className="prep-ingredient__hint pmh-prep-hint">
                    The agent will sign in to this existing account and reuse it (e.g. to read
                    verification codes). Stored locally only, never exported.
                  </p>
                </div>
              )}
            </Ingredient>

            <Ingredient
              sigil="seal"
              title="Terms & consent"
              missing={0}
              hasRequired={false}
              hint="By default the agent stops before accepting a site's terms or pressing the final sign-up button, and waits for you."
            >
              <Checkbox
                checked={autoConsent}
                onChange={(e) => setAutoConsent(e.target.checked)}
                label="Agent may accept terms on my behalf"
              />
              <p className="prep-ingredient__hint pmh-prep-hint">
                When on, the agent ticks terms checkboxes and presses “Sign up” / “Next” under a
                terms notice for you, and tells you in chat each time. Passwords, codes, phone and
                payment stay with you. You can switch it in chat too (“accept terms for me” / “ask
                me before accepting terms”).
              </p>
            </Ingredient>

            {/* Registrar (only if domains in the plan) */}
            {hasDomains && (
              <Ingredient
                sigil="key"
                title="Registrar"
                missing={0}
                hasRequired={false}
                hint="Your plan includes domains. Pick where to authorize domain registration — you log in yourself in the visible browser."
              >
                <div className="prep-chips pmh-chips" role="group" aria-label="Domain registrar">
                  {REGISTRARS.map((r) => (
                    <Chip key={r.id} active={registrar === r.id} onClick={() => setRegistrar(r.id)}>
                      {r.displayName}
                    </Chip>
                  ))}
                </div>
              </Ingredient>
            )}
          </Stagger>

          {/* The alert region is always mounted so inserted errors are announced. */}
          <div role="alert" className="prep-alert">
            {touched && allErrors.length > 0 && (
              <ul className="pmh-errors prep-errors">
                {allErrors.map((e) => (
                  <li key={e}>
                    <Icon name="warn" size={16} /> {e}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="prep-actions pmh-prep-actions">
            <Button variant="ghost" onClick={() => navigate('/plan')}>
              ← Back to plan
            </Button>
            {incomplete ? (
              <Tooltip
                placement="top"
                content={
                  <span className="prep-tip">
                    <span className="prep-tip__head">Still needed:</span>{' '}
                    {completeness.missingLabels.join(', ')}
                  </span>
                }
              >
                {continueButton}
              </Tooltip>
            ) : (
              continueButton
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
