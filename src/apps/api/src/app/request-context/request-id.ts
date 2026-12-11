/**
 * Request-id policy (Rule 02, issue #75).
 *
 * The id ends up in `audit_schema.audit_logs.request_id` and
 * `audit_schema.login_logs.request_id`, both `varchar(64)`. A client-supplied
 * `X-Request-Id` is therefore accepted only when it is 1–64 characters of
 * `[A-Za-z0-9._:-]` (ASCII, so characters == bytes, and nothing a log line or
 * header could be forged with). Anything else is replaced by a generated id.
 */
export const REQUEST_ID_HEADER = 'x-request-id'
export const REQUEST_ID_MAX_LENGTH = 64
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/u

/** A rejected client value is logged separately, never as the correlation id. */
export const REJECTED_CLIENT_REQUEST_ID_MAX_LENGTH = 64

export interface ResolvedRequestId {
  readonly requestId: string
  readonly rejectedClientValue?: string
}

/** `req_` + UUID v4: 40 characters, within the pattern and the column width. */
export function generateRequestId(): string {
  return `req_${globalThis.crypto.randomUUID()}`
}

export function isAcceptableRequestId(value: unknown): value is string {
  return typeof value === 'string' && REQUEST_ID_PATTERN.test(value)
}

export function resolveRequestId(
  incoming: string | readonly string[] | undefined,
): ResolvedRequestId {
  if (incoming === undefined) {
    return { requestId: generateRequestId() }
  }
  if (isAcceptableRequestId(incoming)) {
    return { requestId: incoming }
  }
  const raw = typeof incoming === 'string' ? incoming : incoming.join(', ')
  return {
    requestId: generateRequestId(),
    rejectedClientValue: raw.slice(0, REJECTED_CLIENT_REQUEST_ID_MAX_LENGTH),
  }
}
