import { screen } from '@testing-library/react'
import axe from 'axe-core'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import { SEEDED_USERS } from '@/testing/fixtures/auth.fixtures.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { AppLayout } from './layout.js'

describe('web application shell (RBAC & WCAG)', () => {
  it('renders customer navigation without staff role switchers and zero axe violations', async () => {
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.alice))

    const { container } = renderWithProviders(
      <Routes>
        <Route element={<AppLayout />}>
          <Route
            path={APP_PATHS.dashboard}
            element={
              <div>
                <h1>Customer Overview Ready</h1>
              </div>
            }
          />
        </Route>
      </Routes>,
      { initialEntries: [APP_PATHS.dashboard] },
    )

    expect(await screen.findByText('Alice Carter')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Overview' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Accounts' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Transfers & Payments' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Activity' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /open account/iu })).toBeInTheDocument()
    expect(screen.getByText(/idle timeout/iu)).toBeInTheDocument()

    // Prototype role switcher must NEVER exist in production SPA
    expect(screen.queryByText(/staff compliance view/iu)).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /risk & exposure/iu })).not.toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveTextContent('Customer Overview Ready')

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
})
