import type { PipelineKind, StatusDetail, StatusValue } from '@pmh/core';

/**
 * Security checklist: item ids, per-account guidance and the status derivation.
 * Pure and manual-only: nothing here talks to the agent or a sandbox.
 */
export const SECURITY_ITEM_IDS = [
  'twoFactor',
  'recovery',
  'backupCodes',
  'sessions',
  'uniquePassword',
] as const;

export type SecurityItemId = (typeof SECURITY_ITEM_IDS)[number];

export interface SecurityItem {
  id: SecurityItemId;
  title: string;
  hint: string;
  /** Required items decide `done`. */
  required: boolean;
}

export interface SecurityGuidance {
  items: SecurityItem[];
  /** Security settings page, if known. The user opens it in a new tab. */
  settingsUrl?: string;
}

const ITEMS: Record<SecurityItemId, Omit<SecurityItem, 'required'>> = {
  twoFactor: {
    id: 'twoFactor',
    title: 'Enable two-factor authentication',
    hint: 'Prefer an authenticator app or a security key over SMS.',
  },
  recovery: {
    id: 'recovery',
    title: 'Set up account recovery',
    hint: 'Add a backup email or another recovery method that you control.',
  },
  backupCodes: {
    id: 'backupCodes',
    title: 'Save backup codes',
    hint: 'Store the codes in a password manager or offline. Do not give them to the agent.',
  },
  sessions: {
    id: 'sessions',
    title: 'Review active sessions',
    hint: 'Sign out of devices and sessions you do not recognize.',
  },
  uniquePassword: {
    id: 'uniquePassword',
    title: 'Use a unique password',
    hint: 'The password must not be reused on other services.',
  },
};

const REQUIRED_DEFAULT: readonly SecurityItemId[] = ['twoFactor', 'recovery'];

function build(required: readonly SecurityItemId[], settingsUrl?: string): SecurityGuidance {
  return {
    items: SECURITY_ITEM_IDS.map((id) => ({ ...ITEMS[id], required: required.includes(id) })),
    ...(settingsUrl ? { settingsUrl } : {}),
  };
}

/** Known security settings pages, by service id. */
const SETTINGS_URLS: Readonly<Record<string, string>> = {
  github: 'https://github.com/settings/security',
  gitlab: 'https://gitlab.com/-/user_settings/account',
  x: 'https://x.com/settings/account',
  instagram: 'https://accountscenter.instagram.com/password_and_security/',
  facebook: 'https://www.facebook.com/security',
  linkedin: 'https://www.linkedin.com/psettings/sign-in-and-security',
  reddit: 'https://www.reddit.com/settings/account',
  spotify: 'https://www.spotify.com/account/security/',
  npm: 'https://www.npmjs.com/settings/~/tfa',
  telegram: 'https://telegram.org/faq#q-how-does-two-step-verification-work',
};

/** E-mail, registrar, domain, known services and the generic case. */
export function guidanceFor(viewKey: string, kind: PipelineKind): SecurityGuidance {
  if (kind === 'email') return build([...REQUIRED_DEFAULT, 'uniquePassword']);
  if (kind === 'registrar') return build([...REQUIRED_DEFAULT, 'uniquePassword']);
  if (viewKey.startsWith('domain:')) return build(REQUIRED_DEFAULT);
  return build(REQUIRED_DEFAULT, SETTINGS_URLS[viewKey]);
}

/** Progress "N of M": M = all items, N = items marked `true`. */
export function securityProgress(
  guidance: SecurityGuidance,
  checked: Partial<Record<SecurityItemId, boolean>> | undefined,
): { done: number; total: number } {
  return {
    total: guidance.items.length,
    done: guidance.items.filter((item) => checked?.[item.id] === true).length,
  };
}

/** `done` iff all required items are checked; `inProgress` if any is; else `notStarted`. */
export function deriveSecurityStatus(
  guidance: SecurityGuidance,
  checked: Partial<Record<SecurityItemId, boolean>> | undefined,
  now: number,
): StatusDetail {
  const required = guidance.items.filter((i) => i.required);
  const allRequired = required.length > 0 && required.every((i) => checked?.[i.id] === true);
  const any = guidance.items.some((i) => checked?.[i.id] === true);
  const value: StatusValue = allRequired ? 'done' : any ? 'inProgress' : 'notStarted';
  return { value, source: { kind: 'manual' }, updatedAt: now };
}
