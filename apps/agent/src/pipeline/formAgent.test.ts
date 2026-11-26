import { describe, expect, it } from 'vitest';
import { defaultBirthDate, dobValueFor } from './formAgent.js';

describe('defaultBirthDate', () => {
  it('is deterministic per seed and always an adult date in 1995-2000', () => {
    for (const seed of ['a', 'hunter2', 'x'.repeat(20), '']) {
      const d = defaultBirthDate(seed);
      expect(d).toBe(defaultBirthDate(seed));
      expect(d).toMatch(/^(199[5-9]|2000)-\d{2}-\d{2}$/);
      const [, m, day] = d.split('-').map(Number);
      expect(m).toBeGreaterThanOrEqual(1);
      expect(m).toBeLessThanOrEqual(12);
      expect(day).toBeGreaterThanOrEqual(1);
      expect(day).toBeLessThanOrEqual(28);
    }
  });
});

describe('dobValueFor', () => {
  const facts = { birthYear: '1997', birthMonth: '07', birthDay: '07', birthMonthName: 'July' };
  it('maps month/day/year selects to option text', () => {
    expect(dobValueFor({ kind: 'select', label: 'Month' }, facts)).toBe('July');
    expect(dobValueFor({ kind: 'select', label: 'Day' }, facts)).toBe('7');
    expect(dobValueFor({ kind: 'select', label: 'Year' }, facts)).toBe('1997');
  });
  it('uses numeric parts for text inputs', () => {
    expect(dobValueFor({ kind: 'input', label: 'MM' }, facts)).toBe('07');
  });
  it('ignores unrelated fields', () => {
    expect(dobValueFor({ kind: 'input', label: 'Username' }, facts)).toBe('');
  });
});
