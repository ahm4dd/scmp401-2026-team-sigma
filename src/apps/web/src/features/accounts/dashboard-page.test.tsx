import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import { SEEDED_USERS, createProblemDetails } from '@/testing/fixtures/auth.fixtures.js'
import {
  SEEDED_ACCOUNTS,
  createAccountListResponse,
  createDepositResponse,
  createWithdrawalResponse,
} from '@/testing/fixtures/banking.fixtures.js'
import {
  createMyAccountsHandler,
  createTransactionHistoryHandler,
  defaultAccountsHandlers,
} from '@/testing/msw/handlers/accounts.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { DashboardPage } from './dashboard-page.js'

import type { components } from '@workspace/api-types'

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

function renderDashboard() {
  return renderWithProviders(
    <Routes>
      <Route path={APP_PATHS.dashboard} element={<DashboardPage />} />
      <Route path={APP_PATHS.transfers} element={<h1>Transfers Route</h1>} />
      <Route path={APP_PATHS.accountDetail} element={<h1>Account Detail Route</h1>} />
      <Route path={APP_PATHS.transferReceipt} element={<h1>Transfer Receipt Route</h1>} />
      <Route path={APP_PATHS.paymentReceipt} element={<h1>Payment Receipt Route</h1>} />
    </Routes>,
    { initialEntries: [APP_PATHS.dashboard] },
  )
}

