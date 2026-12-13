import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import {
  SAMPLE_ENTRY_HASH_1,
  SAMPLE_EXPORT_SHA256,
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
  it('supports cursor pagination, hash-chain proof inspection, and requestId copy with status announcement', async () => {
    const user = userEvent.setup()
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.elena), ...defaultAdminHandlers)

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

    // Keyboard-focusable audit table region
    expect(
      await screen.findByRole('region', { name: /security audit log table/iu }),
    ).toHaveAttribute('tabindex', '0')

    // Summary KPI strip & page 1 records
    expect(screen.getByText('148')).toBeInTheDocument()
    expect(screen.getByText('account.frozen')).toBeInTheDocument()
    expect(screen.getByText('aml.flagged')).toBeInTheDocument()
    expect(screen.getByText('$10,500.00')).toBeInTheDocument()

    // Request ID copy feedback + live status announcement
    const copyButton = screen.getByRole('button', {
      name: /copy request id req_audit_freeze_001/iu,
    })
    await user.click(copyButton)
    expect(
      screen.getByRole('button', { name: /copied request id req_audit_freeze_001/iu }),
    ).toBeInTheDocument()
    expect(screen.getByText(/copied request id req_audit_freeze_001/iu)).toBeInTheDocument()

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

    const auditAxe = await axe.run(container)
    expect(auditAxe).toHaveNoViolations()
  })

  it('filters by action, AML Only, and outcome, and verifies signed CSV export SHA-256', async () => {
    const user = userEvent.setup()
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.elena), ...defaultAdminHandlers)

    renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.adminReportsAudit} element={<AuditLogPage />} />
      </Routes>,
      { initialEntries: [APP_PATHS.adminReportsAudit] },
    )

    expect(await screen.findByText('account.frozen')).toBeInTheDocument()

    // Filter by explicit Action submission (no per-keystroke query storm)
    await user.type(screen.getByLabelText(/^action$/iu), 'account.frozen')
    await user.click(screen.getByRole('button', { name: /filter action/iu }))
    await waitFor(() => {
      expect(screen.queryByText('aml.flagged')).toBeNull()
    })
    expect(screen.getByText('account.frozen')).toBeInTheDocument()

    await user.clear(screen.getByLabelText(/^action$/iu))
    expect(await screen.findByText('aml.flagged')).toBeInTheDocument()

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

    // Export CSV with real Web Crypto SHA-256 verification
    await user.click(screen.getByRole('tab', { name: 'All' }))
    await user.click(screen.getByRole('button', { name: /export csv/iu }))
    expect(
      await screen.findByText(new RegExp(SAMPLE_EXPORT_SHA256.auditCsv, 'u')),
    ).toBeInTheDocument()
  })

  it('switches to Cross-Account Ledger Feed, validates Account UUID filter client-side, and links to transfer receipts', async () => {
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

    await user.click(await screen.findByRole('tab', { name: /cross-account ledger feed/iu }))
    expect(await screen.findByText('Invoice settlement #42')).toBeInTheDocument()
    expect(screen.getByText('INV-2026-12-88412')).toBeInTheDocument()
    expect(
      screen.getByRole('region', { name: /cross-account ledger transactions table/iu }),
    ).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('link', { name: /view receipt/iu })).toHaveAttribute(
      'href',
      '/receipts/transfer/770e8400-e29b-41d4-a716-446655440002',
    )

    // Invalid UUID in ledger Account UUID filter is caught client-side before sending a request
    await user.type(screen.getByLabelText(/account uuid/iu), 'not-a-uuid')
    await user.click(screen.getByRole('button', { name: /filter uuid/iu }))
    expect(screen.getByRole('alert')).toHaveTextContent(/valid account uuid v4/iu)
    await user.clear(screen.getByLabelText(/account uuid/iu))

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
