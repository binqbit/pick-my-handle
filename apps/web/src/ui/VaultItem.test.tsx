import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider } from './Toast';
import { MASKED_AT_TEXT, VAULT_REVEAL_MS, VaultItem } from './VaultItem';

const SECRET = 'S3cr3t-Pa55word!xyz';

function renderVault(password = SECRET) {
  return render(
    <ToastProvider>
      <VaultItem service="github" displayName="GitHub" login="pickme" password={password} />
    </ToastProvider>,
  );
}

const revealBtn = () => screen.getByRole('button', { name: 'Reveal password for GitHub' });

/** Every attribute value on every element under `root`. */
function allAttributeValues(root: Element): string[] {
  const out: string[] = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    for (const attr of el.attributes) out.push(attr.value);
  }
  return out;
}

let writeText: ReturnType<typeof vi.fn>;
let readText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  writeText = vi.fn().mockResolvedValue(undefined);
  readText = vi.fn().mockResolvedValue('');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText, readText },
  });
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('VaultItem', () => {
  it('masks with the fixed text "password hidden" regardless of length', () => {
    for (const pw of ['a', SECRET, 'x'.repeat(200)]) {
      const { container, unmount } = renderVault(pw);
      expect(screen.getByText(MASKED_AT_TEXT)).toBeInTheDocument();
      const mask = container.querySelector('.ui-vault__mask')!;
      expect(mask).toHaveAttribute('aria-hidden', 'true');
      expect(mask.textContent).toBe('••••••••••');
      expect(container.textContent).not.toContain(pw.length > 1 ? pw : 'never');
      unmount();
    }
  });

  it('reveal toggle exposes aria-pressed and a label naming the service', () => {
    renderVault();
    expect(revealBtn()).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(revealBtn());
    expect(revealBtn()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(SECRET)).toBeInTheDocument();
    fireEvent.click(revealBtn());
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(screen.getByText(MASKED_AT_TEXT)).toBeInTheDocument();
  });

  it('re-masks 15 s after reveal', () => {
    const { container } = renderVault();
    fireEvent.click(revealBtn());
    expect(container.querySelector('.ui-vault__ring')).not.toBeNull();
    act(() => vi.advanceTimersByTime(VAULT_REVEAL_MS - 500));
    expect(screen.getByText(SECRET)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(500));
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(screen.getByText(MASKED_AT_TEXT)).toBeInTheDocument();
    expect(revealBtn()).toHaveAttribute('aria-pressed', 'false');
  });

  it('"Keep visible" prevents the re-mask and hides the ring', () => {
    const { container } = renderVault();
    fireEvent.click(revealBtn());
    fireEvent.click(screen.getByRole('button', { name: 'Keep visible' }));
    expect(screen.getByRole('button', { name: 'Keep visible' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(container.querySelector('.ui-vault__ring')).toBeNull();
    act(() => vi.advanceTimersByTime(VAULT_REVEAL_MS * 3));
    expect(screen.getByText(SECRET)).toBeInTheDocument();
  });

  it('never puts the secret in attributes, localStorage, or the console', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m),
    );
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { container } = renderVault();

    const check = () => {
      for (const v of allAttributeValues(container)) expect(v).not.toContain(SECRET);
    };
    check();
    fireEvent.click(revealBtn());
    check();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy password for GitHub' }));
    });
    check();
    act(() => vi.advanceTimersByTime(VAULT_REVEAL_MS));
    check();

    for (const call of setItem.mock.calls) expect(String(call[1])).not.toContain(SECRET);
    for (let i = 0; i < localStorage.length; i++) {
      expect(localStorage.getItem(localStorage.key(i)!) ?? '').not.toContain(SECRET);
    }
    for (const spy of logs) {
      for (const call of spy.mock.calls) expect(call.map(String).join(' ')).not.toContain(SECRET);
    }
  });

  it('copy writes only that credential on click and never reads the clipboard', async () => {
    renderVault();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy password for GitHub' }));
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenLastCalledWith(SECRET);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy login for GitHub' }));
    });
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenLastCalledWith('pickme');
    expect(readText).not.toHaveBeenCalled();
    // Still masked: copying does not reveal.
    expect(screen.getByText(MASKED_AT_TEXT)).toBeInTheDocument();
  });

  it('does not touch the clipboard without a user gesture', () => {
    renderVault();
    act(() => vi.advanceTimersByTime(VAULT_REVEAL_MS * 2));
    expect(writeText).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
  });

  it('reduced motion swaps the ring for countdown text and still re-masks at 15 s', () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('prefers-reduced-motion: reduce'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    try {
      const { container } = renderVault();
      fireEvent.click(revealBtn());
      expect(container.querySelector('.ui-vault__ring')).toBeNull();
      const countdown = () => container.querySelector('.ui-vault__countdown')?.textContent;
      expect(countdown()).toBe('15s');
      act(() => vi.advanceTimersByTime(5000));
      expect(countdown()).toBe('10s');
      act(() => vi.advanceTimersByTime(10_000));
      expect(screen.queryByText(SECRET)).toBeNull();
      expect(countdown()).toBeUndefined();
    } finally {
      window.matchMedia = original;
    }
  });

  it('a clipboard rejection shows an error toast and keeps the reveal state', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    renderVault();

    // Masked stays masked.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy password for GitHub' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Copy blocked by the browser. Select and copy manually.',
    );
    expect(screen.getByText(MASKED_AT_TEXT)).toBeInTheDocument();
    expect(revealBtn()).toHaveAttribute('aria-pressed', 'false');

    // Revealed stays revealed.
    fireEvent.click(revealBtn());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy password for GitHub' }));
    });
    expect(screen.getByText(SECRET)).toBeInTheDocument();
    expect(revealBtn()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(1);
  });
});
