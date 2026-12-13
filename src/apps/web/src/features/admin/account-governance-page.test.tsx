import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import {
  createAccountStateTransitionResponse,
  createUnlockAccountResponse,
} from '@/testing/fixtures/admin.fixtures.js'
import { SEEDED_USERS, createProblemDetails } from '@/testing/fixtures/auth.fixtures.js'
import { SEEDED_ACCOUNTS } from '@/testing/fixtures/banking.fixtures.js'
import { createAccountDetailHandler } from '@/testing/msw/handlers/accounts.js'
import { defaultAdminHandlers } from '@/testing/msw/handlers/admin.js'
import { createAuthenticatedMeHandler } from '@/testing/msw/handlers/auth.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { AccountGovernancePage } from './components/account-governance-page.js'

import type { components } from '@workspace/api-types'

async function enterSixDigitOtp(user: ReturnType<typeof userEvent.setup>, code: string) {
  const firstDigit = await screen.findByLabelText(/^digit 1$/iu)
  await user.click(firstDigit)
  await user.keyboard(code)
}

describe('account governance ETag freeze, 412 reload, BANK_STAFF unfreeze, and early unlock (SR-1.5, SR-4.4, ADR 0013)', () => {
  it('looks up an account, handles 412 ERR_PRECONDITION_FAILED with Reload ETag recovery, and freezes via step-up MFA', async () => {
    const user = userEvent.setup()
    let currentAccount: components['schemas']['AccountResponse'] = {
      ...SEEDED_ACCOUNTS.aliceCurrent,
      version: 2,
      accountStatus: 'ACTIVE',
    }
    let observedFreezeHeaders: { ifMatch: string | null; stepUpToken: string | null } = {
      ifMatch: null,
      stepUpToken: null,
    }

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.marcus),
      http.get('*/api/v1/accounts/:accountId', () =>
        HttpResponse.json<components['schemas']['AccountResponse']>(currentAccount, {
          status: 200,
          headers: { ETag: `"v${currentAccount.version}"` },
        }),
      ),
      http.post(
        '*/api/v1/accounts/:accountId/freeze',
        ({ request, params }) => {
          observedFreezeHeaders = {
            ifMatch: request.headers.get('If-Match'),
            stepUpToken: request.headers.get('X-Step-Up-Token'),
          }
          // Simulate concurrent modification bumping server version to v3
          currentAccount = { ...currentAccount, version: 3 }
          return HttpResponse.json<components['schemas']['ProblemDetails']>(
            createProblemDetails({
              status: 412,
              title: 'Precondition Failed',
              errorCode: 'ERR_PRECONDITION_FAILED',
              detail: 'Resource version does not match If-Match header; refresh and retry.',
              instance: `/api/v1/accounts/${String(params.accountId)}/freeze`,
              requestId: 'req_stale_etag_412',
            }),
            { status: 412, headers: { 'Content-Type': 'application/problem+json' } },
          )
        },
        { once: true },
      ),
      http.post('*/api/v1/accounts/:accountId/freeze', async ({ request, params }) => {
        observedFreezeHeaders = {
          ifMatch: request.headers.get('If-Match'),
          stepUpToken: request.headers.get('X-Step-Up-Token'),
        }
        const body = (await request.json()) as components['schemas']['FreezeAccountRequest']
        currentAccount = { ...currentAccount, accountStatus: 'FROZEN', version: 4 }
        return HttpResponse.json<components['schemas']['AccountStateTransitionResponse']>(
          createAccountStateTransitionResponse({
            accountId: String(params.accountId),
            previousStatus: 'ACTIVE',
            accountStatus: 'FROZEN',
            reasonCode: body.reasonCode,
            version: 4,
          }),
          { status: 200, headers: { ETag: '"v4"' } },
        )
      }),
      ...defaultAdminHandlers,
    )

    const { container } = renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.adminAccounts} element={<AccountGovernancePage />} />
      </Routes>,
      { initialEntries: [APP_PATHS.adminAccounts] },
    )

    // Lookup Alice via quick-select chip and verify ETag: "v2"
    await user.click(screen.getByRole('button', { name: /alice · sigma-000001/iu }))
    expect(await screen.findByText('ETag: "v2"')).toBeInTheDocument()

    const pageAxe = await axe.run(container)
    expect(pageAxe).toHaveNoViolations()

    // Open Freeze dialog, check accessibility, enter notes, and complete Step-Up MFA
    await user.click(screen.getByRole('button', { name: /freeze account/iu }))
    expect(await screen.findByText(/If-Match: "v2"/u)).toBeInTheDocument()

    const dialogAxe = await axe.run(document.body)
    expect(dialogAxe).toHaveNoViolations()

    await user.type(screen.getByLabelText(/investigation notes/iu), 'Velocity alert #ALT-9021')
    await user.click(screen.getByRole('button', { name: /continue to step-up mfa/iu }))

    await enterSixDigitOtp(user, '482910')
    await user.click(screen.getByRole('button', { name: /^authorize$/iu }))

    // First attempt hits 412 ERR_PRECONDITION_FAILED
    expect(await screen.findByText(/412 ERR_PRECONDITION_FAILED/u)).toBeInTheDocument()
    expect(observedFreezeHeaders.ifMatch).toBe('"v2"')
    expect(observedFreezeHeaders.stepUpToken).toBe('stp_account_freeze_01')

    // Click Reload ETag -> fetches "v3" -> retry succeeds with If-Match: "v3" -> transitions to "v4"
    await user.click(screen.getByRole('button', { name: /reload etag/iu }))
    expect(await screen.findByText(/If-Match: "v3"/u)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /continue to step-up mfa/iu }))
    await enterSixDigitOtp(user, '482910')
    await user.click(screen.getByRole('button', { name: /^authorize$/iu }))

    expect(await screen.findByText(/transitioned ACTIVE → FROZEN/u)).toBeInTheDocument()
    expect(observedFreezeHeaders.ifMatch).toBe('"v3"')
    expect(await screen.findByText('ETag: "v4"')).toBeInTheDocument()
  })

  it('allows BANK_STAFF to unfreeze a FROZEN account with If-Match + complianceReference and NO X-Step-Up-Token', async () => {
    const user = userEvent.setup()
    let observedIfMatch: string | null = null
    let observedStepUpToken: string | null = 'UNSET'
    let observedBody: components['schemas']['UnfreezeAccountRequest'] | null = null

    let currentAccount: components['schemas']['AccountResponse'] = {
      ...SEEDED_ACCOUNTS.aliceCurrent,
      accountStatus: 'FROZEN',
      version: 3,
    }

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.marcus),
      http.get('*/api/v1/accounts/:accountId', () =>
        HttpResponse.json<components['schemas']['AccountResponse']>(currentAccount, {
          status: 200,
          headers: { ETag: `"v${currentAccount.version}"` },
        }),
      ),
      http.post('*/api/v1/accounts/:accountId/unfreeze', async ({ request, params }) => {
        observedIfMatch = request.headers.get('If-Match')
        observedStepUpToken = request.headers.get('X-Step-Up-Token')
        observedBody = (await request.json()) as components['schemas']['UnfreezeAccountRequest']
        currentAccount = { ...currentAccount, accountStatus: 'ACTIVE', version: 4 }
        return HttpResponse.json<components['schemas']['AccountStateTransitionResponse']>(
          createAccountStateTransitionResponse({
            accountId: String(params.accountId),
            previousStatus: 'FROZEN',
            accountStatus: 'ACTIVE',
            reasonCode: observedBody.reasonCode,
            version: 4,
          }),
          { status: 200, headers: { ETag: '"v4"' } },
        )
      }),
      ...defaultAdminHandlers,
    )

    renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.adminAccounts} element={<AccountGovernancePage />} />
      </Routes>,
      {
        initialEntries: [
          `${APP_PATHS.adminAccounts}?accountId=${SEEDED_ACCOUNTS.aliceCurrent.accountId}`,
        ],
      },
    )

    await user.click(await screen.findByRole('button', { name: /unfreeze account/iu }))
    expect(await screen.findByText(/If-Match: "v3"/u)).toBeInTheDocument()

    const unfreezeDialogAxe = await axe.run(document.body)
    expect(unfreezeDialogAxe).toHaveNoViolations()

    await user.type(screen.getByLabelText(/compliance clearance reference/iu), 'COMP-2026-99142')
    await user.type(
      screen.getByLabelText(/dual-approval note/iu),
      'Secondary reviewer cleared hold',
    )
    await user.click(screen.getByRole('button', { name: /confirm unfreeze/iu }))

    expect(await screen.findByText(/transitioned FROZEN → ACTIVE/u)).toBeInTheDocument()
    expect(observedIfMatch).toBe('"v3"')
    expect(observedStepUpToken).toBeNull()
    expect(observedBody).toEqual({
      reasonCode: 'COMPLIANCE_CLEARED',
      complianceReference: 'COMP-2026-99142',
      approverNote: 'Secondary reviewer cleared hold',
    })
  })

  it('executes exact-match account number lookup and early user unlock with ACCOUNT_UNLOCK step-up MFA', async () => {
    const user = userEvent.setup()
    let observedUnlockStepUp: string | null = null

    server.use(
      createAuthenticatedMeHandler(SEEDED_USERS.elena),
      createAccountDetailHandler(SEEDED_ACCOUNTS.aliceCurrent),
      http.post('*/api/v1/auth/recover/unlock', async ({ request }) => {
        observedUnlockStepUp = request.headers.get('X-Step-Up-Token')
        const body = (await request.json()) as components['schemas']['UnlockAccountRequest']
        return HttpResponse.json<components['schemas']['UnlockAccountResponse']>(
          createUnlockAccountResponse({
            userId: body.userId,
            reasonCode: body.reasonCode,
          }),
          { status: 200 },
        )
      }),
      ...defaultAdminHandlers,
    )

    renderWithProviders(
      <Routes>
        <Route path={APP_PATHS.adminAccounts} element={<AccountGovernancePage />} />
      </Routes>,
      { initialEntries: [APP_PATHS.adminAccounts] },
    )

    // Lookup by exact Account Number via GET /api/v1/admin/accounts
    await user.click(screen.getByRole('tab', { name: 'Account Number' }))
    await user.type(screen.getByLabelText(/exact account number/iu), 'SIGMA-000001')
    await user.click(screen.getByRole('button', { name: /lookup account/iu }))
    expect(await screen.findByText('ETag: "v2"')).toBeInTheDocument()

    // Early User Unlock via Step-Up MFA (ACCOUNT_UNLOCK)
    await user.click(screen.getByRole('button', { name: 'Bob Mercer' }))
    await user.type(screen.getByLabelText(/compliance verification note/iu), 'KYC video verified')
    await user.click(screen.getByRole('button', { name: /authorize early unlock/iu }))

    await enterSixDigitOtp(user, '654321')
    await user.click(screen.getByRole('button', { name: /^authorize$/iu }))

    await waitFor(() => {
      expect(
        screen.getByText(/user unlocked · auth status restored to ACTIVE/iu),
      ).toBeInTheDocument()
    })
    expect(observedUnlockStepUp).toBe('stp_account_unlock_01')
  })
})
