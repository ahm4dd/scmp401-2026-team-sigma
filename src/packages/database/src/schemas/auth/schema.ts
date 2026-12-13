import { pgSchema } from 'drizzle-orm/pg-core'

/**
 * Auth schema namespace (ADR 0003).
 */
export const authSchema = pgSchema('auth_schema')

export const roleEnum = authSchema.enum('role_enum', ['CUSTOMER', 'BANK_STAFF', 'ADMIN_AUDITOR'])

export const userAuthStatusEnum = authSchema.enum('user_auth_status_enum', [
  'ACTIVE',
  'LOCKED',
  'FROZEN',
])
