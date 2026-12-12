import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import { clearMfaChallenge, useMfaChallenge } from '@/lib/mfa-challenge-store.js'
import {
  SEEDED_USERS,
  createAuthSessionResponse,
  createLoginChallengeResponse,
  createProblemDetails,
} from '@/testing/fixtures/auth.fixtures.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { LoginPage } from './login-page.js'

import type { components } from '@workspace/api-types'

function MfaDestinationProbe() {
  const location = useLocation()
  const challenge = useMfaChallenge()
  return (
    <main>
      <h1>MFA Challenge Screen</h1>
      <p>{challenge?.challengeToken ?? 'missing-token'}</p>
      <p>{challenge?.emailHint ?? 'missing-email'}</p>
      <p>{location.state === null ? 'router-state-empty' : 'router-state-leaked'}</p>
    </main>
  )
}

function renderLoginRoutes() {
  return renderWithProviders(
    <Routes>
      <Route path={APP_PATHS.login} element={<LoginPage />} />
      <Route path={APP_PATHS.mfaVerify} element={<MfaDestinationProbe />} />
      <Route
        path={APP_PATHS.dashboard}
        element={
          <main>
            <h1>Customer Dashboard</h1>
          </main>
        }
      />
      <Route
        path={APP_PATHS.adminReportsRisk}
        element={
          <main>
            <h1>Admin Risk Console</h1>
          </main>
        }
      />
      <Route
        path={APP_PATHS.locked}
        element={
          <main>
            <h1>Account Locked Screen</h1>
          </main>
        }
      />
    </Routes>,
    { initialEntries: [APP_PATHS.login] },
  )
}

