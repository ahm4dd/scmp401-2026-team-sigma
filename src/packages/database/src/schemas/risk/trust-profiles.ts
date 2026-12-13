import { sql } from 'drizzle-orm'
import {
  boolean,
  char,
  check,
  integer,
  numeric,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'

import { riskSchema, riskTierEnum } from './schema.js'

export const trustProfiles = riskSchema.table(
  'trust_profiles',
  {
    riskProfileId: uuid('risk_profile_id').primaryKey().defaultRandom(),
    // Logical cross-schema reference to auth_schema.users(user_id) (ADR 0003)
    userId: uuid('user_id').notNull(),
    trustScore: integer('trust_score').notNull(),
    riskTier: riskTierEnum('risk_tier').notNull(),
    kycScore: integer('kyc_score').notNull(),
    creditScore: integer('credit_score').notNull(),
    tenureScore: integer('tenure_score').notNull(),
    penaltyFlags: integer('penalty_flags').notNull().default(0),
    probabilityOfDefault: numeric('probability_of_default', { precision: 6, scale: 4 }).notNull(),
    lossGivenDefault: numeric('loss_given_default', { precision: 6, scale: 4 })
      .notNull()
      .default('0.7500'),
    consecutiveNegativeCycles: integer('consecutive_negative_cycles').notNull().default(0),
    overdraftSuspended: boolean('overdraft_suspended').notNull().default(false),
    // Last UTC calendar-month billing cycle (YYYY-MM) folded into the NRP streak (SR-2.4, #68).
    // NULL until the first billing-cycle evaluation; makes re-evaluation of a cycle a no-op.
    lastEvaluatedCycle: char('last_evaluated_cycle', { length: 7 }),
    version: integer('version').notNull().default(1),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_trust_profiles_user_id').on(table.userId),
    check('chk_trust_profiles_trust_score_range', sql`${table.trustScore} BETWEEN 0 AND 100`),
    check('chk_trust_profiles_kyc_score_range', sql`${table.kycScore} BETWEEN 0 AND 40`),
    check('chk_trust_profiles_credit_score_range', sql`${table.creditScore} BETWEEN 0 AND 35`),
    check('chk_trust_profiles_tenure_score_range', sql`${table.tenureScore} BETWEEN 0 AND 25`),
    check('chk_trust_profiles_penalty_flags_non_negative', sql`${table.penaltyFlags} >= 0`),
    check(
      'chk_trust_profiles_pd_valid',
      sql`${table.probabilityOfDefault} IN (0.0200, 0.1000, 0.2500, 0.5000)`,
    ),
    check('chk_trust_profiles_lgd_fixed', sql`${table.lossGivenDefault} = 0.7500`),
    check(
      'chk_trust_profiles_negative_cycles_non_negative',
      sql`${table.consecutiveNegativeCycles} >= 0`,
    ),
    check('chk_trust_profiles_version_positive', sql`${table.version} >= 1`),
    check(
      'chk_trust_profiles_last_evaluated_cycle_format',
      sql`${table.lastEvaluatedCycle} IS NULL OR ${table.lastEvaluatedCycle} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`,
    ),
  ],
)

export type TrustProfileRow = typeof trustProfiles.$inferSelect
export type NewTrustProfileRow = typeof trustProfiles.$inferInsert
