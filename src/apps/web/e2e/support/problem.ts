import { expect } from '@playwright/test'
import { problemDetailsSchema } from '@workspace/contracts/common'

import type { Locator } from '@playwright/test'
import type { ProblemDetails } from '@workspace/contracts/common'

export interface ExpectedProblem {
  readonly status: number
  readonly errorCode: string
}

/** What a browser `Response` and an `APIRequestContext` response have in common. */
export interface HttpResponse {
  status(): number
  url(): string
  headers(): Record<string, string>
  json(): Promise<unknown>
}

/**
 * Asserts an RFC 9457 failure on the wire: `application/problem+json` with the expected status
 * and `errorCode`, and a body `requestId` equal to the `X-Request-Id` response header.
 */
export async function expectProblemResponse(
  response: HttpResponse,
  expected: ExpectedProblem,
): Promise<ProblemDetails> {
  expect(response.status(), response.url()).toBe(expected.status)
  const headers = response.headers()
  expect(headers['content-type']).toContain('application/problem+json')
  const requestId = headers['x-request-id']
  expect(requestId, 'X-Request-Id header').toBeTruthy()

  const problem = problemDetailsSchema.parse(await response.json())
  expect(problem.errorCode).toBe(expected.errorCode)
  expect(problem.status).toBe(expected.status)
  expect(problem.requestId).toBe(requestId)
  return problem
}

/**
 * Asserts the failure on the wire, then that the SPA shows the same `errorCode · requestId`
 * pair inside `surface`: the `role="alert"` banner, or the `alertdialog` that replaces it for
 * insufficient funds.
 */
export async function expectProblem(
  surface: Locator,
  response: HttpResponse,
  expected: ExpectedProblem,
): Promise<ProblemDetails> {
  const problem = await expectProblemResponse(response, expected)
  await expect(
    surface.filter({ hasText: `${expected.errorCode} · ${problem.requestId}` }),
  ).toBeVisible()
  return problem
}
