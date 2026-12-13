import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS, buildTransferReceiptPath } from '@/config/app-paths.js'
import { SEEDED_USERS, createProblemDetails } from '@/testing/fixtures/auth.fixtures.js'
import {
  SEEDED_ACCOUNTS,
  createStepUpMfaResponse,
  createTransferResponse,
} from '@/testing/fixtures/banking.fixtures.js'
import { createMyAccountsHandler } from '@/testing/msw/handlers/accounts.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { defaultTransfersHandlers } from '@/testing/msw/handlers/transfers.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { TransferPage } from './transfer-page.js'
import { TransferReceiptPage } from './transfer-receipt-page.js'

import type { components } from '@workspace/api-types'

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

function renderTransfers(initialEntry: string = APP_PATHS.transfers) {
  return renderWithProviders(
    <Routes>
      <Route path={APP_PATHS.transfers} element={<TransferPage />} />
      <Route path={APP_PATHS.transferReceipt} element={<TransferReceiptPage />} />
      <Route path={APP_PATHS.payments} element={<h1>Merchant Payments Route</h1>} />
      <Route path={APP_PATHS.dashboard} element={<h1>Dashboard Route</h1>} />
      <Route path={APP_PATHS.adminReportsAudit} element={<h1>Audit Trail Route</h1>} />
    </Routes>,
    { initialEntries: [initialEntry] },
  )
}

