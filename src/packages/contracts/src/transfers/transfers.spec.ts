import { describe, expect, it } from 'vitest'

import {
  createTransferRequestSchema,
  transferIdParamSchema,
  transferResponseSchema,
} from './index.js'

const ACCOUNT_A = '550e8400-e29b-41d4-a716-446655440000'
const ACCOUNT_B = '660e8400-e29b-41d4-a716-446655440001'
const TRANSFER_ID = '770e8400-e29b-41d4-a716-446655440002'

describe('transfers contract schemas', () => {
  describe('createTransferRequestSchema', () => {
    it('accepts valid transfer payloads including high-value boundary amounts', () => {
      expect(
        createTransferRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          toAccountId: ACCOUNT_B,
          amount: '2500.00',
          referenceNote: 'Monthly savings allocation',
        }).success,
      ).toBe(true)

      expect(
        createTransferRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          toAccountId: ACCOUNT_B,
          amount: '2500.01',
        }).success,
      ).toBe(true)

      expect(
        createTransferRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          toAccountNumber: 'SIGMA-000002',
          amount: '2500.01',
        }).success,
      ).toBe(true)
    })

    it('enforces strict XOR between toAccountId and toAccountNumber', () => {
      expect(
        createTransferRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          amount: '100.00',
        }).success,
      ).toBe(false)

      expect(
        createTransferRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          toAccountId: ACCOUNT_B,
          toAccountNumber: 'SIGMA-000002',
          amount: '100.00',
        }).success,
      ).toBe(false)

      expect(
        createTransferRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          toAccountNumber: 'SIGMA',
          amount: '100.00',
        }).success,
      ).toBe(false)
    })

    it('rejects unknown keys, numeric money, and malformed UUIDs', () => {
      expect(
        createTransferRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          toAccountId: ACCOUNT_B,
          amount: '100.00',
          stepUpApproved: true,
        }).success,
      ).toBe(false)

      expect(
        createTransferRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          toAccountId: ACCOUNT_B,
          amount: 100,
        }).success,
      ).toBe(false)

      expect(
        createTransferRequestSchema.safeParse({
          fromAccountId: 'bad-id',
          toAccountId: ACCOUNT_B,
          amount: '100.00',
        }).success,
      ).toBe(false)
    })
  })

  describe('transferIdParamSchema and transferResponseSchema', () => {
    it('validates path param and canonical transfer receipt', () => {
      expect(transferIdParamSchema.safeParse({ transferId: TRANSFER_ID }).success).toBe(true)

      expect(
        transferResponseSchema.safeParse({
          transferId: TRANSFER_ID,
          transactionId: TRANSFER_ID,
          fromAccountId: ACCOUNT_A,
          toAccountId: ACCOUNT_B,
          transactionType: 'TRANSFER',
          status: 'COMPLETED',
          amount: '250.0000',
          currency: 'USD',
          balanceAfter: '1000.0000',
          amlFlagged: false,
          referenceNote: 'Invoice settlement #42',
          createdAt: '2026-12-10T18:30:00.000Z',
        }).success,
      ).toBe(true)

      expect(
        transferResponseSchema.safeParse({
          transferId: TRANSFER_ID,
          transactionId: TRANSFER_ID,
          fromAccountId: ACCOUNT_A,
          toAccountId: ACCOUNT_B,
          transactionType: 'TRANSFER',
          status: 'COMPLETED',
          amount: '250.0000',
          currency: 'USD',
          balanceAfter: null,
          amlFlagged: false,
          referenceNote: null,
          createdAt: '2026-12-10T18:30:00.000Z',
        }).success,
      ).toBe(true)
    })
  })
})
