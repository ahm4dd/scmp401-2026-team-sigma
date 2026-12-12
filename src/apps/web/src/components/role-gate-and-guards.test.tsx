import { screen } from '@testing-library/react'
import axe from 'axe-core'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import { ForbiddenPage } from '@/features/auth/forbidden-page.js'
import { ROLES } from '@/lib/rbac.js'
import { SEEDED_USERS } from '@/testing/fixtures/auth.fixtures.js'
import {
  createAuthenticatedMeHandler,
  createUnauthenticatedMeHandler,
} from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { RoleGate } from './role-gate.js'
import { ProtectedRoute, RoleRoute } from './route-guards.js'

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
      <Route
        path={APP_PATHS.login}
        element={
          <main>
            <h1>Sign In Route</h1>
          </main>
        }
      />
      <Route path={APP_PATHS.forbidden} element={<ForbiddenPage />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<RoleRoute allowed={[ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR]} />}>
          <Route path={APP_PATHS.adminRiskReport} element={<AdminProtectedHarness />} />
        </Route>
      </Route>
    </Routes>,
    { initialEntries: [initialPath] },
  )
}

describe('role gate and route guards (SR-4.1, ADR 0013)', () => {
  it('blocks CUSTOMER from /admin/* routes and renders 403 Forbidden screen with zero axe violations', async () => {
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.alice))

    const { container } = renderGuardedRoutes(APP_PATHS.adminRiskReport)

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

    const { container } = renderGuardedRoutes(APP_PATHS.adminRiskReport)

    expect(await screen.findByRole('heading', { name: 'Admin Risk Console' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Unfreeze Account' })).not.toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('renders BANK_STAFF-only controls for BANK_STAFF and redirects unauthenticated users to /login', async () => {
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.marcus))

    renderGuardedRoutes(APP_PATHS.adminRiskReport)

    expect(await screen.findByRole('button', { name: 'Unfreeze Account' })).toBeInTheDocument()

    server.use(createUnauthenticatedMeHandler())
    renderGuardedRoutes(APP_PATHS.adminRiskReport)

    expect(await screen.findByRole('heading', { name: 'Sign In Route' })).toBeInTheDocument()
  })
})
