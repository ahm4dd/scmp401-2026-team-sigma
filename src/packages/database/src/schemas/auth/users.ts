import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  integer,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

import { authSchema, roleEnum, userAuthStatusEnum } from './schema.js'

export const users = authSchema.table(
  'users',
  {
    userId: uuid('user_id').primaryKey().defaultRandom(),
    email: varchar('email', { length: 255 }).notNull(),
    fullName: varchar('full_name', { length: 120 }).notNull(),
    // AES-256-GCM ciphertext (`v1:<iv>:<tag>:<ciphertext>`), matching kyc_id_encrypted (F13).
    phoneNumber: text('phone_number').notNull(),
    // BCrypt cost-12 hash (60 chars); password input is capped at 72 UTF-8 bytes (F13).
    passwordHash: varchar('password_hash', { length: 72 }).notNull(),
    role: roleEnum('role').notNull(),
    authStatus: userAuthStatusEnum('auth_status').notNull().default('ACTIVE'),
    mfaEnabled: boolean('mfa_enabled').notNull().default(true),
    kycVerified: boolean('kyc_verified').notNull().default(false),
    kycIdEncrypted: text('kyc_id_encrypted'),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    firstFailedLoginAt: timestamp('first_failed_login_at', { withTimezone: true }),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    recoveryCooldownUntil: timestamp('recovery_cooldown_until', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    // Per-user failed recovery counter for UC-08 (> 3 failed recovery attempts, F26).
    failedRecoveryCount: integer('failed_recovery_count').notNull().default(0),
  },
  (table) => [
    unique('uq_users_email').on(table.email),
    check('chk_users_email_lowercase', sql`${table.email} = lower(${table.email})`),
    check('chk_users_failed_login_count_non_negative', sql`${table.failedLoginCount} >= 0`),
    check('chk_users_failed_recovery_count_non_negative', sql`${table.failedRecoveryCount} >= 0`),
    check('chk_users_version_positive', sql`${table.version} >= 1`),
  ],
)

export type UserRow = typeof users.$inferSelect
export type NewUserRow = typeof users.$inferInsert
