import { describe, expect, it } from 'vitest';
import { validateProfile } from '@pmh/core';
import {
  EXISTING_EMAIL_ERROR,
  computeCompleteness,
  prepareCompleteness,
  type PrepareFormState,
} from './completeness.js';

const base: PrepareFormState = {
  profile: { brandName: '', birthDate: '' },
  email: 'gmail',
  existingEmail: '',
};

describe('computeCompleteness', () => {
  it('counts fields without errors as completed', () => {
    const r = computeCompleteness({}, ['a', 'b', 'c'] as const, () => ({ b: 'B missing' }));
    expect(r).toEqual({
      completed: 2,
      total: 3,
      ratio: 2 / 3,
      missingOrInvalid: ['b'],
      errors: ['B missing'],
    });
  });

  it('ignores errors for non-required fields and returns ratio 1 with no required fields', () => {
    const r = computeCompleteness({}, [] as string[], () => ({ x: 'nope' }));
    expect(r).toEqual({ completed: 0, total: 0, ratio: 1, missingOrInvalid: [], errors: [] });
  });
});

describe('prepareCompleteness', () => {
  it('empty form: name and birth date missing, same messages as validateProfile', () => {
    const r = prepareCompleteness(base);
    expect(r.total).toBe(2);
    expect(r.completed).toBe(0);
    expect(r.ratio).toBe(0);
    expect(r.missingOrInvalid).toEqual(['name', 'birthDate']);
    expect(r.errors).toEqual(validateProfile(base.profile));
    expect(r.missingLabels).toEqual(['Brand name (or first name)', 'Birth date']);
  });

  it('first name alone satisfies the name rule; malformed date is invalid', () => {
    const r = prepareCompleteness({
      ...base,
      profile: { firstName: 'Alex', birthDate: '01/02/2000' },
    });
    expect(r.missingOrInvalid).toEqual(['birthDate']);
    expect(r.ratio).toBe(0.5);
  });

  it('custom email adds a required existing-email field', () => {
    const state: PrepareFormState = {
      profile: { brandName: 'Nightjar', birthDate: '1990-10-31' },
      email: 'custom',
      existingEmail: '  ',
    };
    const r = prepareCompleteness(state);
    expect(r.total).toBe(3);
    expect(r.missingOrInvalid).toEqual(['existingEmail']);
    expect(r.errors).toEqual([EXISTING_EMAIL_ERROR]);
    expect(prepareCompleteness({ ...state, existingEmail: 'a@b.co' })).toMatchObject({
      completed: 3,
      ratio: 1,
      missingOrInvalid: [],
    });
  });
});
