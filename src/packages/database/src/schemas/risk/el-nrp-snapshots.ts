import { desc, sql } from 'drizzle-orm'
import {
  boolean,
  char,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'

import { riskSchema, riskTierEnum } from './schema.js'
import { trustProfiles } from './trust-profiles.js'

export const elNrpSnapshots = riskSchema.table(
  'el_nrp_snapshots',
  {
    snapshotId: uuid('snapshot_id').primaryKey().defaultRandom(),
    riskProfileId: uuid('risk_profile_id').notNull(),
    // Logical cross-schema references to auth_schema.users & accounts_schema.accounts (ADR 0003)
    userId: uuid('user_id').notNull(),
    accountId: uuid('account_id').notNull(),
    billingCycle: char('billing_cycle', { length: 7 }).notNull(),
    probabilityOfDefault: numeric('probability_of_default', { precision: 6, scale: 4 }).notNull(),
    exposureAtDefault: numeric('exposure_at_default', { precision: 19, scale: 4 }).notNull(),
    lossGivenDefault: numeric('loss_given_default', { precision: 6, scale: 4 }).notNull(),
    expectedLoss: numeric('expected_loss', { precision: 19, scale: 4 }).notNull(),
    grossProfit: numeric('gross_profit', { precision: 19, scale: 4 }).notNull(),
    netRiskAdjustedProfit: numeric('net_risk_adjusted_profit', {
      precision: 19,
      scale: 4,
    }).notNull(),
    overdraftSuspended: boolean('overdraft_suspended').notNull().default(false),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).notNull().defaultNow(),
    trustScore: integer('trust_score').notNull(),
    riskTier: riskTierEnum('risk_tier').notNull(),
    consecutiveNegativeCycles: integer('consecutive_negative_cycles').notNull().default(0),
  },
  (table) => [
    unique('uq_el_nrp_snapshots_account_cycle').on(table.accountId, table.billingCycle),
    // Explicit name <= 63 bytes to avoid PostgreSQL identifier truncation (F25).
    foreignKey({
      name: 'fk_el_nrp_snapshots_risk_profile_id',
      columns: [table.riskProfileId],
      foreignColumns: [trustProfiles.riskProfileId],
    }).onDelete('restrict'),
    check(
      'chk_el_nrp_snapshots_billing_cycle_format',
      sql`${table.billingCycle} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`,
    ),
    check('chk_el_nrp_snapshots_ead_non_negative', sql`${table.exposureAtDefault} >= 0`),
    check('chk_el_nrp_snapshots_el_non_negative', sql`${table.expectedLoss} >= 0`),
    check(
      'chk_el_nrp_snapshots_pd_valid',
      sql`${table.probabilityOfDefault} IN (0.0200, 0.1000, 0.2500, 0.5000)`,
    ),
    check('chk_el_nrp_snapshots_lgd_fixed', sql`${table.lossGivenDefault} = 0.7500`),
    check(
      'chk_el_nrp_snapshots_trust_score_range',
      sql`${table.trustScore} >= 0 AND ${table.trustScore} <= 100`,
    ),
    check(
      'chk_el_nrp_snapshots_negative_cycles_non_negative',
      sql`${table.consecutiveNegativeCycles} >= 0`,
    ),
    index('idx_el_nrp_snapshots_user_cycle').on(table.userId, desc(table.billingCycle)),
  ],
)

export type ElNrpSnapshotRow = typeof elNrpSnapshots.$inferSelect
export type NewElNrpSnapshotRow = typeof elNrpSnapshots.$inferInsert