describe('dashboard page (UR-2, UR-3, SR-2.1, SR-3.1, SR-3.2)', () => {
  it('renders Alice SIGMA-000001 balances, RollingMoney label, filter pills, and zero axe violations', async () => {
    const user = userEvent.setup()
    server.use(createAuthenticatedMeHandler(SEEDED_USERS.alice), ...defaultAccountsHandlers)

    const { container } = renderDashboard()

    expect(await screen.findByText('SIGMA-000001')).toBeInTheDocument()
    expect(screen.getAllByText('$1,250.00').length).toBeGreaterThanOrEqual(2)
    expect(
      screen.getByText(/overdraft limit: \$500\.00 · available: \$1,750\.00/iu),
    ).toBeInTheDocument()
    expect(screen.getByText(/low risk · \$500\.00 overdraft available/iu)).toBeInTheDocument()

    // Prototype fake high-risk toggle must not exist
    expect(screen.queryByText(/click to restore low risk/iu)).not.toBeInTheDocument()

    // Filter activity by Deposits pill
    await user.click(screen.getByRole('tab', { name: 'Deposits' }))
    expect(await screen.findByText('OPENING_BALANCE')).toBeInTheDocument()
    expect(screen.queryByText('Invoice settlement #42')).not.toBeInTheDocument()

    // Surface 422 ERR_INVALID_DATE_RANGE on inverted dates
    server.use(
      http.get('*/api/v1/transactions/history', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 422,
            title: 'Unprocessable Entity',
            errorCode: 'ERR_INVALID_DATE_RANGE',
            detail: 'Report start date must be earlier than or equal to end date.',
            instance: '/api/v1/transactions/history',
            requestId: 'req_hist_date_422',
          }),
          { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    const fromInput = screen.getByLabelText('From date (UTC)')
    await user.type(fromInput, '2026-12-20')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('ERR_INVALID_DATE_RANGE · req_hist_date_422')

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('renders Bob SAVINGS available balance ($400.00), enables Withdraw on Savings, and shows active recovery cooldown', async () => {
    const cooldownExpiry = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString()
    server.use(
      createAuthenticatedMeHandler({
        ...SEEDED_USERS.bob,
        recoveryCooldownUntil: cooldownExpiry,
      }),
      createMyAccountsHandler([SEEDED_ACCOUNTS.bobSavings]),
      createTransactionHistoryHandler([]),
    )

    const { container } = renderDashboard()

    expect(await screen.findByText('SIGMA-000002')).toBeInTheDocument()
    expect(screen.getAllByText('$500.00').length).toBeGreaterThanOrEqual(2)
    expect(
      screen.getByText(/2\.50% apy · min floor: \$100\.00 · available: \$400\.00/iu),
    ).toBeInTheDocument()
    expect(screen.getByText(/high risk · \$0\.00 overdraft · savings only/iu)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/recovery cooldown active/iu)

    // Withdraw MUST be enabled on active Savings accounts (SR-3.1)
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeEnabled()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('validates Savings >= $100 opening deposit and surfaces 422 ERR_RISK_THRESHOLD_EXCEEDED in OpenAccountDialog', async () => {
    const user = userEvent.setup()
    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.bob),
      createMyAccountsHandler([SEEDED_ACCOUNTS.bobSavings]),
      createTransactionHistoryHandler([]),
      http.post('*/api/v1/accounts', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 422,
            title: 'Unprocessable Entity',
            errorCode: 'ERR_RISK_THRESHOLD_EXCEEDED',
            detail: 'Trust tier is not eligible for a Current Account with overdraft privileges.',
            instance: '/api/v1/accounts',
            requestId: 'req_open_risk_422',
          }),
          { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    const { container } = renderDashboard()
    expect(await screen.findByText('SIGMA-000002')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /open new account/iu }))
    expect(await screen.findByRole('heading', { name: /open a new account/iu })).toBeInTheDocument()

    // Select Savings and enter $50.00 -> blocked client-side by >= $100.00 Savings rule
    await user.click(screen.getByRole('radio', { name: /savings account/iu }))
    const depositInput = screen.getByRole('textbox', { name: /opening deposit/iu })
    await user.type(depositInput, '50.00')
    await user.click(screen.getByRole('button', { name: /^open account$/iu }))
    expect(
      await screen.findByText(
        /savings account requires an opening deposit of at least \$100\.00/iu,
      ),
    ).toBeInTheDocument()

    // Switch to Current -> server rejects high-risk tier with 422 ERR_RISK_THRESHOLD_EXCEEDED
    await user.click(screen.getByRole('radio', { name: /current account/iu }))
    await user.clear(depositInput)
    await user.click(screen.getByRole('button', { name: /^open account$/iu }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('ERR_RISK_THRESHOLD_EXCEEDED · req_open_risk_422')

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('sends X-Idempotency-Key on deposit, keeps button disabled while pending, and makes zero optimistic balance updates before 201', async () => {
    const user = userEvent.setup()
    let currentBalance = '1250.0000'
    let currentAvailable = '1750.0000'
    const capturedKeys: (string | null)[] = []
    const depositGate: { release?: () => void } = {}

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      http.get('*/api/v1/accounts/me', () =>
        HttpResponse.json<components['schemas']['AccountListResponse']>(
          createAccountListResponse([
            {
              ...SEEDED_ACCOUNTS.aliceCurrent,
              balance: currentBalance,
              availableBalance: currentAvailable,
            },
          ]),
          { status: 200 },
        ),
      ),
      createTransactionHistoryHandler(),
      http.post(
        '*/api/v1/accounts/:accountId/deposits',
        ({ request }) => {
          capturedKeys.push(request.headers.get('X-Idempotency-Key'))
          return HttpResponse.json<components['schemas']['ProblemDetails']>(
            createProblemDetails({
              status: 409,
              title: 'Conflict',
              errorCode: 'ERR_CONCURRENT_TX_CONFLICT',
              detail:
                'Transaction conflicted with a concurrent update. Retry with the same idempotency key.',
              instance: `/api/v1/accounts/${SEEDED_ACCOUNTS.aliceCurrent.accountId}/deposits`,
              requestId: 'req_dep_409',
            }),
            { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
          )
        },
        { once: true },
      ),
      http.post('*/api/v1/accounts/:accountId/deposits', async ({ request }) => {
        capturedKeys.push(request.headers.get('X-Idempotency-Key'))

        await new Promise<void>((resolve) => {
          depositGate.release = resolve
        })

        currentBalance = '1500.0000'
        currentAvailable = '2000.0000'
        return HttpResponse.json<components['schemas']['DepositResponse']>(
          createDepositResponse({ amount: '250.0000', balanceAfter: '1500.0000' }),
          { status: 201 },
        )
      }),
    )

    const { container } = renderDashboard()
    expect(await screen.findByText('SIGMA-000001')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Deposit' }))
    expect(await screen.findByRole('heading', { name: /deposit funds/iu })).toBeInTheDocument()

    const amountInput = screen.getByLabelText(/amount \(usd\)/iu)
    await user.type(amountInput, '250.00')
    await user.click(screen.getByRole('button', { name: /confirm deposit/iu }))

    // First attempt returns 409 conflict
    const conflictAlert = await screen.findByRole('alert')
    expect(conflictAlert).toHaveTextContent('ERR_CONCURRENT_TX_CONFLICT · req_dep_409')
    expect(capturedKeys[0]).toMatch(UUID_V4_PATTERN)

    // Retry without editing inputs -> MUST reuse exact same X-Idempotency-Key
    await user.click(screen.getByRole('button', { name: /confirm deposit/iu }))

    await waitFor(() => {
      expect(capturedKeys).toHaveLength(2)
    })
    expect(capturedKeys[1]).toBe(capturedKeys[0])

    // Submit button must be disabled while pending and balance must NOT optimistically change
    expect(screen.getByRole('button', { name: /depositing/iu })).toBeDisabled()
    expect(screen.getAllByText('$1,250.00').length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByText('$1,500.00')).not.toBeInTheDocument()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()

    // Release 201 response -> server invalidates and balance rolls to $1,500.00
    depositGate.release?.()

    await waitFor(() => {
      expect(screen.getAllByText('$1,500.00').length).toBeGreaterThanOrEqual(2)
    })
  })

  it('sends X-Idempotency-Key on withdrawal and settles cleanly after 201', async () => {
    const user = userEvent.setup()
    let capturedKey: string | null = null

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      http.post('*/api/v1/accounts/:accountId/withdrawals', ({ request }) => {
        capturedKey = request.headers.get('X-Idempotency-Key')
        return HttpResponse.json<components['schemas']['WithdrawalResponse']>(
          createWithdrawalResponse({ amount: '100.0000', balanceAfter: '1150.0000' }),
          { status: 201 },
        )
      }),
      ...defaultAccountsHandlers,
    )

    renderDashboard()
    expect(await screen.findByText('SIGMA-000001')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Withdraw' }))
    expect(await screen.findByRole('heading', { name: /withdraw funds/iu })).toBeInTheDocument()

    await user.type(screen.getByLabelText(/amount \(usd\)/iu), '100.00')
    await user.click(screen.getByRole('button', { name: /confirm withdrawal/iu }))

    await waitFor(() => {
      expect(capturedKey).toMatch(UUID_V4_PATTERN)
    })
  })
})
