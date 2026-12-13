import { screen } from '@testing-library/react'
import axe from 'axe-core'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { AppLayout } from '@/app/layout.js'
import { ProtectedRoute, RoleRoute } from '@/components/route-guards.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { ROLES } from '@/lib/rbac.js'
import { SEEDED_USERS } from '@/testing/fixtures/auth.fixtures.js'
import { SEEDED_ACCOUNTS } from '@/testing/fixtures/banking.fixtures.js'
import { createAccountDetailHandler } from '@/testing/msw/handlers/accounts.js'
import { defaultAdminHandlers } from '@/testing/msw/handlers/admin.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { AccountGovernancePage } from './components/account-governance-page.js'
import { AuditLogPage } from './components/audit-log-page.js'
import { FinancialSummaryPage } from './components/financial-summary-page.js'
import { RiskExposurePage } from './components/risk-exposure-page.js'

function ForbiddenStub() {
  return (
    <main>
      <h1>Access not permitted</h1>
      <p>ERR_FORBIDDEN_ROLE</p>
    </main>
  )
}

function renderAdminApp(initialPath: string) {
  return renderWithProviders(
    <Routes>
      <Route element={<ProtectedRoute />}>
        <Route path={APP_PATHS.forbidden} element={<ForbiddenStub />} />
        <Route element={<AppLayout />}>
          <Route
            path={APP_PATHS.dashboard}
            element={
              <div>
                <h1>Customer Overview</h1>
              </div>
            }
          />
          <Route element={<RoleRoute allowed={[ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR]} />}>
            <Route path={APP_PATHS.adminReportsRisk} element={<RiskExposurePage />} />
            <Route path={APP_PATHS.adminReportsFinance} element={<FinancialSummaryPage />} />
            <Route path={APP_PATHS.adminReportsAudit} element={<AuditLogPage />} />
            <Route path={APP_PATHS.adminAccounts} element={<AccountGovernancePage />} />
          </Route>
        </Route>
      </Route>
    </Routes>,
    { initialEntries: [initialPath] },
  )
}

describe('admin console RBAC and ADR 0013 separation of duties (SR-4.1, SR-4.4)', () => {
  it('hides all admin navigation from CUSTOMER and redirects every /admin/* route to /forbidden', async () => {
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.alice), ...defaultAdminHandlers)

    const { container, unmount } = renderAdminApp(APP_PATHS.dashboard)

    expect(await screen.findByText('Alice Carter')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /risk & exposure/iu })).toBeNull()
    expect(screen.queryByRole('link', { name: /financial summary/iu })).toBeNull()
    expect(screen.queryByRole('link', { name: /audit trail/iu })).toBeNull()
    expect(screen.queryByRole('link', { name: /account governance/iu })).toBeNull()

    const dashboardAxe = await axe.run(container)
    expect(dashboardAxe).toHaveNoViolations()
    unmount()

    const blockedPaths = [
      APP_PATHS.adminReportsRisk,
      APP_PATHS.adminReportsFinance,
      APP_PATHS.adminReportsAudit,
      APP_PATHS.adminAccounts,
    ]

    for (const blockedPath of blockedPaths) {
      const routeRender = renderAdminApp(blockedPath)
      expect(
        await screen.findByRole('heading', { name: /access not permitted/iu }),
      ).toBeInTheDocument()
      expect(screen.getByText('ERR_FORBIDDEN_ROLE')).toBeInTheDocument()
      routeRender.unmount()
    }
  })

  it('allows ADMIN_AUDITOR to view reports, freeze, unlock, and issue KYC reference, while NEVER showing Unfreeze or Staff-Assisted Account Opening', async () => {
    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.elena),
      ...defaultAdminHandlers,
      createAccountDetailHandler(SEEDED_ACCOUNTS.aliceCurrent),
    )

    // 1. Risk report accessible for ADMIN_AUDITOR
    const riskView = renderAdminApp(APP_PATHS.adminReportsRisk)
    expect(
      await screen.findByRole('heading', { name: /risk & el \/ nrp exposure/iu }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/switch to staff/iu)).toBeNull()
    expect(screen.queryByText(/customer portal/iu)).toBeNull()
    const riskAxe = await axe.run(riskView.container)
    expect(riskAxe).toHaveNoViolations()
    riskView.unmount()

    // 2. Active account governance: ADMIN_AUDITOR sees Freeze + Early Unlock + KYC Reference + page-level ADR 0013 notice, NEVER Staff-Assisted Opening
    const activeGovView = renderAdminApp(
      `${APP_PATHS.adminAccounts}?accountId=${SEEDED_ACCOUNTS.aliceCurrent.accountId}`,
    )
    expect(await screen.findByRole('button', { name: /freeze account/iu })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /authorize early unlock/iu })).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /issue kyc recovery reference/iu }),
    ).toBeInTheDocument()
    expect(screen.getByText(/adr 0013 separation of duties:/iu)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /unfreeze/iu })).toBeNull()
    expect(screen.queryByRole('button', { name: /open customer account/iu })).toBeNull()
    const activeAxe = await axe.run(activeGovView.container)
    expect(activeAxe).toHaveNoViolations()
    activeGovView.unmount()

    // 3. Frozen account governance: ADMIN_AUDITOR NEVER sees Unfreeze and sees ADR 0013 notice
    server.use(
      createAccountDetailHandler({
        ...SEEDED_ACCOUNTS.aliceCurrent,
        accountStatus: 'FROZEN',
        version: 3,
      }),
    )

    const frozenGovView = renderAdminApp(
      `${APP_PATHS.adminAccounts}?accountId=${SEEDED_ACCOUNTS.aliceCurrent.accountId}`,
    )
    expect(
      await screen.findByText(/adr 0013: unfreeze requires bank_staff compliance clearance/iu),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /unfreeze/iu })).toBeNull()
    expect(screen.queryByRole('button', { name: /open customer account/iu })).toBeNull()
    const frozenAxe = await axe.run(frozenGovView.container)
    expect(frozenAxe).toHaveNoViolations()
    frozenGovView.unmount()
  })

  it('allows BANK_STAFF to see Freeze on ACTIVE accounts, Unfreeze on FROZEN accounts, and Staff-Assisted Account Opening', async () => {
    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.marcus),
      ...defaultAdminHandlers,
      createAccountDetailHandler(SEEDED_ACCOUNTS.aliceCurrent),
    )

    const activeView = renderAdminApp(
      `${APP_PATHS.adminAccounts}?accountId=${SEEDED_ACCOUNTS.aliceCurrent.accountId}`,
    )
    expect(await screen.findByRole('button', { name: /freeze account/iu })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /open customer account/iu })).toBeInTheDocument()
    expect(screen.queryByText(/adr 0013 separation of duties:/iu)).toBeNull()
    activeView.unmount()

    server.use(
      createAccountDetailHandler({
        ...SEEDED_ACCOUNTS.aliceCurrent,
        accountStatus: 'FROZEN',
        version: 3,
      }),
    )

    const frozenView = renderAdminApp(
      `${APP_PATHS.adminAccounts}?accountId=${SEEDED_ACCOUNTS.aliceCurrent.accountId}`,
    )
    expect(await screen.findByRole('button', { name: /unfreeze account/iu })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /open customer account/iu })).toBeInTheDocument()
    const frozenAxe = await axe.run(frozenView.container)
    expect(frozenAxe).toHaveNoViolations()
    frozenView.unmount()
  })
})
