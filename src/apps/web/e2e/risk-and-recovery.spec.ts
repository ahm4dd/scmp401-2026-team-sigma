import { expectNoA11yViolations } from './support/a11y.js'
import { countOwnAccounts, expectGuardedRequest, isApiCall } from './support/api.js'
import { BOB } from './support/personas.js'
import { expectProblem } from './support/problem.js'
import { enterOtp, expect, test } from './support/session.js'

test.describe('risk and recovery (UC-02, UC-08)', () => {
  test('UC-02 3a: High-tier Bob (T = 42) cannot open a Current Account', async ({ sessions }) => {
    const page = await sessions.signedIn(BOB)
    const accountsBefore = await countOwnAccounts(page)

    await page.goto('/dashboard')
    await page.getByRole('button', { name: 'Open New Account' }).click()
    const dialog = page.getByRole('dialog', { name: 'Open a new account' })
    await dialog.getByRole('radio', { name: /Current Account/u }).check()
    await expectNoA11yViolations(dialog, 'open-account dialog')
    const create = page.waitForResponse(isApiCall('POST', '/api/v1/accounts'))
    await dialog.getByRole('button', { name: 'Open Account' }).click()
    const response = await create
    await expectGuardedRequest(page, response.request(), { financial: false })
    await expectProblem(dialog.getByRole('alert'), response, {
      status: 422,
      errorCode: 'ERR_RISK_THRESHOLD_EXCEEDED',
    })

    expect(await countOwnAccounts(page)).toBe(accountsBefore)
  })

  test('UC-08 2a: a password reset with an unknown token is rejected', async ({ sessions }) => {
    const page = await sessions.anonymousPage()
    // The emailed-link form of the flow: a 256-bit hex token in the fragment, never the query.
    await page.goto(`/recover/password#token=${'0'.repeat(64)}`)
    await expect(page).toHaveURL(/\/recover\/password$/u)

    await page.getByLabel('New Password', { exact: true }).fill('E2eNeverStored!2026')
    // A syntactically valid code: the token is checked first, so no TOTP step is spent.
    await enterOtp(page, '000000')
    await expectNoA11yViolations(page.getByRole('main'), 'password recovery form')
    const confirm = page.waitForResponse(isApiCall('POST', '/api/v1/auth/recover/password/confirm'))
    await page.getByRole('button', { name: 'Update Password & Sign Out Other Devices' }).click()
    await expectProblem(page.getByRole('alert'), await confirm, {
      status: 400,
      errorCode: 'ERR_RECOVERY_TOKEN_INVALID',
    })
  })
})
