import { describe, expect, it } from 'vitest'

import { ERROR_CATALOG, ERROR_HTTP_STATUS, ErrorCode } from './error-code.js'

describe('frozen error catalog (ADR 0002, S3-02)', () => {
  it('contains all 36 frozen canonical ERR_* codes with valid HTTP statuses', () => {
    const codes = Object.values(ErrorCode)
    expect(codes).toHaveLength(36)
    expect(Object.keys(ERROR_CATALOG)).toHaveLength(36)
    expect(Object.keys(ERROR_HTTP_STATUS)).toHaveLength(36)

    for (const code of codes) {
      const entry = ERROR_CATALOG[code]
      expect(entry.status).toBeGreaterThanOrEqual(400)
      expect(entry.status).toBeLessThanOrEqual(599)
      expect(entry.title.length).toBeGreaterThan(0)
      expect(entry.defaultDetail.length).toBeGreaterThan(0)
      expect(ERROR_HTTP_STATUS[code]).toBe(entry.status)
    }
  })

  it('preserves key frozen status mappings', () => {
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_ACCOUNT_LOCKED]).toBe(423)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_ACCOUNT_STATE_INVALID]).toBe(409)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH]).toBe(409)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_RECOVERY_TOKEN_INVALID]).toBe(400)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT]).toBe(504)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_STEP_UP_MFA_REQUIRED]).toBe(403)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED]).toBe(422)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_PASSWORD_REUSE_NOT_ALLOWED]).toBe(422)
  })
})
