import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ACCOUNTS_OUTBOX_EVENT_TYPE } from '@/modules/accounts/application/services/accounts-outbox.mapper.js'
import { RISK_OUTBOX_EVENT_TYPE } from '@/modules/risk/application/services/risk-outbox.mapper.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { bootApp } from './support/app-harness.js'
import {
  expectLedgerConserved,
  expectOutboxCount,
  expectOutboxEvent,
  expectProblem,
  ledgerTransactionsFor,
  responseBody,
  single,
} from './support/assertions.js'
import { createCustomer, openAccount, TRUST_COMPONENTS } from './support/fixtures.js'
import { authedPost, login } from './support/session.js'

import type { RtmHarness } from './support/app-harness.js'
import type { Session } from './support/session.js'
import type { TrustScoreComponentsInput } from '@/modules/risk/application/ports/risk-evaluation.port.js'

/**
 * Trust Score components for each tier edge (SR-2.1: `T = K + H + B - F`, K <= 40, H <= 35, B <= 25).
 * The tier is decided by `T` alone, so each edge pair differs by exactly one point of tenure.
 */
const SCORE_AT = {
  75: { kycScore: 35, creditScore: 25, tenureScore: 15 },
  74: { kycScore: 35, creditScore: 25, tenureScore: 14 },
  50: { kycScore: 30, creditScore: 10, tenureScore: 10 },
  49: { kycScore: 29, creditScore: 10, tenureScore: 10 },
  30: { kycScore: 20, creditScore: 5, tenureScore: 5 },
  29: { kycScore: 20, creditScore: 5, tenureScore: 4 },
} as const satisfies Record<number, TrustScoreComponentsInput>

interface TierEdge {
  readonly score: keyof typeof SCORE_AT
  readonly tier: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'
  readonly currentOverdraft: string | null
  readonly currentRejection: string | null
  readonly savingsAllowed: boolean
}

const TIER_EDGES: readonly TierEdge[] = [
  {
    score: 75,
    tier: 'LOW',
    currentOverdraft: '500.0000',
    currentRejection: null,
    savingsAllowed: true,
  },
  {
    score: 74,
    tier: 'MEDIUM',
    currentOverdraft: '200.0000',
    currentRejection: null,
    savingsAllowed: true,
  },
  {
    score: 50,
    tier: 'MEDIUM',
    currentOverdraft: '200.0000',
    currentRejection: null,
    savingsAllowed: true,
  },
  {
    score: 49,
    tier: 'HIGH',
    currentOverdraft: null,
    currentRejection: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED,
    savingsAllowed: true,
  },
  {
    score: 30,
    tier: 'HIGH',
    currentOverdraft: null,
    currentRejection: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED,
    savingsAllowed: true,
  },
  {
    score: 29,
    tier: 'CRITICAL',
    currentOverdraft: null,
    currentRejection: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
    savingsAllowed: false,
  },
]

