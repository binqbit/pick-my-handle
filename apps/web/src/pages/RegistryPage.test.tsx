import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchPlan } from '@pmh/core';
import { RegistryPage, VAULT_SHUT_MS } from './RegistryPage';
import { MotionProvider } from '../motion/MotionProvider';
import { LaunchProvider, useLaunch, type AccountCredential } from '../state/LaunchContext';
import { ToastProvider } from '../ui';

const PLAN: LaunchPlan = {
  name: 'nightowl',
  services: [
    { service: 'github', availability: 'available', willAttempt: true },
    { service: 'domain:com', availability: 'available', willAttempt: true },
    { service: 'npm', availability: 'taken', willAttempt: false },
  ],
  confirmed: true,
};

const CRED: AccountCredential = {
  nodeId: 'github',
  viewKey: 'github',
  displayName: 'GitHub',
  login: 'nightowl',
  password: 's3cret-pass',
};

function seed(plan: LaunchPlan | null) {
  localStorage.setItem(
    'pmh.launch.v1',
    JSON.stringify({ handle: 'nightowl', description: '', results: {}, plan, preparation: null }),
  );
}

/** Credentials are in-memory only, so they are injected through the context. */
function SeedCreds({ creds, children }: { creds: AccountCredential[]; children: ReactNode }) {
  const { upsertCredential } = useLaunch();
  useEffect(() => {
    for (const c of creds) upsertCredential(c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <>{children}</>;
}

function renderRegistry(creds: AccountCredential[] = []) {
  return render(
    <MotionProvider>
      <ToastProvider>
        <LaunchProvider>
          <SeedCreds creds={creds}>
            <RegistryPage />
          </SeedCreds>
        </LaunchProvider>
      </ToastProvider>
    </MotionProvider>,
  );
}

const createObjectURL = vi.fn(() => 'blob:mock');
const revokeObjectURL = vi.fn();

beforeEach(() => {
  localStorage.clear();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  createObjectURL.mockImplementation(() => 'blob:mock');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('RegistryPage', () => {
  it('shows the closed-book StageEmpty with the existing copy when there are no rows', () => {
    seed(null);
    renderRegistry();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Accounts registry');
    const empty = screen.getByRole('heading', { level: 2, name: 'Nothing to export yet' }).closest('section')!;
    expect(empty).toHaveAttribute('data-variant', 'empty');
    expect(screen.getByText(/Confirm a plan and run the Register step/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /export registry/i })).toBeNull();
  });

  it('renders one VaultItem per attempted service, with a ribbon only on credential rows', () => {
    seed(PLAN);
    const { container } = renderRegistry([CRED]);
    const vaults = container.querySelectorAll('.ui-vault');
    expect(vaults).toHaveLength(2);
    expect(screen.getByText('github')).toBeInTheDocument();
    expect(screen.getByText('nightowl.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reveal password for github' })).toBeInTheDocument();
    expect(container.querySelectorAll('.registry-ribbon')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Export credentials (1)' })).toBeInTheDocument();
  });

  it('plays the vault-shut animation once on export success and clears it', () => {
    seed(PLAN);
    vi.useFakeTimers();
    renderRegistry();
    expect(screen.queryByTestId('vault-shut')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /export registry \(safe\)/i }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId('vault-shut')).toHaveLength(1);
    expect(screen.getByText('Exported').closest('[role="status"]')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(VAULT_SHUT_MS);
    });
    expect(screen.queryByTestId('vault-shut')).toBeNull();
    expect(VAULT_SHUT_MS).toBeLessThanOrEqual(2000);
  });

  it('shows an error toast and no animation when the export fails', () => {
    seed(PLAN);
    createObjectURL.mockImplementation(() => {
      throw new Error('blocked');
    });
    renderRegistry();

    fireEvent.click(screen.getByRole('button', { name: /export registry \(safe\)/i }));
    expect(screen.getByRole('alert')).toHaveTextContent('Export failed');
    expect(screen.queryByTestId('vault-shut')).toBeNull();
  });

  it('explains the credentials export in a shield warning popover', () => {
    seed(PLAN);
    renderRegistry([CRED]);
    fireEvent.click(screen.getByRole('button', { name: 'Credentials export contains secrets' }));
    const dialog = screen.getByRole('dialog', { name: 'About the credentials export' });
    expect(dialog).toHaveTextContent(/held in memory only this session/);
  });
});
