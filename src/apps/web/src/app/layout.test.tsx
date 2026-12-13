import { useQuery } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import { apiClient, toApiProblem } from '@/lib/api-client.js'
import { queryKeys } from '@/lib/query-keys.js'
import { SEEDED_USERS, createProblemDetails } from '@/testing/fixtures/auth.fixtures.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { AppLayout } from './layout.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { components } from '@workspace/api-types'

function ProtectedQueryProbe() {
  useQuery<components['schemas']['AccountListResponse'], ApiProblem>({
    queryKey: queryKeys.accounts.mine(),
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/accounts/me', {
        params: { query: { page: 1, pageSize: 100 } },
      })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
  return <h1>Protected Probe</h1>
}

describe('web application shell (RBAC, IA §5.2, WCAG & 401 Expiry)', () => {
  it('renders all 5 IA customer navigation items, mobile Base UI drawer, cooldown banner, and zero role switchers', async () => {
    const user = userEvent.setup()
    const cooldownExpiry = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString()
    server.use(
      createAuthenticatedMeHandler({
        ...SEEDED_USERS.alice,
        recoveryCooldownUntil: cooldownExpiry,
      }),
    )

    const { container } = renderWithProviders(
      <Routes>
        <Route element={<AppLayout />}>
          <Route
            path={APP_PATHS.transfers}
            element={
              <div>
                <h1>Customer Transfers Ready</h1>
              </div>
            }
          />
        </Route>
      </Routes>,
      { initialEntries: [APP_PATHS.transfers] },
    )

    expect(await screen.findByText('Alice Carter')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Overview' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Accounts' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Transfers' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Payments' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Activity' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /open account/iu })).toBeInTheDocument()
    expect(screen.getByText(/idle timeout/iu)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/recovery cooldown active/iu)

    // Prototype role switcher must NEVER exist in production SPA
    expect(screen.queryByText(/staff compliance view/iu)).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /risk & exposure/iu })).not.toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveTextContent('Customer Transfers Ready')

    // Mobile drawer built on @base-ui/react Dialog traps focus and closes on Escape
    await user.click(screen.getByRole('button', { name: /open navigation/iu }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    const drawerAxe = await axe.run(container)
    expect(drawerAxe).toHaveNoViolations()

    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('renders operations navigation for BANK_STAFF without customer role switchers', async () => {
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.marcus))

    const { container } = renderWithProviders(
      <Routes>
        <Route element={<AppLayout />}>
          <Route
            path={APP_PATHS.adminReportsRisk}
            element={
              <div>
                <h1>Operations Console Ready</h1>
              </div>
            }
          />
        </Route>
      </Routes>,
      { initialEntries: [APP_PATHS.adminReportsRisk] },
    )

    expect(await screen.findByText('Marcus Holloway')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Risk & Exposure' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Financial Summary' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Audit Trail' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Account Governance' })).toBeInTheDocument()

    // Prototype role switchers and customer-only CTA must be absent
    expect(screen.queryByText(/switch to auditor/iu)).not.toBeInTheDocument()
    expect(screen.queryByText(/customer portal/iu)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /open account/iu })).not.toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('redirects to /session-expired when a protected endpoint returns 401 ERR_UNAUTHORIZED_ACCESS', async () => {
    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      http.get('*/api/v1/accounts/me', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 401,
            title: 'Unauthorized',
            errorCode: 'ERR_UNAUTHORIZED_ACCESS',
            detail: 'Session is missing, expired, or has been revoked.',
            instance: '/api/v1/accounts/me',
            requestId: 'req_expired_401',
          }),
          { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    renderWithProviders(
      <Routes>
        <Route element={<AppLayout />}>
          <Route path={APP_PATHS.dashboard} element={<ProtectedQueryProbe />} />
        </Route>
        <Route path={APP_PATHS.sessionExpired} element={<h1>Session Expired Screen</h1>} />
      </Routes>,
      { initialEntries: [APP_PATHS.dashboard] },
    )

    expect(
      await screen.findByRole('heading', { name: /session expired screen/iu }),
    ).toBeInTheDocument()
  })
})
