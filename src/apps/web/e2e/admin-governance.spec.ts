import { accountResponseSchema } from '@workspace/contracts/accounts'

import { apiUrl, csrfToken, expectGuardedRequest, isApiCall, readAccount } from './support/api.js'
import { ALICE, AUDITOR, BOB, BOB_SAVINGS, STAFF } from './support/personas.js'
import { expectProblem, expectProblemResponse } from './support/problem.js'
import { enterOtp, expect, fillCredentials, signIn, test } from './support/session.js'
import { nextTotpCode } from './support/totp.js'

import type { Page } from '@playwright/test'

const BOB_GOVERNANCE_PATH = `/admin/accounts?accountId=${BOB_SAVINGS.accountId}`
const STRONG_ETAG = /^"v\d+"$/u

/** Staff unfreeze through the API, used only to undo a freeze a failed run left behind. */
async function unfreezeIfFrozen(staff: Page): Promise<void> {
  const current = await staff.request.get(apiUrl(`/api/v1/accounts/${BOB_SAVINGS.accountId}`))
  if (current.status() !== 200) {
    return
  }
  const account = accountResponseSchema.parse(await current.json())
  if (account.accountStatus !== 'FROZEN') {
    return
  }
  await staff.request.post(apiUrl(`/api/v1/accounts/${BOB_SAVINGS.accountId}/unfreeze`), {
    headers: {
      'Content-Type': 'application/json',
      'If-Match': current.headers()['etag'] ?? '',
      'X-CSRF-Token': await csrfToken(staff),
    },
    data: { reasonCode: 'COMPLIANCE_CLEARED', complianceReference: 'COMP-E2E-RESTORE' },
  })
}

