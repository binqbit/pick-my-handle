// Registers the @testing-library/jest-dom matcher types on this package's
// vitest. The package's own `@testing-library/jest-dom/vitest` typings augment
// whichever `vitest` resolves from the pnpm store (the hoisted copy, which may
// be a different major than the one apps/web uses), so the augmentation is
// declared here where `vitest` resolves to apps/web's dependency.
import type { TestingLibraryMatchers } from '@testing-library/jest-dom/matchers';

declare module 'vitest' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  interface Assertion<T = any> extends TestingLibraryMatchers<any, T> {}
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  interface AsymmetricMatchersContaining extends TestingLibraryMatchers<any, any> {}
}
