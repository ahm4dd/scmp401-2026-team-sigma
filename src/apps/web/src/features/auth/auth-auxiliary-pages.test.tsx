import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { useCurrentUser, useLogout } from '@/hooks/use-auth-session.js'
import { SEEDED_USERS, createProblemDetails } from '@/testing/fixtures/auth.fixtures.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { LockedPage } from './locked-page.js'
import { OnboardingGuidePage } from './onboarding-guide-page.js'
import { SessionExpiredPage } from './session-expired-page.js'

import type { components } from '@workspace/api-types'

function LogoutSafetyHarness() {
  const { data } = useCurrentUser()
  const logout = useLogout()

  return (
    <main>
      <h1>Active Session: {data?.user.email ?? 'none'}</h1>
      <ProblemDetailsBanner problem={logout.error} />
      <button type="button" onClick={() => logout.mutate()}>
        Sign Out
      </button>
    </main>
  )
}

describe('auxiliary auth screens and logout safety (SR-1.1, SR-1.2, IA)', () => {
  it('renders LockedPage with countdown, zero internal API symbol leaks, and zero axe violations', async () => {
    const { container } = renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.locked} element={<LockedPage />} />
      </Routes>,
      {
        initialEntries: [
          {
            pathname: APP_PATHS.locked,
            state: { retryAfterSeconds: 900, requestId: 'req_lock_423' },
          },
        ],
      },
    )

    expect(
      screen.getByRole('heading', { name: /account temporarily locked/iu }),
    ).toBeInTheDocument()
    expect(screen.getByText('15:00')).toBeInTheDocument()
    expect(screen.getByText('ERR_ACCOUNT_LOCKED · req_lock_423')).toBeInTheDocument()
    expect(screen.queryByText(/unlockUserAccount/u)).not.toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('renders SessionExpiredPage with requestId and zero-dead-end recovery links', async () => {
    const { container } = renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.sessionExpired} element={<SessionExpiredPage />} />
      </Routes>,
      {
        initialEntries: [
          {
            pathname: APP_PATHS.sessionExpired,
            state: { requestId: 'req_exp_401' },
          },
        ],
      },
    )

    expect(screen.getByText('ERR_UNAUTHORIZED_ACCESS · req_exp_401')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /sign in again/iu })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /recover password/iu })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /recover mfa device/iu })).toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('renders OnboardingGuidePage without exposing seeded ALICE2026A backup credentials', async () => {
    const user = userEvent.setup()
    const { container } = renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.onboarding} element={<OnboardingGuidePage />} />
      </Routes>,
      { initialEntries: [APP_PATHS.onboarding] },
    )

    const step1Axe = await axe.run(container)
    expect(step1Axe).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: /review authenticator setup/iu }))

    expect(screen.getByRole('img', { name: /illustrative qr code/iu })).toBeInTheDocument()
    expect(screen.queryByText('ALICE2026A')).not.toBeInTheDocument()

    const step2Axe = await axe.run(container)
    expect(step2Axe).toHaveNoViolations()
  })

  it('preserves session cache and surfaces RFC 9457 error when POST /auth/logout fails', async () => {
    const user = userEvent.setup()
    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      http.post('*/api/v1/auth/logout', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 403,
            title: 'Forbidden',
            errorCode: 'ERR_CSRF_INVALID',
            detail: 'CSRF verification failed.',
            instance: '/api/v1/auth/logout',
            requestId: 'req_logout_403',
          }),
          { status: 403, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.dashboard} element={<LogoutSafetyHarness />} />
        <Route
          path={APP_PATHS.login}
          element={
            <main>
              <h1>Sign In Route</h1>
            </main>
          }
        />
      </Routes>,
      { initialEntries: [APP_PATHS.dashboard] },
    )

    expect(
      await screen.findByRole('heading', { name: 'Active Session: alice@sigma.local' }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^sign out$/iu }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('ERR_CSRF_INVALID · req_logout_403')
    // Must stay on workspace instead of silently redirecting while HttpOnly cookie is still live
    expect(
      screen.getByRole('heading', { name: 'Active Session: alice@sigma.local' }),
    ).toBeInTheDocument()
  })
})
