import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import {
  SAMPLE_ENTRY_HASH_1,
  SAMPLE_EXPORT_SHA256_CSV,
  SAMPLE_PREV_HASH,
} from '@/testing/fixtures/admin.fixtures.js'
import { SEEDED_USERS } from '@/testing/fixtures/auth.fixtures.js'
import { createTransactionHistoryHandler } from '@/testing/msw/handlers/accounts.js'
import { defaultAdminHandlers } from '@/testing/msw/handlers/admin.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { AuditLogPage } from './components/audit-log-page.js'

describe('tamper-evident audit log and cross-account ledger console (SR-4.2, DR-4)', () => {
  it('supports cursor pagination, filters, hash-chain proof inspection, requestId copy, CSV/PDF export, and cross-account ledger tab', async () => {
    const user = userEvent.setup()
    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.elena),
      ...defaultAdminHandlers,
      createTransactionHistoryHandler(),
    )

    const { container } = renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.adminReportsAudit} element={<AuditLogPage />} />
      </Routes>,
      { initialEntries: [APP_PATHS.adminReportsAudit] },
    )

    expect(
      await screen.findByRole('heading', { name: /immutable audit trail/iu }),
    ).toBeInTheDocument()
    expect(screen.getByText(/append-only · tamper-evident/iu)).toBeInTheDocument()

    // Summary KPI strip & page 1 records
    expect(await screen.findByText('148')).toBeInTheDocument()
    expect(screen.getByText('account.frozen')).toBeInTheDocument()
    expect(screen.getByText('aml.flagged')).toBeInTheDocument()
    expect(screen.getByText('$10,500.00')).toBeInTheDocument()

    // Request ID copy feedback
    const copyButton = screen.getByRole('button', {
      name: /copy request id req_audit_freeze_001/iu,
    })
    await user.click(copyButton)
    expect(
      screen.getByRole('button', { name: /copied request id req_audit_freeze_001/iu }),
    ).toBeInTheDocument()

    // Expand SHA-256 chain proof
    await user.click(
      screen.getByRole('button', { name: /inspect hash chain proof for account\.frozen/iu }),
    )
    expect(screen.getByText(SAMPLE_PREV_HASH)).toBeInTheDocument()
    expect(screen.getByText(SAMPLE_ENTRY_HASH_1)).toBeInTheDocument()

    // Cursor pagination: Next Page -> page 2 -> Reset to Latest
    await user.click(screen.getByRole('button', { name: /next page/iu }))
    expect(await screen.findByText('auth.account_locked')).toBeInTheDocument()
    expect(screen.getByText('Page 2 · Showing 1 immutable record')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /reset to latest/iu }))
    expect(await screen.findByText('account.frozen')).toBeInTheDocument()

    // Filter by AML Only & outcome Failure
    await user.click(screen.getByLabelText(/aml only/iu))
    await waitFor(() => {
      expect(screen.queryByText('account.frozen')).toBeNull()
    })
    expect(screen.getByText('aml.flagged')).toBeInTheDocument()

    await user.click(screen.getByLabelText(/aml only/iu))
    await user.click(screen.getByRole('tab', { name: 'Failure' }))
    expect(await screen.findByText('auth.account_locked')).toBeInTheDocument()
    expect(screen.queryByText('account.frozen')).toBeNull()

    // Export CSV with SHA-256 receipt
    await user.click(screen.getByRole('tab', { name: 'All' }))
    await user.click(screen.getByRole('button', { name: /export csv/iu }))
    expect(await screen.findByText(new RegExp(SAMPLE_EXPORT_SHA256_CSV, 'u'))).toBeInTheDocument()

    const auditAxe = await axe.run(container)
    expect(auditAxe).toHaveNoViolations()

    // Switch to Cross-Account Ledger Feed tab
    await user.click(screen.getByRole('tab', { name: /cross-account ledger feed/iu }))
    expect(await screen.findByText('Invoice settlement #42')).toBeInTheDocument()
    expect(screen.getByText('INV-2026-12-88412')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /view receipt/iu })).toHaveAttribute(
      'href',
      '/receipts/transfer/770e8400-e29b-41d4-a716-446655440002',
    )

    // Filter ledger by Transfers
    await user.click(screen.getByRole('tab', { name: 'Transfers' }))
    await waitFor(() => {
      expect(screen.queryByText('INV-2026-12-88412')).toBeNull()
    })
    expect(screen.getByText('Invoice settlement #42')).toBeInTheDocument()

    const ledgerAxe = await axe.run(container)
    expect(ledgerAxe).toHaveNoViolations()
  })
})
