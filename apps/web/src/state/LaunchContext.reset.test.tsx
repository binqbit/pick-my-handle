import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LaunchProvider, useLaunch } from './LaunchContext.js';
import { BrandDraftProvider, useBrandDraft } from './BrandDraftContext.js';
import { SecurityChecklistProvider, useSecurityChecklist } from './SecurityChecklistContext.js';
import { AccountStatusProvider } from './AccountStatusContext.js';
import { ACCOUNT_STATUS_STORAGE_KEY, BRAND_STORAGE_KEY, SECURITY_STORAGE_KEY } from './resetBus.js';

// AccountStatusProvider subscribes to the agent; give it an inert connection.
vi.mock('../agent/AgentProvider.js', () => ({
  useAgent: () => ({ status: 'offline', send: () => {} }),
}));

let launch: ReturnType<typeof useLaunch>;
let brand: ReturnType<typeof useBrandDraft>;
let security: ReturnType<typeof useSecurityChecklist>;

function Probe() {
  launch = useLaunch();
  brand = useBrandDraft();
  security = useSecurityChecklist();
  return <span>{brand.draft.description}</span>;
}

function renderAll() {
  render(
    <LaunchProvider>
      <AccountStatusProvider>
        <BrandDraftProvider>
          <SecurityChecklistProvider>
            <Probe />
          </SecurityChecklistProvider>
        </BrandDraftProvider>
      </AccountStatusProvider>
    </LaunchProvider>,
  );
}

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('LaunchContext.reset()', () => {
  it('clears the brand draft, account statuses and security checklist', () => {
    localStorage.setItem(
      ACCOUNT_STATUS_STORAGE_KEY,
      JSON.stringify({
        github: { brandSetup: { value: 'done', source: { kind: 'manual' }, updatedAt: 1 } },
      }),
    );
    renderAll();
    act(() => {
      brand.setDescription('hello brand');
      security.setChecked('github', 'twoFactor', true);
    });
    expect(screen.getByText('hello brand')).toBeInTheDocument();
    expect(localStorage.getItem(BRAND_STORAGE_KEY)).toContain('hello brand');
    expect(localStorage.getItem(SECURITY_STORAGE_KEY)).toContain('twoFactor');

    act(() => launch.reset());

    expect(brand.draft.description).toBe('');
    expect(security.checklist).toEqual({});
    expect(localStorage.getItem(BRAND_STORAGE_KEY)).not.toContain('hello brand');
    expect(localStorage.getItem(SECURITY_STORAGE_KEY)).toBe('{}');
    expect(localStorage.getItem(ACCOUNT_STATUS_STORAGE_KEY)).toBe('{}');
  });

  it('works when localStorage throws', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    try {
      renderAll();
      act(() => brand.setDescription('in memory'));
      expect(brand.draft.description).toBe('in memory');
      expect(() => act(() => launch.reset())).not.toThrow();
      expect(brand.draft.description).toBe('');
    } finally {
      spy.mockRestore();
      getSpy.mockRestore();
    }
  });
});
