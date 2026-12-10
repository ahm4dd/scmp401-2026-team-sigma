import { z } from 'zod'

export const roleSchema = z.enum(['CUSTOMER', 'BANK_STAFF', 'ADMIN_AUDITOR']).meta({
  description: 'RBAC actor role (SR-4.1).',
  examples: ['CUSTOMER'],
})

export const userAuthStatusSchema = z.enum(['ACTIVE', 'LOCKED', 'FROZEN']).meta({
  description: 'Authentication lifecycle status of a user.',
  examples: ['ACTIVE'],
})

export const accountTypeSchema = z.enum(['CURRENT', 'SAVINGS']).meta({
  description: 'Bank account product type.',
  examples: ['CURRENT'],
})

export const accountStatusSchema = z.enum(['ACTIVE', 'FROZEN', 'CLOSED']).meta({
  description: 'Operational status of a bank account.',
  examples: ['ACTIVE'],
})

export const riskTierSchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).meta({
  description: 'Trust-score derived risk tier (SR-2.1).',
  examples: ['LOW'],
})

export const transactionTypeSchema = z
  .enum(['DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'PAYMENT', 'INTEREST'])
  .meta({
    description: 'Ledger transaction category.',
    examples: ['TRANSFER'],
  })

export const transactionStatusSchema = z
  .enum(['PENDING_SETTLEMENT', 'COMPLETED', 'FAILED', 'REVERSED'])
  .meta({
    description: 'Ledger transaction settlement state.',
    examples: ['COMPLETED'],
  })

export const journalEntrySideSchema = z.enum(['DEBIT', 'CREDIT']).meta({
  description: 'Double-entry journal leg side.',
  examples: ['DEBIT'],
})

export const auditOutcomeSchema = z.enum(['SUCCESS', 'FAILURE']).meta({
  description: 'Outcome recorded in the tamper-evident audit log.',
  examples: ['SUCCESS'],
})

export const outboxStatusSchema = z.enum(['PENDING', 'PROCESSED', 'FAILED']).meta({
  description: 'Transactional outbox delivery state.',
  examples: ['PENDING'],
})

export const reportFormatSchema = z.enum(['json', 'csv', 'pdf']).meta({
  description: 'Requested export format for administrative reports.',
  examples: ['json'],
})

export type RoleValue = z.infer<typeof roleSchema>
export type UserAuthStatus = z.infer<typeof userAuthStatusSchema>
export type AccountType = z.infer<typeof accountTypeSchema>
export type AccountStatus = z.infer<typeof accountStatusSchema>
export type RiskTier = z.infer<typeof riskTierSchema>
export type TransactionType = z.infer<typeof transactionTypeSchema>
export type TransactionStatus = z.infer<typeof transactionStatusSchema>
export type JournalEntrySide = z.infer<typeof journalEntrySideSchema>
export type AuditOutcome = z.infer<typeof auditOutcomeSchema>
export type OutboxStatus = z.infer<typeof outboxStatusSchema>
export type ReportFormat = z.infer<typeof reportFormatSchema>
