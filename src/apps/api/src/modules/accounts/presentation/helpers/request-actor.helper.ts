import { ProblemException } from '@/app/errors/problem-exception.js'
import { generateRequestId, REQUEST_ID_HEADER } from '@/app/request-context/request-id.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { Request } from 'express'

export interface AuthenticatedActor {
  readonly userId: string
  readonly role: RoleValue
}

const VALID_ROLES: ReadonlySet<string> = new Set([
  Role.CUSTOMER,
  Role.BANK_STAFF,
  Role.ADMIN_AUDITOR,
])

function isAuthenticatedUserPayload(value: unknown): value is { userId: string; role: RoleValue } {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    typeof record['userId'] === 'string' &&
    record['userId'].trim().length > 0 &&
    typeof record['role'] === 'string' &&
    VALID_ROLES.has(record['role'])
  )
}

export function extractAuthenticatedActor(request: Request): AuthenticatedActor {
  const candidate = (request as Request & { user?: unknown }).user
  if (!isAuthenticatedUserPayload(candidate)) {
    throw new ProblemException(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
  }
  return {
    userId: candidate.userId,
    role: candidate.role,
  }
}

export function extractRequestId(request: Request): string {
  const header = request.headers[REQUEST_ID_HEADER]
  if (typeof header === 'string' && header.trim().length > 0) {
    return header.slice(0, 64)
  }
  return generateRequestId()
}
