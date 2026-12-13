import { relations } from 'drizzle-orm'

import { elNrpSnapshots } from './el-nrp-snapshots.js'
import { riskEvaluations } from './risk-evaluations.js'
import { trustProfiles } from './trust-profiles.js'

export const trustProfilesRelations = relations(trustProfiles, ({ many }) => ({
  riskEvaluations: many(riskEvaluations),
  elNrpSnapshots: many(elNrpSnapshots),
}))

export const riskEvaluationsRelations = relations(riskEvaluations, ({ one }) => ({
  trustProfile: one(trustProfiles, {
    fields: [riskEvaluations.riskProfileId],
    references: [trustProfiles.riskProfileId],
  }),
}))

export const elNrpSnapshotsRelations = relations(elNrpSnapshots, ({ one }) => ({
  trustProfile: one(trustProfiles, {
    fields: [elNrpSnapshots.riskProfileId],
    references: [trustProfiles.riskProfileId],
  }),
}))
