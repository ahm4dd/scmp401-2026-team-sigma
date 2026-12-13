import { ERROR_CATALOG } from './error-code.js'

import type { ErrorCodeValue } from './error-code.js'

export interface DomainErrorOptions {
  readonly retryAfterSeconds?: number
}

/**
 * Pure domain/application business-rule error (ADR 0002).
 * Never imports NestJS or HTTP packages; formatted into RFC 9457 by ProblemDetailsFilter.
 */
export class DomainError extends Error {
  readonly code: ErrorCodeValue
  readonly detail: string
  readonly retryAfterSeconds?: number

  constructor(code: ErrorCodeValue, detail?: string, options?: DomainErrorOptions) {
    const safeDetail = detail ?? ERROR_CATALOG[code].defaultDetail
    super(safeDetail)
    this.name = 'DomainError'
    this.code = code
    this.detail = safeDetail
    if (
      options?.retryAfterSeconds !== undefined &&
      Number.isInteger(options.retryAfterSeconds) &&
      options.retryAfterSeconds > 0
    ) {
      this.retryAfterSeconds = options.retryAfterSeconds
    }
  }
}
