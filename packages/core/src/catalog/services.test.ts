import { describe, it, expect } from 'vitest';
import { SERVICE_CATALOG, POPULARITY } from './services.js';

describe('catalog consistency', () => {
  it('has no duplicate service ids', () => {
    const ids = SERVICE_CATALOG.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('catalog ids equal POPULARITY keys', () => {
    const catalogIds = [...SERVICE_CATALOG.map((s) => s.id)].sort();
    const popularityKeys = Object.keys(POPULARITY).sort();
    expect(catalogIds).toEqual(popularityKeys);
  });
});
