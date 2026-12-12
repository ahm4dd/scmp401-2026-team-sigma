import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import { ForbiddenPage } from '@/features/auth/forbidden-page.js'
import { ROLES } from '@/lib/rbac.js'
import { SEEDED_USERS, createProblemDetails } from '@/testing/fixtures/auth.fixtures.js'
import {
  createAuthenticatedMeHandler,
  createUnauthenticatedMeHandler,
} from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { RoleGate } from './role-gate.js'
import { ProtectedRoute, PublicOnlyRoute, RoleRoute } from './route-guards.js'

import type { components } from '@workspace/api-types'

function AdminProtectedHarness() {
  return (
    <main>
      <h1>Admin Risk Console</h1>
      <RoleGate allowed={[ROLES.BANK_STAFF]}>
        <button type="button">Unfreeze Account</button>
      </RoleGate>
    </main>
  )
}

function renderGuardedRoutes(initialPath: string) {
  return renderWithProviders(
    <Routes>
      <Route element={<PublicOnlyRoute />}>
        <Route
          path={APP_PATHS.login}
          element={
            <main>
              <h1>Sign In Route</h1>
            </main>
          }
        />
      </Route>
      <Route element={<ProtectedRoute />}>
        <Route path={APP_PATHS.forbidden} element={<ForbiddenPage />} />
        <Route
          path={APP_PATHS.dashboard}
          element={
            <main>
              <h1>Customer Dashboard</h1>
            </main>
          }
        />
        <Route element={<RoleRoute allowed={[ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR]} />}>
          <Route path={APP_PATHS.adminReportsRisk} element={<AdminProtectedHarness />} />
        </Route>
      </Route>
    </Routes>,
    { initialEntries: [initialPath] },
  )
}

describe('role gate and route guards (SR-4.1, ADR 0013)', () => {
  it('blocks CUSTOMER from /admin/* routes and renders 403 Forbidden screen with zero axe violations', async () => {
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.alice))

    const { container } = renderGuardedRoutes(APP_PATHS.adminReportsRisk)

    expect(
      await screen.findByRole('heading', { name: /access not permitted/iu }),
    ).toBeInTheDocument()
    expect(screen.getByText('ERR_FORBIDDEN_ROLE')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Admin Risk Console' })).not.toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('allows ADMIN_AUDITOR on /admin/* while hiding BANK_STAFF-only controls via RoleGate', async () => {
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.elena))

    const { container } = renderGuardedRoutes(APP_PATHS.adminReportsRisk)

    expect(await screen.findByRole('heading', { name: 'Admin Risk Console' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Unfreeze Account' })).not.toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('renders BANK_STAFF-only controls for BANK_STAFF and redirects unauthenticated users to /login', async () => {
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.marcus))

    renderGuardedRoutes(APP_PATHS.adminReportsRisk)

    expect(await screen.findByRole('button', { name: 'Unfreeze Account' })).toBeInTheDocument()

    server.use(createUnauthenticatedMeHandler())
    renderGuardedRoutes(APP_PATHS.adminReportsRisk)

    expect(await screen.findByRole('heading', { name: 'Sign In Route' })).toBeInTheDocument()
  })

  it('redirects authenticated CUSTOMER away from PublicOnlyRoute /login to /dashboard', async () => {
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.alice))

    renderGuardedRoutes(APP_PATHS.login)

    expect(await screen.findByRole('heading', { name: 'Customer Dashboard' })).toBeInTheDocument()
  })

  it('renders a retryable RFC 9457 error fallback instead of logging out on 500 from GET /auth/me', async () => {
    const user = userEvent.setup()
    let attempts = 0

    server.use(
      http.get('*/api/v1/auth/me', () => {
        attempts += 1
        return HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 500,
            title: 'Internal Server Error',
            errorCode: 'ERR_INTERNAL',
            detail: 'An unexpected error occurred. Quote requestId when contacting support.',
            instance: '/api/v1/auth/me',
            requestId: 'req_me_500',
          }),
          { status: 500, headers: { 'Content-Type': 'application/problem+json' } },
        )
      }),
    )

    const { container } = renderGuardedRoutes(APP_PATHS.dashboard)

    expect(
      await screen.findByRole('heading', { name: /unable to verify session/iu }),
    ).toBeInTheDocument()
    expect(screen.getByText('ERR_INTERNAL · req_me_500')).toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()

    server.use(createAuthenticatedMeHandler(SEEDED_USERS.alice))
    await user.click(screen.getByRole('button', { name: /retry session check/iu }))

    expect(await screen.findByRole('heading', { name: 'Customer Dashboard' })).toBeInTheDocument()
    expect(attempts).toBe(1)
  })

  it('does not query GET /auth/me when RoleGate receives an explicit role prop', () => {
    let authMeCalled = false
    server.use(
      http.get('*/api/v1/auth/me', () => {
        authMeCalled = true
        return HttpResponse.json({}, { status: 500 })
      }),
    )

    renderWithProviders(
      <RoleGate allowed={[ROLES.BANK_STAFF]} role={ROLES.BANK_STAFF}>
        <button type="button">Staff Action</button>
      </RoleGate>,
    )

    expect(screen.getByRole('button', { name: 'Staff Action' })).toBeInTheDocument()
    expect(authMeCalled).toBe(false)
  })
})
