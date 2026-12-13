import 'vitest'

declare module 'vitest' {
  // Vitest 5 uses two type parameters on Assertion<R, T>; @chialab/vitest-axe 0.19.3 targets Vitest 4.
  interface Assertion<R = unknown, _T = unknown> {
    toHaveNoViolations(): R
  }

  interface AsymmetricMatchersContaining {
    toHaveNoViolations(): unknown
  }
}
