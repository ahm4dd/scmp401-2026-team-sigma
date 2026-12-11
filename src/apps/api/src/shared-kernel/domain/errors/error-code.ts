/**
 * Frozen canonical Team SIGMA error catalog (41 codes).
 * Single source of truth in code; MUST stay 1:1 with docs/ui-ux/error_catalog.md and ADR 0002.
 */
export const ErrorCode = {
  // Authoritative SRS v2.1 business error codes (23)
  ERR_RECOVERY_TOKEN_INVALID: 'ERR_RECOVERY_TOKEN_INVALID',
  ERR_INVALID_CREDENTIALS: 'ERR_INVALID_CREDENTIALS',
  ERR_UNAUTHORIZED_ACCESS: 'ERR_UNAUTHORIZED_ACCESS',
  ERR_ACCOUNT_FROZEN: 'ERR_ACCOUNT_FROZEN',
  ERR_FORBIDDEN_RESOURCE: 'ERR_FORBIDDEN_RESOURCE',
  ERR_FORBIDDEN_ROLE: 'ERR_FORBIDDEN_ROLE',
  ERR_ACCOUNT_STATE_INVALID: 'ERR_ACCOUNT_STATE_INVALID',
  ERR_CONCURRENT_TX_CONFLICT: 'ERR_CONCURRENT_TX_CONFLICT',
  ERR_DAILY_LIMIT_EXCEEDED: 'ERR_DAILY_LIMIT_EXCEEDED',
  ERR_INSUFFICIENT_FUNDS: 'ERR_INSUFFICIENT_FUNDS',
  ERR_INVALID_AMOUNT: 'ERR_INVALID_AMOUNT',
  ERR_INVALID_DEPOSIT_AMOUNT: 'ERR_INVALID_DEPOSIT_AMOUNT',
  ERR_INVALID_DESTINATION_ACCOUNT: 'ERR_INVALID_DESTINATION_ACCOUNT',
  ERR_INVALID_MERCHANT: 'ERR_INVALID_MERCHANT',
  ERR_KYC_MANUAL_REVIEW_REQUIRED: 'ERR_KYC_MANUAL_REVIEW_REQUIRED',
  ERR_MIN_BALANCE_FLOOR: 'ERR_MIN_BALANCE_FLOOR',
  ERR_PAYMENT_DECLINED: 'ERR_PAYMENT_DECLINED',
  ERR_RECOVERY_COOLDOWN_LIMIT: 'ERR_RECOVERY_COOLDOWN_LIMIT',
  ERR_RISK_THRESHOLD_EXCEEDED: 'ERR_RISK_THRESHOLD_EXCEEDED',
  ERR_SELF_TRANSFER_NOT_ALLOWED: 'ERR_SELF_TRANSFER_NOT_ALLOWED',
  ERR_ACCOUNT_LOCKED: 'ERR_ACCOUNT_LOCKED',
  ERR_TX_ROLLBACK: 'ERR_TX_ROLLBACK',
  ERR_PAYMENT_GATEWAY_TIMEOUT: 'ERR_PAYMENT_GATEWAY_TIMEOUT',

  // Protocol & infrastructure error codes (15, ADR 0002)
  ERR_BAD_REQUEST: 'ERR_BAD_REQUEST',
  ERR_IDEMPOTENCY_KEY_INVALID: 'ERR_IDEMPOTENCY_KEY_INVALID',
  ERR_CSRF_INVALID: 'ERR_CSRF_INVALID',
  ERR_NOT_FOUND: 'ERR_NOT_FOUND',
  ERR_METHOD_NOT_ALLOWED: 'ERR_METHOD_NOT_ALLOWED',
  ERR_CONFLICT: 'ERR_CONFLICT',
  ERR_IDEMPOTENCY_PAYLOAD_MISMATCH: 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH',
  ERR_PRECONDITION_FAILED: 'ERR_PRECONDITION_FAILED',
  ERR_PAYLOAD_TOO_LARGE: 'ERR_PAYLOAD_TOO_LARGE',
  ERR_UNSUPPORTED_MEDIA_TYPE: 'ERR_UNSUPPORTED_MEDIA_TYPE',
  ERR_INVALID_DATE_RANGE: 'ERR_INVALID_DATE_RANGE',
  ERR_VALIDATION_FAILED: 'ERR_VALIDATION_FAILED',
  ERR_PRECONDITION_REQUIRED: 'ERR_PRECONDITION_REQUIRED',
  ERR_RATE_LIMITED: 'ERR_RATE_LIMITED',
  ERR_INTERNAL: 'ERR_INTERNAL',

  // Approved SRS-implied extension codes (3, S3-02)
  ERR_STEP_UP_MFA_REQUIRED: 'ERR_STEP_UP_MFA_REQUIRED',
  ERR_PASSWORD_REUSE_NOT_ALLOWED: 'ERR_PASSWORD_REUSE_NOT_ALLOWED',
  ERR_DEPOSIT_CEILING_EXCEEDED: 'ERR_DEPOSIT_CEILING_EXCEEDED',
} as const

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode]

