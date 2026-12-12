import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import { clearMfaChallenge, getMfaChallenge, setMfaChallenge } from '@/lib/mfa-challenge-store.js'
import {
  SEEDED_USERS,
  createAuthSessionResponse,
  createProblemDetails,
} from '@/testing/fixtures/auth.fixtures.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { MfaVerifyPage } from './mfa-verify-page.js'

import type { components } from '@workspace/api-types'

function renderMfaVerify() {
  return renderWithProviders(
    <Routes>
      <Route path={APP_PATHS.mfaVerify} element={<MfaVerifyPage />} />
      <Route
        path={APP_PATHS.login}
        element={
          <main>
            <h1>Sign In Route</h1>
          </main>
        }
      />
      <Route
        path={APP_PATHS.dashboard}
        element={
          <main>
            <h1>Customer Dashboard</h1>
          </main>
        }
      />
      <Route
        path={APP_PATHS.locked}
        element={
          <main>
            <h1>Locked Route</h1>
          </main>
        }
      />
    </Routes>,
    { initialEntries: [APP_PATHS.mfaVerify] },
  )
}

describe('mfa verify page (SR-1.1, SR-1.2)', () => {
  beforeEach(() => {
    clearMfaChallenge()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('renders ERR_INVALID_CREDENTIALS (never ERR_INVALID_MFA) on 401 and handles 423 lockout with zero axe violations', async () => {
    const user = userEvent.setup()

    server.use(
      http.post('*/api/v1/auth/mfa/verify', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 401,
            title: 'Unauthorized',
            errorCode: 'ERR_INVALID_CREDENTIALS',
            detail: 'Authentication failed. Verify your credentials and verification code.',
            instance: '/api/v1/auth/mfa/verify',
            requestId: 'req_mfa_401',
          }),
          { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    setMfaChallenge({
      challengeToken: 'mfa_chg_valid_001',
      challengeExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      emailHint: 'alice@sigma.local',
    })

    const { container } = renderMfaVerify()

    await user.type(screen.getByRole('textbox', { name: 'Digit 1' }), '1')
    await user.type(screen.getByRole('textbox', { name: 'Digit 2' }), '2')
    await user.type(screen.getByRole('textbox', { name: 'Digit 3' }), '3')
    await user.type(screen.getByRole('textbox', { name: 'Digit 4' }), '4')
    await user.type(screen.getByRole('textbox', { name: 'Digit 5' }), '5')
    await user.type(screen.getByRole('textbox', { name: 'Digit 6' }), '6')

    await user.click(screen.getByRole('button', { name: /verify & sign in/iu }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('ERR_INVALID_CREDENTIALS · req_mfa_401')
    expect(alert).not.toHaveTextContent('ERR_INVALID_MFA')

    server.use(
      http.post('*/api/v1/auth/mfa/verify', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 423,
            title: 'Locked',
            errorCode: 'ERR_ACCOUNT_LOCKED',
            detail: 'Account is temporarily locked for 15 minutes after repeated failed attempts.',
            instance: '/api/v1/auth/mfa/verify',
            requestId: 'req_mfa_423',
          }),
          {
            status: 423,
            headers: {
              'Content-Type': 'application/problem+json',
              'Retry-After': '900',
            },
          },
        ),
      ),
    )

    await user.click(screen.getByRole('button', { name: /verify & sign in/iu }))
    const lockedAlert = await screen.findByRole('alert')
    expect(lockedAlert).toHaveTextContent('ERR_ACCOUNT_LOCKED · req_mfa_423')
    expect(lockedAlert).toHaveTextContent('15:00')
    expect(screen.getByRole('button', { name: /verify & sign in/iu })).toBeDisabled()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('redirects to dashboard and clears memory challenge store upon valid 6-digit verification', async () => {
    const user = userEvent.setup()

    server.use(
      http.post('*/api/v1/auth/mfa/verify', async ({ request }) => {
        const body = (await request.json()) as components['schemas']['VerifyMfaRequest']
        expect(body).toEqual({
          challengeToken: 'mfa_chg_valid_002',
          totpCode: '482910',
        })
        return HttpResponse.json<components['schemas']['AuthSessionResponse']>(
          createAuthSessionResponse(SEEDED_USERS.alice),
          { status: 200 },
        )
      }),
    )

    setMfaChallenge({
      challengeToken: 'mfa_chg_valid_002',
      challengeExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      emailHint: 'alice@sigma.local',
    })

    renderMfaVerify()

    const digit1 = screen.getByRole('textbox', { name: 'Digit 1' })
    await user.click(digit1)
    await user.paste('482910')
    await user.click(screen.getByRole('button', { name: /verify & sign in/iu }))

    expect(await screen.findByRole('heading', { name: 'Customer Dashboard' })).toBeInTheDocument()
    expect(getMfaChallenge()).toBeNull()
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })

  it('clears challenge store on Back to sign in and shows recovery notice when opened directly', async () => {
    const user = userEvent.setup()

    setMfaChallenge({
      challengeToken: 'mfa_chg_cancel_003',
      challengeExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      emailHint: 'alice@sigma.local',
    })

    const { unmount } = renderMfaVerify()
    await user.click(screen.getByRole('link', { name: /back to sign in/iu }))
    expect(await screen.findByRole('heading', { name: 'Sign In Route' })).toBeInTheDocument()
    expect(getMfaChallenge()).toBeNull()
    unmount()

    const { container } = renderMfaVerify()

    expect(
      screen.getByRole('heading', { name: /verification challenge expired/iu }),
    ).toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
