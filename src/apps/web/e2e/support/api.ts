import { expect } from '@playwright/test'
import { accountListResponseSchema, accountResponseSchema } from '@workspace/contracts/accounts'

import { API_ORIGIN } from './stack.js'

import type { Page, Request, Response } from '@playwright/test'
import type { AccountResponse } from '@workspace/contracts/accounts'

const UUID_V4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u
const MONEY = /^(-)?(\d+)(?:\.(\d{1,4}))?$/u
const UNITS_PER_DOLLAR = 10_000n
const UNITS_PER_CENT = 100n

export function apiUrl(path: string): string {
  return `${API_ORIGIN}${path}`
}

/** Matches the API response for `method` on an `/api/v1` path, whatever the SPA's API origin. */
export function isApiCall(method: string, path: string | RegExp): (response: Response) => boolean {
  return (response) => {
    if (response.request().method() !== method) {
      return false
    }
    const { pathname } = new URL(response.url())
    return typeof path === 'string' ? pathname === path : path.test(pathname)
  }
}

/** The double-submit CSRF value the SPA echoes in `X-CSRF-Token` (the readable `sigma_csrf` cookie). */
export async function csrfToken(page: Page): Promise<string> {
  const cookie = (await page.context().cookies(API_ORIGIN)).find(
    ({ name }) => name === 'sigma_csrf',
  )
  expect(cookie, 'sigma_csrf cookie').toBeDefined()
  return decodeURIComponent(cookie?.value ?? '')
}

/**
 * Every unsafe request the SPA sends carries the CSRF token; every financial POST also carries a
 * UUID v4 `X-Idempotency-Key` (ADR 0004, Rule 04).
 */
export async function expectGuardedRequest(
  page: Page,
  request: Request,
  options: { readonly financial: boolean },
): Promise<void> {
  const headers = await request.allHeaders()
  expect(headers['x-csrf-token'], 'X-CSRF-Token').toBe(await csrfToken(page))
  if (options.financial) {
    expect(headers['x-idempotency-key'], 'X-Idempotency-Key').toMatch(UUID_V4)
  }
}

export async function readAccount(page: Page, accountId: string): Promise<AccountResponse> {
  const response = await page.request.get(apiUrl(`/api/v1/accounts/${accountId}`))
  expect(response.status(), `GET account ${accountId}`).toBe(200)
  return accountResponseSchema.parse(await response.json())
}

export async function countOwnAccounts(page: Page): Promise<number> {
  const response = await page.request.get(apiUrl('/api/v1/accounts/me'))
  expect(response.status(), 'GET /accounts/me').toBe(200)
  return accountListResponseSchema.parse(await response.json()).total
}

/** Decimal money string to integer ten-thousandths: balances are compared exactly, never as floats. */
export function toUnits(amount: string): bigint {
  const match = MONEY.exec(amount)
  if (!match) {
    throw new RangeError('Not a decimal money string.')
  }
  const [, sign, whole = '0', fraction = ''] = match
  const units = BigInt(whole) * UNITS_PER_DOLLAR + BigInt(fraction.padEnd(4, '0'))
  return sign ? -units : units
}

/** Integer ten-thousandths to a two-decimal request amount (the ADR 0006 input pattern). */
export function toRequestAmount(units: bigint): string {
  if (units <= 0n || units % UNITS_PER_CENT !== 0n) {
    throw new RangeError('Request amounts are positive whole cents.')
  }
  const cents = units / UNITS_PER_CENT
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`
}
