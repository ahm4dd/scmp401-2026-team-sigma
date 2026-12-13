import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS, buildPaymentReceiptPath } from '@/config/app-paths.js'
import { SEEDED_USERS, createProblemDetails } from '@/testing/fixtures/auth.fixtures.js'
import {
  SEEDED_ACCOUNTS,
  SEEDED_MERCHANTS,
  createPaymentResponse,
} from '@/testing/fixtures/banking.fixtures.js'
import { createMyAccountsHandler } from '@/testing/msw/handlers/accounts.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { defaultPaymentsHandlers } from '@/testing/msw/handlers/payments.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { PaymentPage } from './payment-page.js'
import { PaymentReceiptPage } from './payment-receipt-page.js'

import type { components } from '@workspace/api-types'

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

function renderPayments(initialEntry: string = APP_PATHS.payments) {
  return renderWithProviders(
    <Routes>
      <Route path={APP_PATHS.payments} element={<PaymentPage />} />
      <Route path={APP_PATHS.paymentReceipt} element={<PaymentReceiptPage />} />
      <Route path={APP_PATHS.transfers} element={<h1>Transfers Route</h1>} />
      <Route path={APP_PATHS.transactions} element={<h1>Transactions Route</h1>} />
      <Route path={APP_PATHS.dashboard} element={<h1>Dashboard Route</h1>} />
    </Routes>,
    { initialEntries: [initialEntry] },
  )
}

