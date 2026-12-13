import { HttpException } from '@nestjs/common'

import { ERROR_CATALOG } from '@/shared-kernel/domain/errors/error-code.js'

import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'
import type { ValidationIssue } from '@workspace/contracts/common'

export interface ProblemExceptionOptions {
  readonly retryAfterSeconds?: number
}

/**
 * HTTP-layer protocol exception (ADR 0002).
 * MAY be thrown only by src/app/ guards, pipes, interceptors, middleware, and presentation/.
 * Domain and application layers MUST throw DomainError instead.
 */
export class ProblemException extends HttpException {
  override readonly errorCode: ErrorCodeValue
  readonly detail: string
  readonly validationErrors?: readonly ValidationIssue[]
  readonly retryAfterSeconds?: number

  constructor(
    errorCode: ErrorCodeValue,
    detail?: string,
    validationErrors?: readonly ValidationIssue[],
    options?: ProblemExceptionOptions,
  ) {
    const entry = ERROR_CATALOG[errorCode]
    const safeDetail = detail ?? entry.defaultDetail
    super(safeDetail, entry.status)
    this.name = 'ProblemException'
    this.errorCode = errorCode
    this.detail = safeDetail
    this.validationErrors = validationErrors
    if (
      options?.retryAfterSeconds !== undefined &&
      Number.isInteger(options.retryAfterSeconds) &&
      options.retryAfterSeconds > 0
    ) {
      this.retryAfterSeconds = options.retryAfterSeconds
    }
  }
}