describe('login page (UR-1, SR-1.1, SR-1.2)', () => {
  beforeEach(() => {
    clearMfaChallenge()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('completes 1-step login with inline TOTP and disables submit while pending with zero axe violations', async () => {
    const user = userEvent.setup()
    let resolveLogin: (() => void) | undefined

    server.use(
      http.post('*/api/v1/auth/login', async ({ request }) => {
        const body = (await request.json()) as components['schemas']['LoginRequest']
        expect(body.email).toBe('alice@sigma.local')
        expect(body.totpCode).toBe('482910')

        await new Promise<void>((resolve) => {
          resolveLogin = resolve
        })

        return HttpResponse.json<components['schemas']['LoginResponse']>(
          createAuthSessionResponse(SEEDED_USERS.alice),
          { status: 200 },
        )
      }),
    )

    const { container } = renderLoginRoutes()

    const initialAxe = await axe.run(container)
    expect(initialAxe).toHaveNoViolations()

    await user.type(screen.getByLabelText(/email address/iu), 'alice@sigma.local')
    await user.type(screen.getByLabelText(/^password$/iu), 'CorrectHorseBatteryStaple!9')
    await user.click(screen.getByRole('button', { name: /enter 6-digit authenticator code now/iu }))
    await user.type(screen.getByLabelText(/authenticator code/iu), '482910')

    await user.click(screen.getByRole('button', { name: /^continue$/iu }))

    const pendingButton = await screen.findByRole('button', { name: /verifying/iu })
    expect(pendingButton).toBeDisabled()

    resolveLogin?.()

    expect(await screen.findByRole('heading', { name: 'Customer Dashboard' })).toBeInTheDocument()
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })

  it('completes 2-step login via memory-only MFA store without router history.state or browser storage', async () => {
    const user = userEvent.setup()

    server.use(
      http.post('*/api/v1/auth/login', async ({ request }) => {
        const body = (await request.json()) as components['schemas']['LoginRequest']
        expect(body.totpCode).toBeUndefined()
        return HttpResponse.json<components['schemas']['LoginResponse']>(
          createLoginChallengeResponse({ challengeToken: 'mfa_chg_test_token_123' }),
          { status: 200 },
        )
      }),
    )

    renderLoginRoutes()

    await user.type(screen.getByLabelText(/email address/iu), 'alice@sigma.local')
    await user.type(screen.getByLabelText(/^password$/iu), 'CorrectHorseBatteryStaple!9')
    await user.click(screen.getByRole('button', { name: /^continue$/iu }))

    expect(await screen.findByRole('heading', { name: 'MFA Challenge Screen' })).toBeInTheDocument()
    expect(screen.getByText('mfa_chg_test_token_123')).toBeInTheDocument()
    expect(screen.getByText('alice@sigma.local')).toBeInTheDocument()
    expect(screen.getByText('router-state-empty')).toBeInTheDocument()
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })

  it('renders RFC 9457 error banners for 401, 403 frozen, 403 CSRF, and maps 422 field pointers', async () => {
    const user = userEvent.setup()

    const cases = [
      {
        status: 401,
        title: 'Unauthorized',
        errorCode: 'ERR_INVALID_CREDENTIALS' as const,
        detail: 'Authentication failed. Verify your credentials and verification code.',
        requestId: 'req_login_401',
      },
      {
        status: 403,
        title: 'Forbidden',
        errorCode: 'ERR_ACCOUNT_FROZEN' as const,
        detail: 'Account is frozen. Contact bank staff for compliance clearance.',
        requestId: 'req_login_403_frozen',
      },
      {
        status: 403,
        title: 'Forbidden',
        errorCode: 'ERR_CSRF_INVALID' as const,
        detail: 'CSRF verification failed.',
        requestId: 'req_login_403_csrf',
      },
    ]

    const { container } = renderLoginRoutes()
    await user.type(screen.getByLabelText(/email address/iu), 'alice@sigma.local')
    await user.type(screen.getByLabelText(/^password$/iu), 'WrongPassword!999')

    for (const scenario of cases) {
      server.use(
        http.post('*/api/v1/auth/login', () =>
          HttpResponse.json<components['schemas']['ProblemDetails']>(
            createProblemDetails({
              status: scenario.status,
              title: scenario.title,
              errorCode: scenario.errorCode,
              detail: scenario.detail,
              instance: '/api/v1/auth/login',
              requestId: scenario.requestId,
            }),
            {
              status: scenario.status,
              headers: { 'Content-Type': 'application/problem+json' },
            },
          ),
        ),
      )

      await user.click(screen.getByRole('button', { name: /^continue$/iu }))

      const alert = await screen.findByRole('alert')
      await waitFor(() => {
        expect(alert).toHaveTextContent(scenario.detail)
        expect(alert).toHaveTextContent(`${scenario.errorCode} · ${scenario.requestId}`)
      })
    }

    // Verify 422 JSON Pointer field mapping and focus
    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 422,
            title: 'Unprocessable Entity',
            errorCode: 'ERR_VALIDATION_FAILED',
            detail: 'Request validation failed.',
            instance: '/api/v1/auth/login',
            requestId: 'req_login_422',
            errors: [{ pointer: '/password', detail: 'Password rejected by policy.' }],
          }),
          { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    await user.click(screen.getByRole('button', { name: /^continue$/iu }))
    const passwordInput = screen.getByLabelText(/^password$/iu)
    await waitFor(() => {
      expect(passwordInput).toHaveAttribute('aria-invalid', 'true')
      expect(passwordInput).toHaveFocus()
    })
    expect(screen.getByText('ERR_VALIDATION_FAILED · req_login_422')).toBeInTheDocument()

    const errorStateAxe = await axe.run(container)
    expect(errorStateAxe).toHaveNoViolations()
  })

  it('renders live Retry-After countdown banners and disables submit during 423 lockout and 429 rate limit', async () => {
    const user = userEvent.setup()

    const { container } = renderLoginRoutes()
    await user.type(screen.getByLabelText(/email address/iu), 'alice@sigma.local')
    await user.type(screen.getByLabelText(/^password$/iu), 'WrongPassword!999')

    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 423,
            title: 'Locked',
            errorCode: 'ERR_ACCOUNT_LOCKED',
            detail: 'Account is temporarily locked for 15 minutes after repeated failed attempts.',
            instance: '/api/v1/auth/login',
            requestId: 'req_login_423',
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

    await user.click(screen.getByRole('button', { name: /^continue$/iu }))
    const lockedAlert = await screen.findByRole('alert')
    expect(lockedAlert).toHaveTextContent('ERR_ACCOUNT_LOCKED · req_login_423')
    expect(lockedAlert).toHaveTextContent('15:00')
    expect(screen.getByRole('button', { name: /^continue$/iu })).toBeDisabled()
    expect(
      screen.getByRole('link', { name: /view lockout recovery options/iu }),
    ).toBeInTheDocument()

    // Dismissing the banner re-enables submission so the next scenario can be exercised
    await user.click(screen.getByRole('button', { name: /dismiss error notice/iu }))
    expect(screen.getByRole('button', { name: /^continue$/iu })).toBeEnabled()

    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 429,
            title: 'Too Many Requests',
            errorCode: 'ERR_RATE_LIMITED',
            detail: 'Rate limit exceeded. Retry after the duration specified in Retry-After.',
            instance: '/api/v1/auth/login',
            requestId: 'req_login_429',
          }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/problem+json',
              'Retry-After': '45',
            },
          },
        ),
      ),
    )

    await user.click(screen.getByRole('button', { name: /^continue$/iu }))
    const rateAlert = await screen.findByRole('alert')
    await waitFor(() => {
      expect(rateAlert).toHaveTextContent('ERR_RATE_LIMITED · req_login_429')
      expect(rateAlert).toHaveTextContent('00:45')
      expect(screen.getByRole('button', { name: /^continue$/iu })).toBeDisabled()
    })

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })
})
