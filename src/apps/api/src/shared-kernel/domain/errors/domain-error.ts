import { ERROR_CATALOG } from './error-code.js'

import type { ErrorCodeValue } from './error-code.js'

/**
 * Pure domain/application business-rule error (ADR 0002).
 * Never imports NestJS or HTTP packages; formatted into RFC 9457 by ProblemDetailsFilter.
 */
export class DomainError extends Error {
  readonly code: ErrorCodeValue
  readonly detail: string

  constructor(code: ErrorCodeValue, detail?: string) {
    const safeDetail = detail ?? ERROR_CATALOG[code].defaultDetail
    super(safeDetail)
    this.name = 'DomainError'
    this.code = code
    this.detail = safeDetail
  }
}
