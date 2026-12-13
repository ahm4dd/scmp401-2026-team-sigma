import { test as base, expect } from '@playwright/test'

import { apiUrl, isApiCall } from './api.js'
import { WEB_BASE_URL } from './stack.js'
import { nextTotpCode } from './totp.js'

import type { Persona } from './personas.js'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'

export { expect }

/** Fills the first-step credentials on `/login` (the page must already be open). */
export async function fillCredentials(page: Page, persona: Persona): Promise<void> {
  await page.getByLabel('Email address').fill(persona.email)
  await page.getByLabel('Password', { exact: true }).fill(persona.password)
}

/** Types a code into the six-cell OTP grid inside `scope`; the first cell takes the whole code. */
export async function enterOtp(scope: Page | Locator, code: string): Promise<void> {
  await scope.getByRole('textbox', { name: 'Digit 1', exact: true }).fill(code)
}

/**
 * Signs in through the real login form with the inline authenticator code (UC-01), and waits
 * for the role's home page. The session lives only in HttpOnly cookies.
 */
export async function signIn(page: Page, persona: Persona): Promise<void> {
  await page.goto('/login')
  await fillCredentials(page, persona)
  await page
    .getByRole('button', { name: 'Enter 6-digit authenticator code now (optional)' })
    .click()
  await page.getByLabel('Authenticator code').fill(await nextTotpCode(persona))

  const login = page.waitForResponse(isApiCall('POST', '/api/v1/auth/login'))
  await page.getByRole('button', { name: 'Continue' }).click()
  expect((await login).status(), `login ${persona.email}`).toBe(200)
  await expect(page).toHaveURL(new RegExp(`${persona.homePath}$`, 'u'))
}

async function hasLiveSession(page: Page): Promise<boolean> {
  const response = await page.request.get(apiUrl('/api/v1/auth/me'))
  return response.status() === 200
}

export interface Sessions {
  /** A signed-in page for `persona`, reused across tests while the server still accepts it. */
  readonly signedIn: (persona: Persona) => Promise<Page>
  /** A page in a fresh, signed-out browser context. */
  readonly anonymousPage: () => Promise<Page>
  /** Registers a page that a test signed in by hand as the persona's session. */
  readonly adopt: (persona: Persona, page: Page) => void
}

async function newPage(browser: Browser, contexts: BrowserContext[]): Promise<Page> {
  const context = await browser.newContext({ baseURL: WEB_BASE_URL })
  contexts.push(context)
  return context.newPage()
}

/**
 * Each persona signs in once per worker and keeps its own browser context, so personas never
 * share cookies and a seeded user spends as few TOTP steps (one per 30 s) as possible. A
 * session the server revoked (logout, freeze, unfreeze) is replaced by a fresh sign-in.
 */
export const test = base.extend<object, { sessions: Sessions }>({
  sessions: [
    async ({ browser }, use) => {
      const contexts: BrowserContext[] = []
      const pages = new Map<string, Page>()

      await use({
        signedIn: async (persona) => {
          const existing = pages.get(persona.email)
          if (existing && (await hasLiveSession(existing))) {
            return existing
          }
          const page = await newPage(browser, contexts)
          await signIn(page, persona)
          pages.set(persona.email, page)
          return page
        },
        anonymousPage: () => newPage(browser, contexts),
        adopt: (persona, page) => {
          pages.set(persona.email, page)
        },
      })

      await Promise.all(contexts.map((context) => context.close()))
    },
    { scope: 'worker' },
  ],
})
