import { SEEDED_USERS } from './auth.fixtures.js'

import type { components } from '@workspace/api-types'

type AccountResponse = components['schemas']['AccountResponse']
type AccountListResponse = components['schemas']['AccountListResponse']
type MerchantSummary = components['schemas']['MerchantSummary']
type MerchantListResponse = components['schemas']['MerchantListResponse']
type TransactionHistoryItem = components['schemas']['TransactionHistoryItem']
type TransactionHistoryResponse = components['schemas']['TransactionHistoryResponse']
type DepositResponse = components['schemas']['DepositResponse']
type WithdrawalResponse = components['schemas']['WithdrawalResponse']
type TransferResponse = components['schemas']['TransferResponse']
type PaymentResponse = components['schemas']['PaymentResponse']
type StepUpMfaResponse = components['schemas']['StepUpMfaResponse']

/**
 * Exact `docs/database/seed.sql` accounts and merchants for MSW v3 integration tests.
 */
export const SEEDED_ACCOUNTS = {
  aliceCurrent: {
    accountId: '550e8400-e29b-41d4-a716-446655440000',
    accountNumber: 'SIGMA-000001',
    userId: SEEDED_USERS.alice.userId,
    accountType: 'CURRENT',
    accountStatus: 'ACTIVE',
    currency: 'USD',
    balance: '1250.0000',
    availableBalance: '1750.0000',
    overdraftLimit: '500.0000',
    minBalanceFloor: '0.0000',
    interestRate: '0.0000',
    trustTier: 'LOW',
    version: 2,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  bobSavings: {
    accountId: '660e8400-e29b-41d4-a716-446655440001',
    accountNumber: 'SIGMA-000002',
    userId: SEEDED_USERS.bob.userId,
    accountType: 'SAVINGS',
    accountStatus: 'ACTIVE',
    currency: 'USD',
    balance: '500.0000',
    availableBalance: '400.0000',
    overdraftLimit: '0.0000',
    minBalanceFloor: '100.0000',
    interestRate: '0.0250',
    trustTier: 'HIGH',
    version: 2,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
} as const satisfies Record<string, AccountResponse>

export const SEEDED_MERCHANTS = {
  metroElectric: {
    merchantId: '990e8400-e29b-41d4-a716-446655440004',
    merchantCode: 'UTIL-POWER-01',
    name: 'Metro Electric Utility',
    category: 'UTILITIES',
    feeAmount: '0.0000',
    currency: 'USD',
    active: true,
  },
  sigmaFiber: {
    merchantId: '990e8400-e29b-41d4-a716-446655440005',
    merchantCode: 'TELECOM-FIBER-01',
    name: 'Sigma Fiber Telecom',
    category: 'TELECOM',
    feeAmount: '1.5000',
    currency: 'USD',
    active: true,
  },
  cityWater: {
    merchantId: '990e8400-e29b-41d4-a716-446655440006',
    merchantCode: 'UTIL-WATER-01',
    name: 'City Water Works',
    category: 'UTILITIES',
    feeAmount: '0.0000',
    currency: 'USD',
    active: true,
  },
} as const satisfies Record<string, MerchantSummary>

export const SEEDED_TRANSACTIONS: readonly TransactionHistoryItem[] = [
  {
    transactionId: '550e8400-d000-41d4-a716-446655440000',
    fromAccountId: null,
    toAccountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    merchantId: null,
    invoiceReference: null,
    amount: '1250.0000',
    feeAmount: '0.0000',
    totalAmount: '1250.0000',
    currency: 'USD',
    transactionType: 'DEPOSIT',
    status: 'COMPLETED',
    referenceNote: 'OPENING_BALANCE',
    amlFlagged: false,
    balanceAfter: '1250.0000',
    createdAt: '2026-12-01T00:00:00.000Z',
    settledAt: '2026-12-01T00:00:00.000Z',
  },
  {
    transactionId: '770e8400-e29b-41d4-a716-446655440002',
    fromAccountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    toAccountId: SEEDED_ACCOUNTS.bobSavings.accountId,
    merchantId: null,
    invoiceReference: null,
    amount: '250.0000',
    feeAmount: '0.0000',
    totalAmount: '250.0000',
    currency: 'USD',
    transactionType: 'TRANSFER',
    status: 'COMPLETED',
    referenceNote: 'Invoice settlement #42',
    amlFlagged: false,
    balanceAfter: '1000.0000',
    createdAt: '2026-12-10T15:30:00.000Z',
    settledAt: '2026-12-10T15:30:00.000Z',
  },
  {
    transactionId: 'aa0e8400-e29b-41d4-a716-446655440005',
    fromAccountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    toAccountId: null,
    merchantId: SEEDED_MERCHANTS.sigmaFiber.merchantId,
    invoiceReference: 'INV-2026-12-88412',
    amount: '100.0000',
    feeAmount: '1.5000',
    totalAmount: '101.5000',
    currency: 'USD',
    transactionType: 'PAYMENT',
    status: 'COMPLETED',
    referenceNote: null,
    amlFlagged: false,
    balanceAfter: '898.5000',
    createdAt: '2026-12-11T09:15:00.000Z',
    settledAt: '2026-12-11T09:15:00.000Z',
  },
]

export function createAccountListResponse(
  accounts: readonly AccountResponse[] = [SEEDED_ACCOUNTS.aliceCurrent],
): AccountListResponse {
  return {
    object: 'list',
    data: [...accounts],
    page: 1,
    pageSize: 100,
    total: accounts.length,
    hasMore: false,
  }
}

export function createMerchantListResponse(
  merchants: readonly MerchantSummary[] = [
    SEEDED_MERCHANTS.metroElectric,
    SEEDED_MERCHANTS.sigmaFiber,
    SEEDED_MERCHANTS.cityWater,
  ],
): MerchantListResponse {
  return {
    object: 'list',
    data: [...merchants],
    page: 1,
    pageSize: 100,
    total: merchants.length,
    hasMore: false,
  }
}

export function createTransactionHistoryResponse(
  items: readonly TransactionHistoryItem[] = SEEDED_TRANSACTIONS,
  options?: { readonly nextCursor?: string | null; readonly hasMore?: boolean },
): TransactionHistoryResponse {
  return {
    object: 'list',
    data: [...items],
    nextCursor: options?.nextCursor ?? null,
    hasMore: options?.hasMore ?? false,
  }
}

export function createDepositResponse(overrides?: Partial<DepositResponse>): DepositResponse {
  return {
    transactionId: '550e8400-d111-41d4-a716-446655440010',
    accountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    transactionType: 'DEPOSIT',
    status: 'COMPLETED',
    amount: '250.0000',
    currency: 'USD',
    balanceAfter: '1500.0000',
    amlFlagged: false,
    referenceNote: 'Payroll deposit',
    createdAt: '2026-12-12T10:00:00.000Z',
    ...overrides,
  }
}

export function createWithdrawalResponse(
  overrides?: Partial<WithdrawalResponse>,
): WithdrawalResponse {
  return {
    transactionId: '550e8400-d222-41d4-a716-446655440011',
    accountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    transactionType: 'WITHDRAWAL',
    status: 'COMPLETED',
    amount: '100.0000',
    currency: 'USD',
    balanceAfter: '1150.0000',
    amlFlagged: false,
    referenceNote: 'ATM withdrawal',
    createdAt: '2026-12-12T10:05:00.000Z',
    ...overrides,
  }
}

export function createTransferResponse(overrides?: Partial<TransferResponse>): TransferResponse {
  return {
    transferId: '770e8400-e29b-41d4-a716-446655440002',
    transactionId: '770e8400-e29b-41d4-a716-446655440002',
    fromAccountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    toAccountId: SEEDED_ACCOUNTS.bobSavings.accountId,
    transactionType: 'TRANSFER',
    status: 'COMPLETED',
    amount: '250.0000',
    currency: 'USD',
    balanceAfter: '1000.0000',
    amlFlagged: false,
    referenceNote: 'Invoice settlement #42',
    createdAt: '2026-12-12T12:00:00.000Z',
    ...overrides,
  }
}

export function createPaymentResponse(overrides?: Partial<PaymentResponse>): PaymentResponse {
  return {
    paymentId: '880e8400-e29b-41d4-a716-446655440003',
    transactionId: 'aa0e8400-e29b-41d4-a716-446655440005',
    fromAccountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    merchantId: SEEDED_MERCHANTS.sigmaFiber.merchantId,
    merchantName: SEEDED_MERCHANTS.sigmaFiber.name,
    invoiceReference: 'INV-2026-12-88412',
    transactionType: 'PAYMENT',
    status: 'COMPLETED',
    amount: '100.0000',
    feeAmount: '1.5000',
    totalAmount: '101.5000',
    currency: 'USD',
    balanceAfter: '1148.5000',
    amlFlagged: false,
    createdAt: '2026-12-12T12:15:00.000Z',
    settledAt: '2026-12-12T12:15:01.000Z',
    ...overrides,
  }
}

export function createStepUpMfaResponse(overrides?: Partial<StepUpMfaResponse>): StepUpMfaResponse {
  return {
    stepUpToken: 'stp_01JFD0K4X7Z9Q2M8N5P3R6T1V0',
    action: 'TRANSFER',
    expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    ...overrides,
  }
}
