import { relations } from 'drizzle-orm'

import { mfaBackupCodes } from './mfa-backup-codes.js'
import { mfaFactors } from './mfa-factors.js'
import { passwordHistory } from './password-history.js'
import { recoveryTokens } from './recovery-tokens.js'
import { sessions } from './sessions.js'
import { users } from './users.js'

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
  mfaFactors: many(mfaFactors),
  passwordHistory: many(passwordHistory),
  recoveryTokens: many(recoveryTokens),
  mfaBackupCodes: many(mfaBackupCodes),
}))

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.userId],
  }),
}))

export const mfaFactorsRelations = relations(mfaFactors, ({ one }) => ({
  user: one(users, {
    fields: [mfaFactors.userId],
    references: [users.userId],
  }),
}))

export const passwordHistoryRelations = relations(passwordHistory, ({ one }) => ({
  user: one(users, {
    fields: [passwordHistory.userId],
    references: [users.userId],
  }),
}))

export const recoveryTokensRelations = relations(recoveryTokens, ({ one }) => ({
  user: one(users, {
    fields: [recoveryTokens.userId],
    references: [users.userId],
  }),
}))

export const mfaBackupCodesRelations = relations(mfaBackupCodes, ({ one }) => ({
  user: one(users, {
    fields: [mfaBackupCodes.userId],
    references: [users.userId],
  }),
}))
