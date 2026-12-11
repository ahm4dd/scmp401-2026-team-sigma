import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

import { ERROR_CATALOG, ERROR_HTTP_STATUS, ErrorCode } from './error-code.js'

const OPENAPI_PATH = resolve(import.meta.dirname, '../../../../../../../docs/ui-ux/openapi.yaml')

describe('frozen error catalog (ADR 0002, S3-02, #107)', () => {
  it('contains all 41 frozen canonical ERR_* codes with valid HTTP statuses', () => {
    const codes = Object.values(ErrorCode)
    expect(codes).toHaveLength(41)
    expect(Object.keys(ERROR_CATALOG)).toHaveLength(41)
    expect(Object.keys(ERROR_HTTP_STATUS)).toHaveLength(41)

    for (const code of codes) {
      const entry = ERROR_CATALOG[code]
      expect(entry.status).toBeGreaterThanOrEqual(400)
      expect(entry.status).toBeLessThanOrEqual(599)
      expect(entry.title.length).toBeGreaterThan(0)
      expect(entry.defaultDetail.length).toBeGreaterThan(0)
      expect(ERROR_HTTP_STATUS[code]).toBe(entry.status)
    }
  })

  it('maintains 1:1 bijection with docs/ui-ux/openapi.yaml components.schemas.ErrorCode', () => {
    const doc = parseYaml(readFileSync(OPENAPI_PATH, 'utf8')) as {
      components: { schemas: { ErrorCode: { enum: string[] } } }
    }
    const openApiCodes = doc.components.schemas.ErrorCode.enum
    const codeValues = Object.values(ErrorCode)

    expect(openApiCodes).toHaveLength(codeValues.length)
    expect([...openApiCodes].toSorted()).toEqual([...codeValues].toSorted())
  })

  it('preserves key frozen status mappings including RFC 9110 protocol codes', () => {
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_BAD_REQUEST]).toBe(400)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_METHOD_NOT_ALLOWED]).toBe(405)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_CONFLICT]).toBe(409)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_PAYLOAD_TOO_LARGE]).toBe(413)
    expect(ERROR_HTTP_STATUS[ErrorCode.ERR_UNSUPPORTED_MEDIA_TYPE]).toBe(415)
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
