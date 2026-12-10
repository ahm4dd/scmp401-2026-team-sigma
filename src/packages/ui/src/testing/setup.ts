import vitestAxe from '@chialab/vitest-axe'
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, expect } from 'vitest'

expect.extend(vitestAxe)

afterEach(() => {
  cleanup()
})