describe('account creation and risk (UR-2, SR-2.1, SR-2.2, SR-2.3, DR-3, UC-02)', () => {
  let harness: RtmHarness

  beforeAll(async () => {
    harness = await bootApp({ suite: 'account-creation' })
  })

  afterAll(async () => {
    await harness.close()
  })

  async function customerAt(tag: string, trust: TrustScoreComponentsInput, kycVerified = true) {
    const user = await createCustomer(harness, { tag, trust, kycVerified })
    return login(harness, user)
  }

  function create(session: Session, body: Record<string, unknown>) {
    return authedPost(harness, session, '/api/v1/accounts', body, { idempotencyKey: null })
  }

  interface RowCounts {
    readonly accounts: number
    readonly ledgerTransactions: number
    readonly journalRows: number
    readonly createdEvents: number
  }

  /** Everything account creation could leave behind for one user. */
  async function rowsFor(userId: string): Promise<RowCounts> {
    const result = await harness.pool.query<{
      accounts: number
      ledger_transactions: number
      journal_rows: number
      created_events: number
    }>(
      `SELECT (SELECT count(*) FROM accounts_schema.accounts WHERE user_id = $1)::int AS accounts,
              (SELECT count(*) FROM ledger_schema.ledger_transactions t
                 JOIN accounts_schema.accounts a
                   ON a.account_id IN (t.source_account_id, t.destination_account_id)
                WHERE a.user_id = $1)::int AS ledger_transactions,
              (SELECT count(*) FROM ledger_schema.journal_entries j
                 JOIN accounts_schema.accounts a ON a.account_id = j.account_id
                WHERE a.user_id = $1)::int AS journal_rows,
              (SELECT count(*) FROM audit_schema.outbox_events
                WHERE event_type = $2 AND payload->'data'->>'userId' = $1::text)::int AS created_events`,
      [userId, ACCOUNTS_OUTBOX_EVENT_TYPE.ACCOUNT_CREATED],
    )
    const row = single(result.rows, 'row count result')
    return {
      accounts: row.accounts,
      ledgerTransactions: row.ledger_transactions,
      journalRows: row.journal_rows,
      createdEvents: row.created_events,
    }
  }

  async function riskProfileId(userId: string): Promise<string> {
    const result = await harness.pool.query<{ risk_profile_id: string }>(
      'SELECT risk_profile_id::text AS risk_profile_id FROM risk_schema.trust_profiles WHERE user_id = $1',
      [userId],
    )
    return single(result.rows, 'trust profile').risk_profile_id
  }

  async function storedTrust(userId: string) {
    const result = await harness.pool.query<{
      trust_score: number
      risk_tier: string
      penalty_flags: number
    }>(
      'SELECT trust_score, risk_tier::text AS risk_tier, penalty_flags FROM risk_schema.trust_profiles WHERE user_id = $1',
      [userId],
    )
    return single(result.rows, 'trust profile')
  }

  const NO_ROWS: RowCounts = {
    accounts: 0,
    ledgerTransactions: 0,
    journalRows: 0,
    createdEvents: 0,
  }

  describe('S4 Current Account tiers and L_max (SR-2.1, SR-2.2, UC-02)', () => {
    it.each(TIER_EDGES.filter((edge) => edge.currentOverdraft !== null))(
      'S4 SR-2.1 opens a Current Account for T = $score as $tier with L_max $currentOverdraft',
      async (edge) => {
        const session = await customerAt(`s4_cur_${edge.score}`, SCORE_AT[edge.score])

        const res = await create(session, { accountType: 'CURRENT' })

        expect(res.status).toBe(201)
        expect(res.headers['etag']).toMatch(/^"v\d+"$/u)
        expect(res.headers['cache-control']).toBe('no-store')
        expect(responseBody(res)).toMatchObject({
          accountType: 'CURRENT',
          trustTier: edge.tier,
          overdraftLimit: edge.currentOverdraft,
          balance: '0.0000',
          interestRate: '0.0000',
        })
        await expectOutboxEvent(harness.pool, {
          eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.ACCOUNT_CREATED,
          accountId: String(responseBody(res)['accountId']),
          outcome: 'SUCCESS',
        })
      },
    )

    it.each(TIER_EDGES.filter((edge) => edge.currentRejection !== null))(
      'S4 SR-2.1 rejects a Current Account for T = $score ($tier) with $currentRejection and leaves no rows',
      async (edge) => {
        const session = await customerAt(`s4_rej_${edge.score}`, SCORE_AT[edge.score])

        const res = await create(session, { accountType: 'CURRENT' })

        expectProblem(res, 422, String(edge.currentRejection))
        expect(await rowsFor(session.user.userId)).toEqual(NO_ROWS)
      },
    )
  })

  describe('S4 F_flags move the tier edge and the score clamps at 0 (SR-2.1, UC-02)', () => {
    it('S4 SR-2.1 lets one default or chargeback (F = 15) move an exact T = 89 to 74: MEDIUM, L_max 200.0000', async () => {
      // 35 + 30 + 24 = 89 before flags; 89 - 15 = 74, one point under the Low edge.
      const session = await customerAt('s4_flag_default', {
        kycScore: 35,
        creditScore: 30,
        tenureScore: 24,
        defaultOrChargebackCount: 1,
      })

      const res = await create(session, { accountType: 'CURRENT' })

      expect(res.status).toBe(201)
      expect(responseBody(res)).toMatchObject({ trustTier: 'MEDIUM', overdraftLimit: '200.0000' })
      expect(await storedTrust(session.user.userId)).toEqual({
        trust_score: 74,
        risk_tier: 'MEDIUM',
        penalty_flags: 15,
      })
    })

    it('S4 SR-2.1 lets one suspicious lockout (F = 10) move an exact T = 59 to 49: HIGH, so a Current Account gets ERR_RISK_THRESHOLD_EXCEEDED', async () => {
      // 30 + 15 + 14 = 59 before flags; 59 - 10 = 49, one point under the Medium edge.
      const session = await customerAt('s4_flag_lockout', {
        kycScore: 30,
        creditScore: 15,
        tenureScore: 14,
        suspiciousLockoutCount: 1,
      })

      const res = await create(session, { accountType: 'CURRENT' })

      expectProblem(res, 422, ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED)
      expect(await rowsFor(session.user.userId)).toEqual(NO_ROWS)
      expect(await storedTrust(session.user.userId)).toEqual({
        trust_score: 49,
        risk_tier: 'HIGH',
        penalty_flags: 10,
      })
    })

    it('S4 SR-2.1 clamps flags that exceed the components to T = 0: CRITICAL, ERR_KYC_MANUAL_REVIEW_REQUIRED', async () => {
      // 10 + 5 + 5 = 20 minus two defaults (30) and a lockout (10) = -20, clamped to 0.
      const session = await customerAt('s4_flag_clamp', {
        kycScore: 10,
        creditScore: 5,
        tenureScore: 5,
        defaultOrChargebackCount: 2,
        suspiciousLockoutCount: 1,
      })

      const res = await create(session, { accountType: 'CURRENT' })

      expectProblem(res, 422, ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)
      expect(await rowsFor(session.user.userId)).toEqual(NO_ROWS)
      expect(await storedTrust(session.user.userId)).toEqual({
        trust_score: 0,
        risk_tier: 'CRITICAL',
        penalty_flags: 40,
      })
    })
  })

  describe('S4 Savings, opening floor and Critical blocking (SR-2.1, SR-2.3, UC-02 4a)', () => {
    it.each(TIER_EDGES.filter((edge) => edge.savingsAllowed))(
      'S4 SR-2.1 opens a Savings Account for T = $score ($tier) with L_max 0.0000, floor 100.0000, rate 0.0250',
      async (edge) => {
        const session = await customerAt(`s4_sav_${edge.score}`, SCORE_AT[edge.score])

        const res = await create(session, { accountType: 'SAVINGS', openingDeposit: '100.00' })

        expect(res.status).toBe(201)
        expect(responseBody(res)).toMatchObject({
          accountType: 'SAVINGS',
          trustTier: edge.tier,
          overdraftLimit: '0.0000',
          minBalanceFloor: '100.0000',
          interestRate: '0.0250',
          balance: '100.0000',
          availableBalance: '0.0000',
        })
      },
    )

    it('S4 SR-2.1 blocks both account types for T = 29 (Critical) with ERR_KYC_MANUAL_REVIEW_REQUIRED, audited for staff review', async () => {
      const session = await customerAt('s4_critical', SCORE_AT[29])

      const savings = await create(session, { accountType: 'SAVINGS', openingDeposit: '250.00' })
      const current = await create(session, { accountType: 'CURRENT' })

      expectProblem(savings, 422, ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)
      expectProblem(current, 422, ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)
      expect(await rowsFor(session.user.userId)).toEqual(NO_ROWS)
      await expectOutboxCount(
        harness.pool,
        {
          eventType: RISK_OUTBOX_EVENT_TYPE.KYC_MANUAL_REVIEW_REQUIRED,
          aggregateId: await riskProfileId(session.user.userId),
          outcome: 'FAILURE',
          reasonCode: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
        },
        2,
      )
    })

    it('S4 SR-2.3 accepts a Savings opening deposit of 100.00 and rejects 99.99 with ERR_MIN_BALANCE_FLOOR and no rows', async () => {
      const session = await customerAt('s4_floor', TRUST_COMPONENTS.HIGH)

      const below = await create(session, { accountType: 'SAVINGS', openingDeposit: '99.99' })
      expectProblem(below, 422, ErrorCode.ERR_MIN_BALANCE_FLOOR)
      expect(await rowsFor(session.user.userId)).toEqual(NO_ROWS)

      const exact = await create(session, { accountType: 'SAVINGS', openingDeposit: '100.00' })
      expect(exact.status).toBe(201)
      expect(responseBody(exact)['balance']).toBe('100.0000')
    })

    it('S4 SR-2.3 answers a Savings request without an opening deposit with 422 ERR_VALIDATION_FAILED', async () => {
      const session = await customerAt('s4_missing_deposit', TRUST_COMPONENTS.HIGH)

      const res = await create(session, { accountType: 'SAVINGS' })

      expectProblem(res, 422, ErrorCode.ERR_VALIDATION_FAILED)
      expect(await rowsFor(session.user.userId)).toEqual(NO_ROWS)
    })

    it('S4 DR-3 refuses a Current Account to a customer without verified KYC even at a Low trust score', async () => {
      const session = await customerAt('s4_no_kyc', TRUST_COMPONENTS.LOW, false)

      const res = await create(session, { accountType: 'CURRENT' })

      // DR-3 maps to a catalogued SRS code: ERR_KYC_MANUAL_REVIEW_REQUIRED (422), routed to staff.
      expectProblem(res, 422, ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)
      expect(await rowsFor(session.user.userId)).toEqual(NO_ROWS)
    })
  })

  describe('S4 opening posting and audit (DR-1, DR-2, ADR 0012)', () => {
    it('S4 DR-2 posts the opening DEPOSIT in the creating commit (DEBIT CASH_CLEARING, CREDIT account) and emits account.created', async () => {
      const session = await customerAt('s4_posting', TRUST_COMPONENTS.LOW)

      const { accountId, body } = await openAccount(harness, session, 'CURRENT', '1250.00')

      expect(body['balance']).toBe('1250.0000')
      const transactions = await ledgerTransactionsFor(harness.pool, accountId)
      const opening = single(transactions, 'opening ledger transaction')
      expect(opening).toMatchObject({
        transactionType: 'DEPOSIT',
        status: 'COMPLETED',
        amount: '1250.0000',
      })
      expect(opening.legs).toHaveLength(2)
      expect(opening.legs).toEqual(
        expect.arrayContaining([
          { side: 'DEBIT', amount: '1250.0000', target: 'CASH_CLEARING' },
          { side: 'CREDIT', amount: '1250.0000', target: accountId },
        ]),
      )
      await expectOutboxEvent(harness.pool, {
        eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.ACCOUNT_CREATED,
        accountId,
        outcome: 'SUCCESS',
      })
      await expectLedgerConserved(harness.pool, [accountId])
    })

    it('S4 DR-4 records a rejection as a failure audit event in a separate transaction while the creation itself leaves nothing behind', async () => {
      const session = await customerAt('s4_reject_audit', TRUST_COMPONENTS.HIGH)

      const res = await create(session, { accountType: 'CURRENT' })

      expectProblem(res, 422, ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED)
      expect(await rowsFor(session.user.userId)).toEqual(NO_ROWS)
      await expectOutboxCount(
        harness.pool,
        {
          eventType: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_REJECTED,
          aggregateId: await riskProfileId(session.user.userId),
          outcome: 'FAILURE',
          reasonCode: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED,
        },
        1,
      )
    })
  })
})
