import { accountResponseSchema } from '@workspace/contracts/accounts'

import { expectNoA11yViolations } from './support/a11y.js'
import { apiUrl, csrfToken, expectGuardedRequest, isApiCall, readAccount } from './support/api.js'
import { ALICE, AUDITOR, BOB, BOB_SAVINGS, STAFF } from './support/personas.js'
import { expectProblem, expectProblemResponse } from './support/problem.js'
import { enterOtp, expect, fillCredentials, signIn, test } from './support/session.js'
import { nextTotpCode } from './support/totp.js'

import type { Page } from '@playwright/test'

const BOB_GOVERNANCE_PATH = `/admin/accounts?accountId=${BOB_SAVINGS.accountId}`
const STRONG_ETAG = /^"v\d+"$/u

/** Staff unfreeze through the API, used only to undo a freeze a failed run left behind. */
async function restoreBobToActive(staff: Page): Promise<void> {
  const current = await staff.request.get(apiUrl(`/api/v1/accounts/${BOB_SAVINGS.accountId}`))
  expect(current.status(), 'read Bob before restore').toBe(200)
  const account = accountResponseSchema.parse(await current.json())
  if (account.accountStatus === 'ACTIVE') {
    return
  }
  const restored = await staff.request.post(
    apiUrl(`/api/v1/accounts/${BOB_SAVINGS.accountId}/unfreeze`),
    {
      headers: {
        'Content-Type': 'application/json',
        'If-Match': current.headers()['etag'] ?? '',
        'X-CSRF-Token': await csrfToken(staff),
      },
      data: { reasonCode: 'COMPLIANCE_CLEARED', complianceReference: 'COMP-E2E-RESTORE' },
    },
  )
  expect(restored.status(), 'restore Bob to ACTIVE').toBe(200)
}

test.describe('admin governance (UC-09, UC-10)', () => {
  test.afterAll(async ({ sessions }) => {
    await restoreBobToActive(await sessions.signedIn(STAFF))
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
    const cohorts = auditor.getByRole('region', { name: 'Trust tier cohort summary table' })
    for (const column of ['Trust Tier', 'Total EAD', 'Total EL', 'Gross Profit', 'Net NRP']) {
      await expect(cohorts.getByRole('columnheader', { name: column, exact: true })).toBeVisible()
    }
    // The seeded 2026-12 EL/NRP snapshots give at least one cohort row below the header.
    await expect(cohorts.getByRole('row').nth(1)).toBeVisible()

    const audit = auditor.waitForResponse(isApiCall('GET', '/api/v1/admin/reports/security-audit'))
    await auditor.goto('/admin/reports/audit')
    expect((await audit).status()).toBe(200)
    await expect(auditor.getByRole('heading', { name: 'Immutable Audit Trail' })).toBeVisible()
    const auditLog = auditor.getByRole('region', { name: 'Security audit log table' })
    await expect(auditLog.getByRole('columnheader', { name: 'Action', exact: true })).toBeVisible()
    await expect(auditLog.getByRole('row').nth(1)).toBeVisible()
  })

  test('UC-10: staff freeze revokes and blocks Bob, only staff can unfreeze, then login works again', async ({
    sessions,
  }) => {
    // Bob holds a live session before the freeze: SR-4.4 requires the freeze to revoke it.
    const bobBefore = await sessions.signedIn(BOB)
    const staff = await sessions.signedIn(STAFF)

    await test.step('a freeze without a step-up proof is refused and changes nothing', async () => {
      const current = await staff.request.get(apiUrl(`/api/v1/accounts/${BOB_SAVINGS.accountId}`))
      expect(current.status()).toBe(200)
      const before = accountResponseSchema.parse(await current.json())
      // The service checks the step-up token before any read or write, so no state is left behind.
      const refused = await staff.request.post(
        apiUrl(`/api/v1/accounts/${BOB_SAVINGS.accountId}/freeze`),
        {
          headers: {
            'Content-Type': 'application/json',
            'If-Match': current.headers()['etag'] ?? '',
            'X-CSRF-Token': await csrfToken(staff),
          },
          data: { reasonCode: 'FRAUD_SUSPECTED' },
        },
      )
      await expectProblemResponse(refused, { status: 403, errorCode: 'ERR_STEP_UP_MFA_REQUIRED' })
      const after = await readAccount(staff, BOB_SAVINGS.accountId)
      expect(after.accountStatus).toBe('ACTIVE')
      expect(after.version).toBe(before.version)
    })

    await test.step('staff freezes the account with a reason code, If-Match and step-up TOTP', async () => {
      await staff.goto(BOB_GOVERNANCE_PATH)
      const inspected = staff.getByRole('region', { name: 'Inspected account details' })
      await expect(inspected.getByText('ACTIVE', { exact: true })).toBeVisible()
      await inspected.getByRole('button', { name: 'Freeze Account' }).click()

      const freezeDialog = staff.getByRole('alertdialog', {
        name: `Freeze account ${BOB_SAVINGS.accountNumber}`,
      })
      await freezeDialog.getByLabel('Reason Code').selectOption('FRAUD_SUSPECTED')
      await expectNoA11yViolations(freezeDialog, 'freeze dialog')
      await freezeDialog.getByRole('button', { name: 'Continue to Step-Up MFA' }).click()

      const stepUpDialog = staff.getByRole('dialog', { name: 'Authorize account freeze' })
      await enterOtp(stepUpDialog, await nextTotpCode(STAFF))
      await expectNoA11yViolations(stepUpDialog, 'step-up MFA dialog')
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

    await test.step("Bob's existing session is revoked (SR-4.4)", async () => {
      const me = await bobBefore.request.get(apiUrl('/api/v1/auth/me'))
      await expectProblemResponse(me, { status: 401, errorCode: 'ERR_UNAUTHORIZED_ACCESS' })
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
      await expectNoA11yViolations(dialog, 'unfreeze dialog')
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
