import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LaunchPlan } from '@pmh/core';
import { PreparationPage } from './PreparationPage';
import { MotionProvider } from '../motion/MotionProvider';
import { LaunchProvider } from '../state/LaunchContext';

const PLAN: LaunchPlan = {
  name: 'nightowl',
  services: [{ service: 'github', availability: 'available', willAttempt: true }],
  confirmed: true,
};

function seed(plan: LaunchPlan | null) {
  localStorage.setItem(
    'pmh.launch.v1',
    JSON.stringify({ handle: 'nightowl', description: '', results: {}, plan, preparation: null }),
  );
}

function renderPrepare() {
  return render(
    <MotionProvider>
      <MemoryRouter initialEntries={['/prepare']}>
        <LaunchProvider>
          <Routes>
            <Route path="/prepare" element={<PreparationPage />} />
            <Route path="/launch" element={<p>Launch stage</p>} />
          </Routes>
        </LaunchProvider>
      </MemoryRouter>
    </MotionProvider>,
  );
}

const cauldron = () => screen.getByRole('progressbar', { name: 'Required fields complete' });
const continueBtn = () => screen.getByRole('button', { name: /continue to registration/i });
const brandInput = () => screen.getByLabelText('Brand name') as HTMLInputElement;

function pickFirstOfMonth() {
  const trigger = screen.getByText('Select your birth date').closest('button')!;
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Choose date' });
  fireEvent.click(within(dialog).getByRole('button', { name: '1' }));
}

beforeEach(() => {
  localStorage.clear();
  seed(PLAN);
});

describe('PreparationPage', () => {
  it('groups fields into labelled ingredient cards', () => {
    renderPrepare();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Preparation');
    expect(screen.getByRole('region', { name: 'Profile' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Primary email' })).toBeInTheDocument();
  });

  it('updates the cauldron ratio on every required field change', () => {
    renderPrepare();
    // The handle seeds the brand name; birth date is still missing.
    expect(brandInput()).toHaveValue('nightowl');
    expect(cauldron()).toHaveAttribute('aria-valuenow', '50');

    fireEvent.change(brandInput(), { target: { value: '' } });
    expect(cauldron()).toHaveAttribute('aria-valuenow', '0');

    fireEvent.change(brandInput(), { target: { value: 'Nightjar' } });
    expect(cauldron()).toHaveAttribute('aria-valuenow', '50');

    pickFirstOfMonth();
    expect(cauldron()).toHaveAttribute('aria-valuenow', '100');
    expect(cauldron()).toHaveAttribute('data-complete', 'true');
  });

  it('keeps Continue explained-disabled with a tooltip listing missing fields', () => {
    renderPrepare();
    fireEvent.change(brandInput(), { target: { value: '' } });

    const btn = continueBtn();
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    act(() => btn.focus());
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Brand name (or first name)');
    expect(tip).toHaveTextContent('Birth date');
    expect(btn).toHaveAttribute('aria-describedby', tip.id);

    // A click while incomplete does not navigate.
    fireEvent.click(btn);
    expect(screen.queryByText('Launch stage')).toBeNull();
  });

  it('enables Continue once complete and navigates to /launch', () => {
    renderPrepare();
    pickFirstOfMonth();
    const btn = continueBtn();
    expect(btn).not.toHaveAttribute('aria-disabled');
    act(() => btn.focus());
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.click(btn);
    expect(screen.getByText('Launch stage')).toBeInTheDocument();
    const stored = JSON.parse(localStorage.getItem('pmh.launch.v1')!);
    expect(stored.preparation.profile.brandName).toBe('nightowl');
    expect(stored.preparation.email).toBe('gmail');
  });

  it('announces the errors list via role="alert" without clearing values', () => {
    renderPrepare();
    fireEvent.change(brandInput(), { target: { value: '' } });
    const first = screen.getByLabelText(/First name/) as HTMLInputElement;
    fireEvent.change(first, { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(/Phone/), { target: { value: '+1 555' } });

    fireEvent.click(continueBtn());

    const alert = screen.getByRole('alert');
    const items = within(alert)
      .getAllByRole('listitem')
      .map((li) => li.textContent?.trim());
    expect(items).toEqual([
      'A brand name (or first name) is required.',
      'Birth date is required (YYYY-MM-DD).',
    ]);
    expect(screen.getByLabelText(/Phone/)).toHaveValue('+1 555');
  });

  it('requires the existing email for a custom provider', () => {
    renderPrepare();
    pickFirstOfMonth();
    fireEvent.click(screen.getByRole('button', { name: 'Connect existing email' }));
    expect(cauldron()).toHaveAttribute('aria-valuenow', '67');
    expect(continueBtn()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(screen.getByLabelText('Existing email'), {
      target: { value: 'me@example.com' },
    });
    expect(continueBtn()).not.toHaveAttribute('aria-disabled');
  });

  it('renders the "accept terms" toggle off by default and omits autoConsent', () => {
    renderPrepare();
    const toggle = screen.getByLabelText('Agent may accept terms on my behalf') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    pickFirstOfMonth();
    fireEvent.click(continueBtn());
    const stored = JSON.parse(localStorage.getItem('pmh.launch.v1')!);
    expect(stored.preparation.autoConsent).toBeUndefined();
  });

  it('sends autoConsent: true in the PreparationConfig when the toggle is on', () => {
    renderPrepare();
    fireEvent.click(screen.getByLabelText('Agent may accept terms on my behalf'));
    pickFirstOfMonth();
    fireEvent.click(continueBtn());
    expect(screen.getByText('Launch stage')).toBeInTheDocument();
    const stored = JSON.parse(localStorage.getItem('pmh.launch.v1')!);
    expect(stored.preparation.autoConsent).toBe(true);
  });

  it('shows the locked state when no plan is confirmed', () => {
    localStorage.clear();
    seed({ ...PLAN, confirmed: false });
    renderPrepare();
    expect(screen.getByText('Confirm a plan first')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /go to plan/i })).toBeInTheDocument();
  });
});
