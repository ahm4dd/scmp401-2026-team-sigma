import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import {
  SAMPLE_EXPORT_SHA256_CSV,
  SAMPLE_EXPORT_SHA256_PDF,
} from '@/testing/fixtures/admin.fixtures.js'
import { SEEDED_USERS } from '@/testing/fixtures/auth.fixtures.js'
import { defaultAdminHandlers } from '@/testing/msw/handlers/admin.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { FinancialSummaryPage } from './components/financial-summary-page.js'
import { RiskExposurePage } from './components/risk-exposure-page.js'

describe('risk exposure and financial summary reports (SR-2.4, SR-4.2, SR-4.3)', () => {
  it('renders EL/NRP portfolio, cohorts, flagged profiles, tier/negativeNrpOnly filters, and signed CSV/PDF SHA-256 exports', async () => {
    const user = userEvent.setup()
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.elena), ...defaultAdminHandlers)

    const { container } = renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.adminReportsRisk} element={<RiskExposurePage />} />
      </Routes>,
      { initialEntries: [APP_PATHS.adminReportsRisk] },
    )

    expect(
      await screen.findByRole('heading', { name: /risk & el \/ nrp exposure/iu }),
    ).toBeInTheDocument()
    expect(await screen.findByText('$14,250.00')).toBeInTheDocument()
    expect(screen.getByText('$1,875.50')).toBeInTheDocument()
    expect(screen.getByText('$4,544.50')).toBeInTheDocument()
    expect(screen.getByText('Billing Cycle · 2026-12')).toBeInTheDocument()

    // Cohort PD/LGD rates & Flagged profile score breakdown
    expect(screen.getByText('2.00% / 75.00%')).toBeInTheDocument()
    expect(screen.getByText('T = 42 / 100')).toBeInTheDocument()
    expect(screen.getByText('T = 24 / 100')).toBeInTheDocument()

    // Filter by CRITICAL tier pill
    await user.click(screen.getByRole('tab', { name: 'CRITICAL' }))
    await waitFor(() => {
      expect(screen.queryByText('T = 42 / 100')).toBeNull()
    })
    expect(screen.getByText('T = 24 / 100')).toBeInTheDocument()

    // Toggle negativeNrpOnly filter
    await user.click(screen.getByRole('tab', { name: 'ALL' }))
    await user.click(screen.getByLabelText(/negative nrp only/iu))
    await waitFor(() => {
      expect(screen.queryByText('2.00% / 75.00%')).toBeNull()
    })

    // Signed CSV & PDF exports expose X-Content-SHA256 verification status card
    await user.click(screen.getByRole('button', { name: /export csv/iu }))
    expect(await screen.findByText(new RegExp(SAMPLE_EXPORT_SHA256_CSV, 'u'))).toBeInTheDocument()
    expect(screen.getByText(/risk-exposure-2026-12\.csv/u)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /export pdf/iu }))
    expect(await screen.findByText(new RegExp(SAMPLE_EXPORT_SHA256_PDF, 'u'))).toBeInTheDocument()
    expect(screen.getByText(/risk-exposure-2026-12\.pdf/u)).toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('renders financial summary metrics, signed exports, and handles 422 ERR_INVALID_DATE_RANGE', async () => {
    const user = userEvent.setup()
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.marcus), ...defaultAdminHandlers)

    const { container } = renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.adminReportsFinance} element={<FinancialSummaryPage />} />
      </Routes>,
      { initialEntries: [APP_PATHS.adminReportsFinance] },
    )

    expect(
      await screen.findByRole('heading', { name: /financial activity summary/iu }),
    ).toBeInTheDocument()
    expect(await screen.findByText('$48,250.00')).toBeInTheDocument()
    expect(screen.getByText('$12,400.00')).toBeInTheDocument()
    expect(screen.getByText('$19,800.00')).toBeInTheDocument()
    expect(screen.getByText('$6,150.00')).toBeInTheDocument()
    expect(screen.getByText('$125.50')).toBeInTheDocument()
    expect(screen.getByText('$940.00')).toBeInTheDocument()

    // CSV export verifies X-Content-SHA256
    await user.click(screen.getByRole('button', { name: /export csv/iu }))
    expect(await screen.findByText(new RegExp(SAMPLE_EXPORT_SHA256_CSV, 'u'))).toBeInTheDocument()

    // Trigger 422 ERR_INVALID_DATE_RANGE (from > to)
    const fromInput = screen.getByLabelText(/from \(utc\)/iu)
    const toInput = screen.getByLabelText(/to \(utc\)/iu)
    await user.clear(fromInput)
    await user.type(fromInput, '2026-12-20')
    await user.clear(toInput)
    await user.type(toInput, '2026-12-01')
    await user.click(screen.getByRole('button', { name: /apply range/iu }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/ERR_INVALID_DATE_RANGE/u)
    expect(screen.getByRole('alert')).toHaveTextContent(/req_fin_invalid_range_01/u)

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
