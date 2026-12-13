import {
  apiUrl,
  csrfToken,
  expectGuardedRequest,
  isApiCall,
  readAccount,
  toRequestAmount,
  toUnits,
} from './support/api.js'
import { ALICE, ALICE_CURRENT, BOB, BOB_SAVINGS, TELECOM_MERCHANT } from './support/personas.js'
import { expectProblem } from './support/problem.js'
import { enterOtp, expect, fillCredentials, test } from './support/session.js'
import { invalidTotpCode, nextTotpCode } from './support/totp.js'

import type { Page } from '@playwright/test'

async function openTransfer(page: Page, destination: string, amount: string): Promise<void> {
  await page.goto('/transfers')
  await page.getByLabel('Destination Account').fill(destination)
  await page.getByLabel('Amount (USD)').fill(amount)
  await page.getByRole('button', { name: 'Review Transfer' }).click()
}

test.describe('customer journeys (UC-01, UC-03..UC-07)', () => {
  test('UC-01 2a: a wrong TOTP is rejected without naming the factor, then a fresh code signs in', async ({
    sessions,
  }) => {
    const page = await sessions.anonymousPage()
    await page.goto('/login')
    await fillCredentials(page, BOB)
    const login = page.waitForResponse(isApiCall('POST', '/api/v1/auth/login'))
    await page.getByRole('button', { name: 'Continue' }).click()
    expect((await login).status()).toBe(200)
    await expect(page).toHaveURL(/\/mfa\/verify$/u)

    await enterOtp(page, invalidTotpCode(BOB))
    const rejected = page.waitForResponse(isApiCall('POST', '/api/v1/auth/mfa/verify'))
    await page.getByRole('button', { name: 'Verify & Sign In' }).click()
    const problem = await expectProblem(page.getByRole('alert'), await rejected, {
      status: 401,
      errorCode: 'ERR_INVALID_CREDENTIALS',
    })
    // Same catalog detail as a wrong password: the failed factor is not revealed (SR-1.2).
    expect(problem.detail).toBe(
      'Authentication failed. Verify your credentials and verification code.',
    )

    await enterOtp(page, await nextTotpCode(BOB))
    const accepted = page.waitForResponse(isApiCall('POST', '/api/v1/auth/mfa/verify'))
    await page.getByRole('button', { name: 'Verify & Sign In' }).click()
    expect((await accepted).status()).toBe(200)
    await expect(page).toHaveURL(/\/dashboard$/u)
    await expect(page.getByRole('article', { name: BOB_SAVINGS.cardName })).toBeVisible()
    sessions.adopt(BOB, page)
  })

  test('UC-03 2a: a withdrawal below the $100 Savings floor is rejected and nothing moves', async ({
    sessions,
  }) => {
    const page = await sessions.signedIn(BOB)
    const before = await readAccount(page, BOB_SAVINGS.accountId)
    // One cent beyond what the floor leaves available: the SR-2.3 boundary.
    const amount = toRequestAmount(toUnits(before.availableBalance) + toUnits('0.01'))

    await page.goto('/accounts')
    await page
      .getByRole('article', { name: BOB_SAVINGS.cardName })
      .getByRole('button', { name: 'Withdraw' })
      .click()
    const dialog = page.getByRole('dialog', { name: 'Withdraw funds' })
    await dialog.getByLabel('Amount (USD)').fill(amount)
    const withdrawal = page.waitForResponse(
      isApiCall('POST', `/api/v1/accounts/${BOB_SAVINGS.accountId}/withdrawals`),
    )
    await dialog.getByRole('button', { name: 'Confirm Withdrawal' }).click()
    const response = await withdrawal
    await expectGuardedRequest(page, response.request(), { financial: true })
    await expectProblem(page.getByRole('alertdialog', { name: 'Insufficient funds' }), response, {
      status: 422,
      errorCode: 'ERR_INSUFFICIENT_FUNDS',
    })

    const after = await readAccount(page, BOB_SAVINGS.accountId)
    expect(after.balance).toBe(before.balance)
    expect(after.version).toBe(before.version)
  })

  test("UC-04 1a: Alice cannot open Bob's account", async ({ sessions }) => {
    const page = await sessions.signedIn(ALICE)
    const detail = page.waitForResponse(
      isApiCall('GET', `/api/v1/accounts/${BOB_SAVINGS.accountId}`),
    )
    await page.goto(`/accounts/${BOB_SAVINGS.accountId}`)
    await expectProblem(page.getByRole('alert'), await detail, {
      status: 403,
      errorCode: 'ERR_FORBIDDEN_RESOURCE',
    })
    await expect(page.getByText(BOB_SAVINGS.accountNumber)).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Back to Dashboard' })).toBeVisible()
  })

  test('UC-05: a deposit above the $50,000.00 ceiling is rejected and nothing moves', async ({
    sessions,
  }) => {
    const page = await sessions.signedIn(ALICE)
    const before = await readAccount(page, ALICE_CURRENT.accountId)

    await page.goto('/dashboard')
    await page
      .getByRole('article', { name: ALICE_CURRENT.cardName })
      .getByRole('button', { name: 'Deposit' })
      .click()
    const dialog = page.getByRole('dialog', { name: 'Deposit funds' })
    await dialog.getByLabel('Amount (USD)').fill('50000.01')
    const deposit = page.waitForResponse(
      isApiCall('POST', `/api/v1/accounts/${ALICE_CURRENT.accountId}/deposits`),
    )
    await dialog.getByRole('button', { name: 'Confirm Deposit' }).click()
    const response = await deposit
    await expectGuardedRequest(page, response.request(), { financial: true })
    await expectProblem(dialog.getByRole('alert'), response, {
      status: 422,
      errorCode: 'ERR_DEPOSIT_CEILING_EXCEEDED',
    })

    const after = await readAccount(page, ALICE_CURRENT.accountId)
    expect(after.balance).toBe(before.balance)
  })

  test('UC-06 2a: a transfer to the same account is rejected', async ({ sessions }) => {
    const page = await sessions.signedIn(ALICE)
    const before = await readAccount(page, ALICE_CURRENT.accountId)

    await openTransfer(page, ALICE_CURRENT.accountNumber, '1.00')
    const transfer = page.waitForResponse(isApiCall('POST', '/api/v1/transfers'))
    await page
      .getByRole('dialog', { name: 'Review transfer details' })
      .getByRole('button', { name: 'Confirm & Send' })
      .click()
    const response = await transfer
    await expectGuardedRequest(page, response.request(), { financial: true })
    await expectProblem(page.getByRole('alert'), response, {
      status: 422,
      errorCode: 'ERR_SELF_TRANSFER_NOT_ALLOWED',
    })

    const after = await readAccount(page, ALICE_CURRENT.accountId)
    expect(after.balance).toBe(before.balance)
  })

  test('UC-06: Alice transfers $25.00 to Bob and sees the receipt', async ({ sessions }) => {
    const alice = await sessions.signedIn(ALICE)
    const bob = await sessions.signedIn(BOB)
    const aliceBefore = await readAccount(alice, ALICE_CURRENT.accountId)
    const bobBefore = await readAccount(bob, BOB_SAVINGS.accountId)

    await openTransfer(alice, BOB_SAVINGS.accountNumber, '25.00')
    const transfer = alice.waitForResponse(isApiCall('POST', '/api/v1/transfers'))
    await alice
      .getByRole('dialog', { name: 'Review transfer details' })
      .getByRole('button', { name: 'Confirm & Send' })
      .click()
    const response = await transfer
    expect(response.status()).toBe(201)
    await expectGuardedRequest(alice, response.request(), { financial: true })
    await expect(alice).toHaveURL(/\/receipts\/transfer\/[\da-f-]{36}$/u)
    await expect(alice.getByText(BOB_SAVINGS.accountId)).toBeVisible()

    const aliceAfter = await readAccount(alice, ALICE_CURRENT.accountId)
    const bobAfter = await readAccount(bob, BOB_SAVINGS.accountId)
    expect(toUnits(aliceBefore.balance) - toUnits(aliceAfter.balance)).toBe(toUnits('25.00'))
    expect(toUnits(bobAfter.balance) - toUnits(bobBefore.balance)).toBe(toUnits('25.00'))
  })

  test('UC-07 1a: a replayed payment returns the stored receipt and debits P + Fee once', async ({
    sessions,
  }) => {
    const page = await sessions.signedIn(ALICE)
    const before = await readAccount(page, ALICE_CURRENT.accountId)

    await page.goto('/payments')
    await page.getByLabel('Registered Merchant / Biller').selectOption(TELECOM_MERCHANT.merchantId)
    await page.getByLabel('Invoice Reference').fill(`INV-E2E-${Date.now()}`)
    await page.getByLabel('Principal Amount (USD)').fill('10.00')
    await page.getByRole('button', { name: 'Review Payment' }).click()
    const payment = page.waitForResponse(isApiCall('POST', '/api/v1/payments'))
    await page
      .getByRole('dialog', { name: 'Review merchant payment' })
      .getByRole('button', { name: 'Confirm & Pay' })
      .click()
    const first = await payment
    expect(first.status()).toBe(201)
    await expectGuardedRequest(page, first.request(), { financial: true })
    const firstBody: unknown = await first.json()
    await expect(page).toHaveURL(/\/receipts\/payment\/[\da-f-]{36}$/u)
    await expect(page.getByText(TELECOM_MERCHANT.name)).toBeVisible()

    // Replay the exact request: same key, same body, same session and CSRF token (ADR 0004).
    const sent = await first.request().allHeaders()
    const replay = await page.request.post(apiUrl('/api/v1/payments'), {
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': await csrfToken(page),
        'X-Idempotency-Key': sent['x-idempotency-key'] ?? '',
      },
      data: first.request().postDataJSON(),
    })
    expect(replay.status()).toBe(first.status())
    expect(replay.headers()['idempotent-replayed']).toBe('true')
    expect(await replay.json()).toStrictEqual(firstBody)

    const after = await readAccount(page, ALICE_CURRENT.accountId)
    expect(toUnits(before.balance) - toUnits(after.balance)).toBe(
      toUnits('10.00') + toUnits(TELECOM_MERCHANT.feeAmount),
    )
  })

  test('no session, token or balance is kept in browser storage', async ({ sessions }) => {
    const page = await sessions.signedIn(ALICE)
    await page.goto('/dashboard')
    await expect(page.getByRole('article', { name: ALICE_CURRENT.cardName })).toBeVisible()

    const storage = await page.evaluate(async () => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
      indexedDb: (await window.indexedDB.databases()).length,
    }))
    expect(storage).toStrictEqual({ local: 0, session: 0, indexedDb: 0 })

    const cookies = await page.context().cookies()
    expect(cookies.find(({ name }) => name === 'sigma_session')?.httpOnly).toBe(true)
    // The CSRF double-submit token is the only cookie script can read (Rule 02).
    expect(cookies.filter(({ httpOnly }) => !httpOnly).map(({ name }) => name)).toStrictEqual([
      'sigma_csrf',
    ])
  })
})
