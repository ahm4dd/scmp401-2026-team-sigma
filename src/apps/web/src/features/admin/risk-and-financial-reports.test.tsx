import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import { SAMPLE_EXPORT_SHA256 } from '@/testing/fixtures/admin.fixtures.js'
import { SEEDED_USERS } from '@/testing/fixtures/auth.fixtures.js'
import { defaultAdminHandlers } from '@/testing/msw/handlers/admin.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { FinancialSummaryPage } from './components/financial-summary-page.js'
import { RiskExposurePage } from './components/risk-exposure-page.js'

function createTamperedRiskCsvHandler() {
  return http.get('*/api/v1/admin/reports/risk-exposure', ({ request }) => {
    const format = new URL(request.url).searchParams.get('format')
    if (format === 'csv') {
      return new HttpResponse('tampered,csv,content\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="../evil.csv"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256.riskCsv,
          'X-Request-Id': 'req_tampered_csv_01',
        },
      })
    }
    return undefined
  })
}

describe('risk exposure and financial summary reports (SR-2.4, SR-4.2, SR-4.3)', () => {
  it('renders EL/NRP portfolio, cohorts, flagged profiles, Copy userId, and tier/negativeNrpOnly filters', async () => {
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

    // Keyboard-focusable table regions (annotations.md §2.2)
    expect(
      screen.getByRole('region', { name: /trust tier cohort summary table/iu }),
    ).toHaveAttribute('tabindex', '0')
    expect(
      screen.getByRole('region', { name: /flagged customer risk profiles table/iu }),
    ).toHaveAttribute('tabindex', '0')

    // Cohort PD/LGD rates & Flagged profile score breakdown
    expect(screen.getByText('2.00% / 75.00%')).toBeInTheDocument()
    expect(screen.getByText('T = 42 / 100')).toBeInTheDocument()
    expect(screen.getByText('T = 24 / 100')).toBeInTheDocument()

    // Copy userId button announces copy via role="status" (annotations.md §4.1 Screen 13 T7)
    await user.click(
      screen.getByRole('button', {
        name: new RegExp(`copy customer uuid ${SEEDED_USERS.bob.userId}`, 'iu'),
      }),
    )
    expect(
      screen.getByText(new RegExp(`copied customer uuid ${SEEDED_USERS.bob.userId}`, 'iu')),
    ).toBeInTheDocument()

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

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('verifies signed CSV and PDF export bytes against X-Content-SHA256 via Web Crypto', async () => {
    const user = userEvent.setup()
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.elena), ...defaultAdminHandlers)

    renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.adminReportsRisk} element={<RiskExposurePage />} />
      </Routes>,
      { initialEntries: [APP_PATHS.adminReportsRisk] },
    )

    expect(await screen.findByText('$14,250.00')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /export csv/iu }))
    expect(
      await screen.findByText(new RegExp(SAMPLE_EXPORT_SHA256.riskCsv, 'u')),
    ).toBeInTheDocument()
    expect(screen.getByText(/signed csv export verified/iu)).toBeInTheDocument()
    expect(screen.getByText(/risk-exposure-2026-12\.csv/u)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /export pdf/iu }))
    expect(
      await screen.findByText(new RegExp(SAMPLE_EXPORT_SHA256.riskPdf, 'u')),
    ).toBeInTheDocument()
    expect(screen.getByText(/signed pdf export verified/iu)).toBeInTheDocument()
    expect(screen.getByText(/risk-exposure-2026-12\.pdf/u)).toBeInTheDocument()
  })

  it('blocks export download and alerts when server X-Content-SHA256 does not match payload bytes', async () => {
    const user = userEvent.setup()
    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.elena),
      createTamperedRiskCsvHandler(),
      ...defaultAdminHandlers,
    )

    renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.adminReportsRisk} element={<RiskExposurePage />} />
      </Routes>,
      { initialEntries: [APP_PATHS.adminReportsRisk] },
    )

    expect(await screen.findByText('$14,250.00')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /export csv/iu }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(
      /export blocked: downloaded file sha-256 digest does not match/iu,
    )
    expect(alert).toHaveTextContent(/req_tampered_csv_01/u)
    expect(screen.queryByText(/signed csv export verified/iu)).toBeNull()
  })

  it('renders financial summary metrics, verified exports, and 422 ERR_INVALID_DATE_RANGE with Reset Date Range recovery', async () => {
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

    // CSV export verifies X-Content-SHA256 against payload bytes
    await user.click(screen.getByRole('button', { name: /export csv/iu }))
    expect(
      await screen.findByText(new RegExp(SAMPLE_EXPORT_SHA256.financialCsv, 'u')),
    ).toBeInTheDocument()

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

    // Zero-dead-end Reset Date Range recovery restores valid report
    await user.click(screen.getByRole('button', { name: /reset date range/iu }))
    expect(await screen.findByText('$48,250.00')).toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
