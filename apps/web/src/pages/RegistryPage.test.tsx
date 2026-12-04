import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchPlan } from '@pmh/core';
import { RegistryPage, VAULT_SHUT_MS } from './RegistryPage';
import { MotionProvider } from '../motion/MotionProvider';
import { LaunchProvider, useLaunch, type AccountCredential } from '../state/LaunchContext';
import { SecurityChecklistProvider } from '../state/SecurityChecklistContext';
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

/** jsdom's Blob has no .text(); read it through FileReader. */
function readBlob(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsText(b);
  });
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
    const empty = screen
      .getByRole('heading', { level: 2, name: 'Nothing to export yet' })
      .closest('section')!;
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

  it('clears the pending shut timer on unmount so the deferred setShut never runs', () => {
    seed(PLAN);
    vi.useFakeTimers();
    const { unmount } = renderRegistry();
    fireEvent.click(screen.getByRole('button', { name: /export registry \(safe\)/i }));
    expect(screen.getAllByTestId('vault-shut')).toHaveLength(1);
    const pendingBefore = vi.getTimerCount();
    expect(pendingBefore).toBeGreaterThan(0);

    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    unmount();
    expect(clearSpy).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBeLessThan(pendingBefore);

    // Firing the remaining time must not throw or touch the unmounted component.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => {
      vi.advanceTimersByTime(VAULT_SHUT_MS * 2);
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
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

  it('shows three status badges per row with text and an icon', () => {
    seed(PLAN);
    localStorage.setItem('pmh.security.v1', JSON.stringify({ github: { twoFactor: true } }));
    const { container } = render(
      <MotionProvider>
        <ToastProvider>
          <SecurityChecklistProvider>
            <LaunchProvider>
              <RegistryPage />
            </LaunchProvider>
          </SecurityChecklistProvider>
        </ToastProvider>
      </MotionProvider>,
    );
    const rows = container.querySelectorAll('.registry-row');
    expect(rows).toHaveLength(2);
    for (const row of Array.from(rows)) {
      const badges = row.querySelectorAll('.registry-status');
      expect(badges).toHaveLength(3);
      for (const b of Array.from(badges)) {
        expect(b.querySelector('svg')).not.toBeNull();
        expect(b.textContent).toMatch(/: (Not started|In progress|Needs you|Done|Failed)$/);
      }
    }
    const domainRow = rows[1]!;
    expect(domainRow).toHaveTextContent('Registration: Not started');
    expect(domainRow).toHaveTextContent('Brand: Not started');
    expect(domainRow).toHaveTextContent('Security: Not started');
    // Manual checklist progress shows up as an in-progress security status.
    expect(rows[0]).toHaveTextContent('Security: In progress');
  });

  it('exports the safe registry with statuses and no password', async () => {
    seed(PLAN);
    let blob: Blob | undefined;
    createObjectURL.mockImplementation(((b: Blob) => {
      blob = b;
      return 'blob:mock';
    }) as never);
    renderRegistry([CRED]);
    fireEvent.click(screen.getByRole('button', { name: /export registry \(safe\)/i }));
    const text = await readBlob(blob!);
    expect(text).not.toContain('s3cret-pass');
    const json = JSON.parse(text);
    expect(json.accounts[0].passwordRef).toBe('pm://pick-my-handle/github');
    expect(json.accounts[1].passwordRef).toBeNull();
    expect(json.accounts[0].statuses).toHaveProperty('brandSetup');
  });

  it('keeps the credentials CSV export unchanged', async () => {
    seed(PLAN);
    let blob: Blob | undefined;
    createObjectURL.mockImplementation(((b: Blob) => {
      blob = b;
      return 'blob:mock';
    }) as never);
    renderRegistry([CRED]);
    fireEvent.click(screen.getByRole('button', { name: 'Export credentials (1)' }));
    expect(await readBlob(blob!)).toBe('service,login,password\ngithub,nightowl,s3cret-pass');
  });

  it('explains the credentials export in a shield warning popover', () => {
    seed(PLAN);
    renderRegistry([CRED]);
    fireEvent.click(screen.getByRole('button', { name: 'Credentials export contains secrets' }));
    const dialog = screen.getByRole('dialog', { name: 'About the credentials export' });
    expect(dialog).toHaveTextContent(/held in memory only this session/);
  });
});