test.describe('admin governance (UC-09, UC-10)', () => {
  test.afterAll(async ({ sessions }) => {
    await unfreezeIfFrozen(await sessions.signedIn(STAFF))
  })

  test('UC-09 1a: a customer gets no admin route and a 403 from the report API', async ({
    sessions,
  }) => {
    const alice = await sessions.signedIn(ALICE)
    await alice.goto('/admin/reports/risk')
    await expect(alice).toHaveURL(/\/forbidden$/u)
    await expect(alice.getByRole('heading', { name: 'Access not permitted' })).toBeVisible()
    await expect(alice.getByRole('link', { name: 'Risk & Exposure' })).toHaveCount(0)

    const report = await alice.request.get(apiUrl('/api/v1/admin/reports/risk-exposure'))
    await expectProblemResponse(report, { status: 403, errorCode: 'ERR_FORBIDDEN_ROLE' })
  })

  test('UC-09: the auditor reads the EL/NRP risk report and the audit trail', async ({
    sessions,
  }) => {
    const auditor = await sessions.signedIn(AUDITOR)

    const risk = auditor.waitForResponse(isApiCall('GET', '/api/v1/admin/reports/risk-exposure'))
    await auditor.goto('/admin/reports/risk')
    expect((await risk).status()).toBe(200)
    await expect(auditor.getByRole('heading', { name: 'Risk & EL / NRP Exposure' })).toBeVisible()
    await expect(
      auditor.getByRole('region', { name: 'Trust tier cohort summary table' }),
    ).toBeVisible()

    const audit = auditor.waitForResponse(isApiCall('GET', '/api/v1/admin/reports/security-audit'))
    await auditor.goto('/admin/reports/audit')
    expect((await audit).status()).toBe(200)
    await expect(auditor.getByRole('heading', { name: 'Immutable Audit Trail' })).toBeVisible()
    await expect(auditor.getByRole('region', { name: 'Security audit log table' })).toBeVisible()
  })

  test('UC-10: staff freeze blocks login, only staff can unfreeze, then login works again', async ({
    sessions,
  }) => {
    const staff = await sessions.signedIn(STAFF)

    await test.step('staff freezes the account with a reason code, If-Match and step-up TOTP', async () => {
      await staff.goto(BOB_GOVERNANCE_PATH)
      const inspected = staff.getByRole('region', { name: 'Inspected account details' })
      await expect(inspected.getByText('ACTIVE', { exact: true })).toBeVisible()
      await inspected.getByRole('button', { name: 'Freeze Account' }).click()

      const freezeDialog = staff.getByRole('alertdialog', {
        name: `Freeze account ${BOB_SAVINGS.accountNumber}`,
      })
      await freezeDialog.getByLabel('Reason Code').selectOption('FRAUD_SUSPECTED')
      await freezeDialog.getByRole('button', { name: 'Continue to Step-Up MFA' }).click()

      const stepUpDialog = staff.getByRole('dialog', { name: 'Authorize account freeze' })
      await enterOtp(stepUpDialog, await nextTotpCode(STAFF))
      const stepUp = staff.waitForResponse(isApiCall('POST', '/api/v1/auth/mfa/step-up'))
      const freeze = staff.waitForResponse(
        isApiCall('POST', `/api/v1/accounts/${BOB_SAVINGS.accountId}/freeze`),
      )
      await stepUpDialog.getByRole('button', { name: 'Authorize' }).click()
      expect((await stepUp).ok()).toBe(true)
      const frozen = await freeze
      expect(frozen.status()).toBe(200)
      await expectGuardedRequest(staff, frozen.request(), { financial: false })
      const sent = await frozen.request().allHeaders()
      expect(sent['if-match']).toMatch(STRONG_ETAG)
      expect(sent['x-step-up-token']).toBeTruthy()

      expect((await readAccount(staff, BOB_SAVINGS.accountId)).accountStatus).toBe('FROZEN')
    })

    await test.step('Bob is refused at sign-in with ERR_ACCOUNT_FROZEN', async () => {
      const bob = await sessions.anonymousPage()
      await bob.goto('/login')
      await fillCredentials(bob, BOB)
      const login = bob.waitForResponse(isApiCall('POST', '/api/v1/auth/login'))
      await bob.getByRole('button', { name: 'Continue' }).click()
      await expectProblem(bob.getByRole('alert'), await login, {
        status: 403,
        errorCode: 'ERR_ACCOUNT_FROZEN',
      })
    })

    await test.step('the auditor has no unfreeze control and the API refuses the role', async () => {
      const auditor = await sessions.signedIn(AUDITOR)
      await auditor.goto(BOB_GOVERNANCE_PATH)
      const inspected = auditor.getByRole('region', { name: 'Inspected account details' })
      await expect(inspected.getByText('FROZEN', { exact: true })).toBeVisible()
      await expect(
        inspected.getByText('ADR 0013: Unfreeze requires BANK_STAFF compliance clearance'),
      ).toBeVisible()
      await expect(auditor.getByRole('button', { name: 'Unfreeze Account' })).toHaveCount(0)

      const current = await auditor.request.get(apiUrl(`/api/v1/accounts/${BOB_SAVINGS.accountId}`))
      expect(current.headers()['etag']).toMatch(STRONG_ETAG)
      const refused = await auditor.request.post(
        apiUrl(`/api/v1/accounts/${BOB_SAVINGS.accountId}/unfreeze`),
        {
          headers: {
            'Content-Type': 'application/json',
            'If-Match': current.headers()['etag'] ?? '',
            'X-CSRF-Token': await csrfToken(auditor),
          },
          data: { reasonCode: 'COMPLIANCE_CLEARED', complianceReference: 'COMP-E2E-AUDITOR' },
        },
      )
      await expectProblemResponse(refused, { status: 403, errorCode: 'ERR_FORBIDDEN_ROLE' })
      expect((await readAccount(auditor, BOB_SAVINGS.accountId)).accountStatus).toBe('FROZEN')
    })

    await test.step('staff unfreezes with a compliance reference', async () => {
      await staff.goto(BOB_GOVERNANCE_PATH)
      const inspected = staff.getByRole('region', { name: 'Inspected account details' })
      await expect(inspected.getByText('FROZEN', { exact: true })).toBeVisible()
      await inspected.getByRole('button', { name: 'Unfreeze Account' }).click()

      const dialog = staff.getByRole('dialog', { name: /Unfreeze account/u })
      await dialog.getByLabel('Compliance Clearance Reference').fill(`COMP-E2E-${Date.now()}`)
      const unfreeze = staff.waitForResponse(
        isApiCall('POST', `/api/v1/accounts/${BOB_SAVINGS.accountId}/unfreeze`),
      )
      await dialog.getByRole('button', { name: 'Confirm Unfreeze' }).click()
      const unfrozen = await unfreeze
      expect(unfrozen.status()).toBe(200)
      await expectGuardedRequest(staff, unfrozen.request(), { financial: false })
      expect((await unfrozen.request().allHeaders())['if-match']).toMatch(STRONG_ETAG)

      expect((await readAccount(staff, BOB_SAVINGS.accountId)).accountStatus).toBe('ACTIVE')
    })

    await test.step('Bob signs in again', async () => {
      const bob = await sessions.anonymousPage()
      await signIn(bob, BOB)
      await expect(bob.getByRole('article', { name: BOB_SAVINGS.cardName })).toBeVisible()
      sessions.adopt(BOB, bob)
    })
  })
})