describe('payment page & receipts (UR-7, SR-3.5, UC-07)', () => {
  it('loads all 3 seeded merchants, computes exact P + Fee ($101.50), submits strict 4-field body (no gatewayMode), and renders receipt with zero axe violations', async () => {
    const user = userEvent.setup()
    let capturedBody: Record<string, unknown> = {}
    let capturedIdemKey: string | null = null

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      createMyAccountsHandler([SEEDED_ACCOUNTS.aliceCurrent]),
      http.post('*/api/v1/payments', async ({ request }) => {
        capturedIdemKey = request.headers.get('X-Idempotency-Key')
        capturedBody = (await request.json()) as Record<string, unknown>
        return HttpResponse.json<components['schemas']['PaymentResponse']>(
          createPaymentResponse(),
          { status: 201 },
        )
      }),
      ...defaultPaymentsHandlers,
    )

    const { container } = renderPayments()

    // All 3 seeded merchants present
    expect(await screen.findByRole('option', { name: /UTIL-POWER-01/iu })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /TELECOM-FIBER-01/iu })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /UTIL-WATER-01/iu })).toBeInTheDocument()

    // Prototype gatewayMode demo control must NOT exist
    expect(screen.queryByText(/payment gateway mode/iu)).not.toBeInTheDocument()

    // Select Sigma Fiber Telecom ($1.50 fee) + enter $100.00 principal -> exact $101.50 total debit
    await user.selectOptions(
      screen.getByLabelText(/registered merchant/iu),
      SEEDED_MERCHANTS.sigmaFiber.merchantId,
    )
    await user.type(screen.getByLabelText(/invoice reference/iu), 'INV-2026-12-88412')
    await user.type(screen.getByLabelText(/principal amount/iu), '100.00')

    expect(screen.getByText('$101.50 USD')).toBeInTheDocument()

    const formAxe = await axe.run(container)
    expect(formAxe).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: /review payment/iu }))
    expect(
      await screen.findByRole('heading', { name: /review merchant payment/iu }),
    ).toBeInTheDocument()
    expect(screen.getAllByText('$101.50 USD').length).toBeGreaterThanOrEqual(2)

    await user.click(screen.getByRole('button', { name: /confirm & pay/iu }))

    expect(await screen.findByText(/payment completed/iu)).toBeInTheDocument()
    expect(screen.getByText('$101.50 USD')).toBeInTheDocument()
    expect(capturedIdemKey).toMatch(UUID_V4_PATTERN)

    // Assert strict 4-field payload ONLY (no gatewayMode or unknown keys)
    expect(capturedBody).toEqual({
      fromAccountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
      merchantId: SEEDED_MERCHANTS.sigmaFiber.merchantId,
      invoiceReference: 'INV-2026-12-88412',
      amount: '100.00',
    })
    expect(Object.keys(capturedBody).toSorted()).toEqual([
      'amount',
      'fromAccountId',
      'invoiceReference',
      'merchantId',
    ])

    const receiptAxe = await axe.run(container)
    expect(receiptAxe).toHaveNoViolations()
  })

  it('handles 422 DECLINED, 504 TIMEOUT (reconciliation notice with NO immediate retry), and 409 CONFLICT safe idempotent retry', async () => {
    const user = userEvent.setup()
    const seenKeys: (string | null)[] = []

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      createMyAccountsHandler([SEEDED_ACCOUNTS.aliceCurrent]),
      http.post(
        '*/api/v1/payments',
        ({ request }) => {
          seenKeys.push(request.headers.get('X-Idempotency-Key'))
          return HttpResponse.json<components['schemas']['ProblemDetails']>(
            createProblemDetails({
              status: 422,
              title: 'Unprocessable Entity',
              errorCode: 'ERR_PAYMENT_DECLINED',
              detail: 'Payment was declined by the external payment gateway.',
              instance: '/api/v1/payments',
              requestId: 'req_pay_declined_422',
            }),
            { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
          )
        },
        { once: true },
      ),
      http.post(
        '*/api/v1/payments',
        ({ request }) => {
          seenKeys.push(request.headers.get('X-Idempotency-Key'))
          return HttpResponse.json<components['schemas']['ProblemDetails']>(
            createProblemDetails({
              status: 504,
              title: 'Gateway Timeout',
              errorCode: 'ERR_PAYMENT_GATEWAY_TIMEOUT',
              detail:
                'External payment gateway did not respond in time; any pending hold has been released.',
              instance: '/api/v1/payments',
              requestId: 'req_pay_timeout_504',
            }),
            { status: 504, headers: { 'Content-Type': 'application/problem+json' } },
          )
        },
        { once: true },
      ),
      http.post(
        '*/api/v1/payments',
        ({ request }) => {
          seenKeys.push(request.headers.get('X-Idempotency-Key'))
          return HttpResponse.json<components['schemas']['ProblemDetails']>(
            createProblemDetails({
              status: 409,
              title: 'Conflict',
              errorCode: 'ERR_CONCURRENT_TX_CONFLICT',
              detail:
                'Transaction conflicted with a concurrent update. Retry with the same idempotency key.',
              instance: '/api/v1/payments',
              requestId: 'req_pay_conflict_409',
            }),
            { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
          )
        },
        { once: true },
      ),
      http.post('*/api/v1/payments', ({ request }) => {
        seenKeys.push(request.headers.get('X-Idempotency-Key'))
        return HttpResponse.json<components['schemas']['PaymentResponse']>(
          createPaymentResponse(),
          { status: 201 },
        )
      }),
      ...defaultPaymentsHandlers,
    )

    const { container } = renderPayments()
    await screen.findByRole('option', { name: /TELECOM-FIBER-01/iu })

    await user.selectOptions(
      screen.getByLabelText(/registered merchant/iu),
      SEEDED_MERCHANTS.sigmaFiber.merchantId,
    )
    await user.type(screen.getByLabelText(/invoice reference/iu), 'INV-2026-12-88412')
    await user.type(screen.getByLabelText(/principal amount/iu), '100.00')

    // 1. Gateway declined (422 ERR_PAYMENT_DECLINED)
    await user.click(screen.getByRole('button', { name: /review payment/iu }))
    await user.click(await screen.findByRole('button', { name: /confirm & pay/iu }))

    const declinedAlert = await screen.findByRole('alert')
    expect(declinedAlert).toHaveTextContent('ERR_PAYMENT_DECLINED · req_pay_declined_422')
    expect(declinedAlert).toHaveTextContent(/zero balance debit/iu)

    // 2. Gateway timeout (504 ERR_PAYMENT_GATEWAY_TIMEOUT) — MUST NOT offer immediate retry (IA §6)
    await user.click(screen.getByRole('button', { name: /review payment/iu }))
    await user.click(await screen.findByRole('button', { name: /confirm & pay/iu }))

    const timeoutAlert = await screen.findByRole('alert')
    expect(timeoutAlert).toHaveTextContent('ERR_PAYMENT_GATEWAY_TIMEOUT · req_pay_timeout_504')
    expect(timeoutAlert).toHaveTextContent(/do not immediately retry the same invoice/iu)
    expect(
      screen.queryByRole('button', { name: /retry with same idempotency key/iu }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /monitor transaction activity/iu })).toHaveAttribute(
      'href',
      APP_PATHS.transactions,
    )

    const errorAxe = await axe.run(container)
    expect(errorAxe).toHaveNoViolations()

    // 3. Concurrent conflict (409 ERR_CONCURRENT_TX_CONFLICT) -> safe retry reuses identical X-Idempotency-Key
    await user.click(screen.getByRole('button', { name: /review payment/iu }))
    await user.click(await screen.findByRole('button', { name: /confirm & pay/iu }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'ERR_CONCURRENT_TX_CONFLICT · req_pay_conflict_409',
    )
    await user.click(screen.getByRole('button', { name: /retry with same idempotency key/iu }))
    expect(await screen.findByText(/payment completed/iu)).toBeInTheDocument()

    expect(seenKeys).toHaveLength(4)
    expect(seenKeys[0]).toMatch(UUID_V4_PATTERN)
    expect(seenKeys[2]).toBe(seenKeys[0])
    expect(seenKeys[3]).toBe(seenKeys[2])
  })

  it('renders distinct pending settlement visual state on PaymentReceiptPage (never "Payment completed")', async () => {
    const paymentId = '880e8400-e29b-41d4-a716-446655440003'
    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.alice),
      http.get('*/api/v1/payments/:paymentId', () =>
        HttpResponse.json<components['schemas']['PaymentResponse']>(
          createPaymentResponse({
            status: 'PENDING_SETTLEMENT',
            balanceAfter: null,
            settledAt: null,
          }),
          { status: 200 },
        ),
      ),
    )

    renderPayments(buildPaymentReceiptPath(paymentId))

    expect(await screen.findByText(/payment pending settlement/iu)).toBeInTheDocument()
    expect(screen.queryByText(/payment completed/iu)).not.toBeInTheDocument()
  })
})
