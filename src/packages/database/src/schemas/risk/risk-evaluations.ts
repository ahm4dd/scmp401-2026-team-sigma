import { desc, sql } from 'drizzle-orm'
import {
  check,
  foreignKey,
  index,
  integer,
  numeric,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

import { riskSchema, riskTierEnum } from './schema.js'
import { trustProfiles } from './trust-profiles.js'

export const riskEvaluations = riskSchema.table(
  'risk_evaluations',
  {
    evaluationId: uuid('evaluation_id').primaryKey().defaultRandom(),
    riskProfileId: uuid('risk_profile_id').notNull(),
    // Logical cross-schema references to auth_schema.users & accounts_schema.accounts (ADR 0003)
    userId: uuid('user_id').notNull(),
    accountId: uuid('account_id'),
    triggerReason: varchar('trigger_reason', { length: 64 }).notNull(),
    kycScore: integer('kyc_score').notNull(),
    creditScore: integer('credit_score').notNull(),
    tenureScore: integer('tenure_score').notNull(),
    penaltyFlags: integer('penalty_flags').notNull(),
    trustScore: integer('trust_score').notNull(),
    riskTier: riskTierEnum('risk_tier').notNull(),
    assignedOverdraftLimit: numeric('assigned_overdraft_limit', {
      precision: 19,
      scale: 4,
    }).notNull(),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Explicit name <= 63 bytes to avoid PostgreSQL identifier truncation (F25).
    foreignKey({
      name: 'fk_risk_evaluations_risk_profile_id',
      columns: [table.riskProfileId],
      foreignColumns: [trustProfiles.riskProfileId],
    }).onDelete('restrict'),
    check('chk_risk_evaluations_trust_score_range', sql`${table.trustScore} BETWEEN 0 AND 100`),
    check('chk_risk_evaluations_kyc_score_range', sql`${table.kycScore} BETWEEN 0 AND 40`),
    check('chk_risk_evaluations_credit_score_range', sql`${table.creditScore} BETWEEN 0 AND 35`),
    check('chk_risk_evaluations_tenure_score_range', sql`${table.tenureScore} BETWEEN 0 AND 25`),
    check('chk_risk_evaluations_penalty_flags_non_negative', sql`${table.penaltyFlags} >= 0`),
    check(
      'chk_risk_evaluations_assigned_overdraft_non_negative',
      sql`${table.assignedOverdraftLimit} >= 0`,
    ),
    index('idx_risk_evaluations_user_evaluated').on(table.userId, desc(table.evaluatedAt)),
  ],
)

export type RiskEvaluationRow = typeof riskEvaluations.$inferSelect
export type NewRiskEvaluationRow = typeof riskEvaluations.$inferInsert
