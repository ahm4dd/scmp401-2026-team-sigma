import vitestAxe from '@chialab/vitest-axe'
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect } from 'vitest'

import { clearMfaChallenge } from '@/lib/mfa-challenge-store.js'
import { clearReplayedReceipts } from '@/lib/receipt-replay-store.js'

import { server } from './msw/server.js'

expect.extend(vitestAxe)

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' })
})

afterEach(() => {
  server.resetHandlers()
  clearMfaChallenge()
  clearReplayedReceipts()
  cleanup()
})

afterAll(() => {
  server.close()
})