export interface ErrorCatalogEntry {
  readonly status: number
  readonly title: string
  readonly defaultDetail: string
}

export const ERROR_CATALOG: Readonly<Record<ErrorCodeValue, ErrorCatalogEntry>> = {
  // 400 Bad Request
  [ErrorCode.ERR_BAD_REQUEST]: {
    status: 400,
    title: 'Bad Request',
    defaultDetail: 'Malformed request syntax or unreadable request payload.',
  },
  [ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID]: {
    status: 400,
    title: 'Bad Request',
    defaultDetail: 'Header X-Idempotency-Key is required and must be a valid UUID v4.',
  },
  [ErrorCode.ERR_RECOVERY_TOKEN_INVALID]: {
    status: 400,
    title: 'Bad Request',
    defaultDetail: 'Recovery token or backup code is invalid, expired, or exceeded retry limit.',
  },

  // 401 Unauthorized
  [ErrorCode.ERR_INVALID_CREDENTIALS]: {
    status: 401,
    title: 'Unauthorized',
    defaultDetail: 'Authentication failed. Verify your credentials and verification code.',
  },
  [ErrorCode.ERR_UNAUTHORIZED_ACCESS]: {
    status: 401,
    title: 'Unauthorized',
    defaultDetail: 'Session is missing, expired, or has been revoked.',
  },

  // 403 Forbidden
  [ErrorCode.ERR_ACCOUNT_FROZEN]: {
    status: 403,
    title: 'Forbidden',
    defaultDetail: 'Account is frozen. Contact bank staff for compliance clearance.',
  },
  [ErrorCode.ERR_CSRF_INVALID]: {
    status: 403,
    title: 'Forbidden',
    defaultDetail: 'CSRF verification failed.',
  },
  [ErrorCode.ERR_FORBIDDEN_RESOURCE]: {
    status: 403,
    title: 'Forbidden',
    defaultDetail: 'You do not have permission to access the requested account.',
  },
  [ErrorCode.ERR_FORBIDDEN_ROLE]: {
    status: 403,
    title: 'Forbidden',
    defaultDetail: 'Your role is not authorized to perform this administrative operation.',
  },
  [ErrorCode.ERR_STEP_UP_MFA_REQUIRED]: {
    status: 403,
    title: 'Forbidden',
    defaultDetail:
      'Step-up MFA verification is required before executing this high-value operation.',
  },

  // 404 Not Found
  [ErrorCode.ERR_NOT_FOUND]: {
    status: 404,
    title: 'Not Found',
    defaultDetail: 'Requested resource was not found.',
  },

  // 405 Method Not Allowed
  [ErrorCode.ERR_METHOD_NOT_ALLOWED]: {
    status: 405,
    title: 'Method Not Allowed',
    defaultDetail: 'HTTP method is not allowed for this endpoint.',
  },

  // 409 Conflict
  [ErrorCode.ERR_ACCOUNT_STATE_INVALID]: {
    status: 409,
    title: 'Conflict',
    defaultDetail: 'Account is not active and cannot process financial transactions.',
  },
  [ErrorCode.ERR_CONCURRENT_TX_CONFLICT]: {
    status: 409,
    title: 'Conflict',
    defaultDetail:
      'Transaction conflicted with a concurrent update. Retry with the same idempotency key.',
  },
  [ErrorCode.ERR_CONFLICT]: {
    status: 409,
    title: 'Conflict',
    defaultDetail: 'Request conflicts with the current state of the resource.',
  },
  [ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH]: {
    status: 409,
    title: 'Conflict',
    defaultDetail: 'X-Idempotency-Key was previously used with a different request payload.',
  },

  // 412 Precondition Failed
  [ErrorCode.ERR_PRECONDITION_FAILED]: {
    status: 412,
    title: 'Precondition Failed',
    defaultDetail: 'Resource version does not match If-Match header; refresh and retry.',
  },

  // 413 Payload Too Large
  [ErrorCode.ERR_PAYLOAD_TOO_LARGE]: {
    status: 413,
    title: 'Payload Too Large',
    defaultDetail: 'Request payload exceeds the maximum allowed size.',
  },

  // 415 Unsupported Media Type
  [ErrorCode.ERR_UNSUPPORTED_MEDIA_TYPE]: {
    status: 415,
    title: 'Unsupported Media Type',
    defaultDetail: 'Unsupported media type.',
  },

  // 422 Unprocessable Entity
  [ErrorCode.ERR_DAILY_LIMIT_EXCEEDED]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Transaction exceeds the daily limit for this operation.',
  },
  [ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail:
      'Deposits exceeding $50,000.00 require staff verification and AML compliance review.',
  },
  [ErrorCode.ERR_INSUFFICIENT_FUNDS]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Available balance and overdraft limit are insufficient.',
  },
  [ErrorCode.ERR_INVALID_AMOUNT]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Amount must be positive with at most 2 decimal places.',
  },
  [ErrorCode.ERR_INVALID_DATE_RANGE]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Report start date must be earlier than or equal to end date.',
  },
  [ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Deposit amount must be positive with at most 2 decimal places.',
  },
  [ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Destination account is unavailable for transfers.',
  },
  [ErrorCode.ERR_INVALID_MERCHANT]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Merchant or biller is not registered or is currently inactive.',
  },
  [ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Risk evaluation requires manual staff KYC review before account creation.',
  },
  [ErrorCode.ERR_MIN_BALANCE_FLOOR]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Savings account requires an opening deposit of at least $100.00.',
  },
  [ErrorCode.ERR_PASSWORD_REUSE_NOT_ALLOWED]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'New password cannot match any of your last 5 passwords.',
  },
  [ErrorCode.ERR_PAYMENT_DECLINED]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Payment was declined by the external payment gateway.',
  },
  [ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail:
      'Outbound transactions are capped at $200.00/day during the 24-hour MFA cooldown.',
  },
  [ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Trust tier is not eligible for a Current Account with overdraft privileges.',
  },
  [ErrorCode.ERR_SELF_TRANSFER_NOT_ALLOWED]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Source and destination accounts must be different.',
  },
  [ErrorCode.ERR_VALIDATION_FAILED]: {
    status: 422,
    title: 'Unprocessable Entity',
    defaultDetail: 'Request validation failed.',
  },

  // 423 Locked
  [ErrorCode.ERR_ACCOUNT_LOCKED]: {
    status: 423,
    title: 'Locked',
    defaultDetail: 'Account is temporarily locked for 15 minutes after repeated failed attempts.',
  },

  // 428 Precondition Required
  [ErrorCode.ERR_PRECONDITION_REQUIRED]: {
    status: 428,
    title: 'Precondition Required',
    defaultDetail: 'Header If-Match with a strong ETag is required for this mutation.',
  },

  // 429 Too Many Requests
  [ErrorCode.ERR_RATE_LIMITED]: {
    status: 429,
    title: 'Too Many Requests',
    defaultDetail: 'Rate limit exceeded. Retry after the duration specified in Retry-After.',
  },

  // 500 Internal Server Error
  [ErrorCode.ERR_INTERNAL]: {
    status: 500,
    title: 'Internal Server Error',
    defaultDetail: 'An unexpected error occurred. Quote requestId when contacting support.',
  },
  [ErrorCode.ERR_TX_ROLLBACK]: {
    status: 500,
    title: 'Internal Server Error',
    defaultDetail: 'Transaction could not be completed and was safely rolled back.',
  },

  // 504 Gateway Timeout
  [ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT]: {
    status: 504,
    title: 'Gateway Timeout',
    defaultDetail:
      'External payment gateway did not respond in time; any pending hold has been released.',
  },
}

export const ERROR_HTTP_STATUS: Readonly<Record<ErrorCodeValue, number>> = Object.fromEntries(
  Object.entries(ERROR_CATALOG).map(([code, entry]) => [code, entry.status]),
) as Readonly<Record<ErrorCodeValue, number>>