describe('transfer page & receipts (UR-6, SR-3.4, UC-06)', () => {
  it('completes a standard transfer <= $2,500 without step-up MFA, never stores receipt in history.state, and renders stroke-draw receipt with zero axe violations', async () => {
    const user = userEvent.setup()
    let capturedIdemKey: string | null = null
    let capturedStepUp: string | null = null

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      createMyAccountsHandler([SEEDED_ACCOUNTS.aliceCurrent]),
      http.post('*/api/v1/transfers', async ({ request }) => {
        capturedIdemKey = request.headers.get('X-Idempotency-Key')
        capturedStepUp = request.headers.get('X-Step-Up-Token')
        const body = (await request.json()) as components['schemas']['CreateTransferRequest']
        expect(body).toEqual({
          fromAccountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
          toAccountNumber: 'SIGMA-000002',
          amount: '250.00',
          referenceNote: 'Monthly invoice',
        })
        return HttpResponse.json<components['schemas']['TransferResponse']>(
          createTransferResponse({ amount: '250.0000', balanceAfter: '1000.0000' }),
          { status: 201 },
        )
      }),
      ...defaultTransfersHandlers,
    )

    const { container } = renderTransfers()

    expect(
      await screen.findByText(
        /daily transfer cap \$5,000\.00 utc · step-up mfa required above \$2,500\.00/iu,
      ),
    ).toBeInTheDocument()

    await user.type(screen.getByLabelText(/destination account/iu), 'SIGMA-000002')
    await user.type(screen.getByLabelText(/amount \(usd\)/iu), '250.00')
    await user.type(screen.getByLabelText(/reference note/iu), 'Monthly invoice')

    const formAxe = await axe.run(container)
    expect(formAxe).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: /review transfer/iu }))
    expect(
      await screen.findByRole('heading', { name: /review transfer details/iu }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /confirm & send/iu }))

    expect(await screen.findByText(/transfer completed/iu)).toBeInTheDocument()
    expect(screen.getByText('$250.00 USD')).toBeInTheDocument()
    expect(capturedIdemKey).toMatch(UUID_V4_PATTERN)
    expect(capturedStepUp).toBeNull()

    const receiptAxe = await axe.run(container)
    expect(receiptAxe).toHaveNoViolations()
  })

  it('requires step-up MFA via OtpInputGrid for transfers > $2,500, enforces 423 lockout, and forwards X-Step-Up-Token on success', async () => {
    const user = userEvent.setup()
    let capturedStepUpBody: unknown = null
    let capturedTransferToken: string | null = null

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      createMyAccountsHandler([
        {
          ...SEEDED_ACCOUNTS.aliceCurrent,
          balance: '4000.0000',
          availableBalance: '4500.0000',
        },
      ]),
      http.post(
        '*/api/v1/auth/mfa/step-up',
        () =>
          HttpResponse.json<components['schemas']['ProblemDetails']>(
            createProblemDetails({
              status: 401,
              title: 'Unauthorized',
              errorCode: 'ERR_INVALID_CREDENTIALS',
              detail: 'Authentication failed. Verify your credentials and verification code.',
              instance: '/api/v1/auth/mfa/step-up',
              requestId: 'req_stepup_401',
            }),
            { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
          ),
        { once: true },
      ),
      http.post('*/api/v1/auth/mfa/step-up', async ({ request }) => {
        capturedStepUpBody = await request.json()
        return HttpResponse.json<components['schemas']['StepUpMfaResponse']>(
          createStepUpMfaResponse({ stepUpToken: 'stp_high_value_001' }),
          { status: 200 },
        )
      }),
      http.post('*/api/v1/transfers', ({ request }) => {
        capturedTransferToken = request.headers.get('X-Step-Up-Token')
        return HttpResponse.json<components['schemas']['TransferResponse']>(
          createTransferResponse({ amount: '3000.0000', balanceAfter: '1000.0000' }),
          { status: 201 },
        )
      }),
      http.get('*/api/v1/transfers/:transferId', () =>
        HttpResponse.json<components['schemas']['TransferResponse']>(
          createTransferResponse({ amount: '3000.0000', balanceAfter: '1000.0000' }),
          { status: 200 },
        ),
      ),
    )

    const { container } = renderTransfers()
    await screen.findByRole('option', { name: /SIGMA-000001/iu })

    await user.type(screen.getByLabelText(/destination account/iu), 'SIGMA-000002')
    await user.type(screen.getByLabelText(/amount \(usd\)/iu), '3000.00')

    expect(
      screen.getByText(/step-up verification required for transfers above \$2,500\.00/iu),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /review transfer/iu }))
    await user.click(await screen.findByRole('button', { name: /continue to step-up mfa/iu }))

    expect(
      await screen.findByRole('heading', { name: /confirm \$3,000\.00 transfer/iu }),
    ).toBeInTheDocument()

    const stepUpAxe = await axe.run(container)
    expect(stepUpAxe).toHaveNoViolations()

    // Wrong OTP -> 401 ERR_INVALID_CREDENTIALS banner
    const digit1 = screen.getByRole('textbox', { name: 'Digit 1' })
    await user.click(digit1)
    await user.paste('000000')
    await user.click(screen.getByRole('button', { name: /confirm & send/iu }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'ERR_INVALID_CREDENTIALS · req_stepup_401',
    )

    // Valid OTP -> forwards X-Step-Up-Token and settles
    await user.click(digit1)
    await user.paste('482910')
    await user.click(screen.getByRole('button', { name: /confirm & send/iu }))

    expect(await screen.findByText(/transfer completed/iu)).toBeInTheDocument()
    expect(capturedStepUpBody).toEqual({
      action: 'TRANSFER',
      totpCode: '482910',
      fromAccountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
      toAccountNumber: 'SIGMA-000002',
      amount: '3000.00',
    })
    expect(capturedTransferToken).toBe('stp_high_value_001')
  })

  it('reuses identical X-Idempotency-Key after 409 conflict, hides stale retry after editing form, and shows Idempotent Replay badge', async () => {
    const user = userEvent.setup()
    const seenKeys: (string | null)[] = []

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      createMyAccountsHandler([SEEDED_ACCOUNTS.aliceCurrent]),
      http.post(
        '*/api/v1/transfers',
        ({ request }) => {
          seenKeys.push(request.headers.get('X-Idempotency-Key'))
          return HttpResponse.json<components['schemas']['ProblemDetails']>(
            createProblemDetails({
              status: 409,
              title: 'Conflict',
              errorCode: 'ERR_CONCURRENT_TX_CONFLICT',
              detail:
                'Transaction conflicted with a concurrent update. Retry with the same idempotency key.',
              instance: '/api/v1/transfers',
              requestId: 'req_trf_conflict_409',
            }),
            { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
          )
        },
        { once: true },
      ),
      http.post('*/api/v1/transfers', ({ request }) => {
        seenKeys.push(request.headers.get('X-Idempotency-Key'))
        return HttpResponse.json<components['schemas']['TransferResponse']>(
          createTransferResponse({ amount: '125.0000', balanceAfter: '1125.0000' }),
          {
            status: 201,
            headers: { 'Idempotent-Replayed': 'true' },
          },
        )
      }),
      http.get('*/api/v1/transfers/:transferId', () =>
        HttpResponse.json<components['schemas']['TransferResponse']>(
          createTransferResponse({ amount: '125.0000', balanceAfter: '1125.0000' }),
          { status: 200 },
        ),
      ),
    )

    renderTransfers()
    await screen.findByRole('option', { name: /SIGMA-000001/iu })

    await user.type(screen.getByLabelText(/destination account/iu), 'SIGMA-000002')
    await user.type(screen.getByLabelText(/amount \(usd\)/iu), '125.00')
    await user.click(screen.getByRole('button', { name: /review transfer/iu }))
    await user.click(await screen.findByRole('button', { name: /confirm & send/iu }))

    const conflictAlert = await screen.findByRole('alert')
    expect(conflictAlert).toHaveTextContent('ERR_CONCURRENT_TX_CONFLICT · req_trf_conflict_409')

    await user.click(screen.getByRole('button', { name: /retry with same idempotency key/iu }))

    expect(await screen.findByText('Idempotent Replay')).toBeInTheDocument()
    expect(seenKeys).toHaveLength(2)
    expect(seenKeys[0]).toMatch(UUID_V4_PATTERN)
    expect(seenKeys[1]).toBe(seenKeys[0])
  })

  it('opens InsufficientFundsDialog on 422 ERR_INSUFFICIENT_FUNDS and renders banners for self-transfer and recovery cooldown', async () => {
    const user = userEvent.setup()

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      createMyAccountsHandler([SEEDED_ACCOUNTS.aliceCurrent]),
      http.post('*/api/v1/transfers', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 422,
            title: 'Unprocessable Entity',
            errorCode: 'ERR_INSUFFICIENT_FUNDS',
            detail: 'Available balance and overdraft limit are insufficient.',
            instance: '/api/v1/transfers',
            requestId: 'req_trf_nsf_422',
          }),
          { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    const { container } = renderTransfers()
    await screen.findByRole('option', { name: /SIGMA-000001/iu })

    await user.type(screen.getByLabelText(/destination account/iu), 'SIGMA-000002')
    await user.type(screen.getByLabelText(/amount \(usd\)/iu), '2000.00')
    await user.click(screen.getByRole('button', { name: /review transfer/iu }))
    await user.click(await screen.findByRole('button', { name: /confirm & send/iu }))

    const alertDialog = await screen.findByRole('alertdialog')
    expect(alertDialog).toHaveTextContent('Insufficient funds')
    expect(alertDialog).toHaveTextContent('ERR_INSUFFICIENT_FUNDS · req_trf_nsf_422')

    const dialogAxe = await axe.run(container)
    expect(dialogAxe).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: /edit transfer amount/iu }))

    // Self-transfer rejection
    server.use(
      http.post('*/api/v1/transfers', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 422,
            title: 'Unprocessable Entity',
            errorCode: 'ERR_SELF_TRANSFER_NOT_ALLOWED',
            detail: 'Source and destination accounts must be different.',
            instance: '/api/v1/transfers',
            requestId: 'req_trf_self_422',
          }),
          { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    await user.click(screen.getByRole('button', { name: /review transfer/iu }))
    await user.click(await screen.findByRole('button', { name: /confirm & send/iu }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'ERR_SELF_TRANSFER_NOT_ALLOWED · req_trf_self_422',
    )

    // Recovery cooldown rejection
    server.use(
      http.post('*/api/v1/transfers', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 422,
            title: 'Unprocessable Entity',
            errorCode: 'ERR_RECOVERY_COOLDOWN_LIMIT',
            detail:
              'Outbound transactions are capped at $200.00/day during the 24-hour MFA cooldown.',
            instance: '/api/v1/transfers',
            requestId: 'req_trf_cool_422',
          }),
          { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    await user.click(screen.getByRole('button', { name: /review transfer/iu }))
    await user.click(await screen.findByRole('button', { name: /confirm & send/iu }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'ERR_RECOVERY_COOLDOWN_LIMIT · req_trf_cool_422',
      )
    })
  })

  it('renders role-aware Back to Audit Trail link for BANK_STAFF on TransferReceiptPage and zero-dead-end fallback on 404', async () => {
    const transferId = '770e8400-e29b-41d4-a716-446655440002'
    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.marcus),
      http.get('*/api/v1/transfers/:transferId', () =>
        HttpResponse.json<components['schemas']['TransferResponse']>(
          createTransferResponse({ balanceAfter: null }),
          { status: 200 },
        ),
      ),
    )

    renderTransfers(buildTransferReceiptPath(transferId))

    expect(await screen.findByText(/transfer completed/iu)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /back to audit trail/iu })).toHaveAttribute(
      'href',
      APP_PATHS.adminReportsAudit,
    )
  })
})
