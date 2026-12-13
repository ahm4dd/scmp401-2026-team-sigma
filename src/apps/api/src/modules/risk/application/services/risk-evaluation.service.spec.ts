import { createMock } from '@golevelup/ts-vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { RiskEvaluationService } from '@/modules/risk/application/services/risk-evaluation.service.js'
import { RISK_OUTBOX_EVENT_TYPE } from '@/modules/risk/application/services/risk-outbox.mapper.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { OverdraftSuspendedEvent } from '@/modules/risk/domain/events/overdraft-suspended.event.js'
import { BillingCycle } from '@/modules/risk/domain/value-objects/billing-cycle.vo.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type {
  ElNrpSnapshotRecord,
  RiskProfileRepositoryPort,
} from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import type { RiskUnitOfWorkPort } from '@/modules/risk/application/ports/risk-unit-of-work.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { DeepMocked } from '@golevelup/ts-vitest'

const PROFILE_ID = 'a1111111-1111-4111-8111-111111111111'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const SAVINGS_ACCOUNT_ID = '660e8400-e29b-41d4-a716-446655440001'
/** Opaque stand-in for the unit of work's transaction handle. */
const TX = Object.freeze({}) as TransactionContext
const BASE_DATE = new Date('2026-12-01T00:00:00.000Z')
const CLOCK_NOW = new Date('2026-12-15T09:30:00.000Z')
const GENERATED_EVENT_ID = 'e9999999-9999-4999-8999-999999999999'
const REQUEST_ID = 'req_risk_2026-12_0001'

function makeProfile(overrides?: {
  kycScore?: number
  creditScore?: number
  tenureScore?: number
  penaltyFlags?: number
  consecutiveNegativeCycles?: number
  overdraftSuspended?: boolean
  version?: number
  lastEvaluatedCycle?: string
}): RiskProfileAggregate {
  return RiskProfileAggregate.reconstitute({
    id: PROFILE_ID,
    userId: USER_ID,
    trustScore: TrustScore.calculate({
      kycScore: overrides?.kycScore ?? 38,
      creditScore: overrides?.creditScore ?? 30,
      tenureScore: overrides?.tenureScore ?? 20,
      penaltyFlags: overrides?.penaltyFlags ?? 0,
    }),
    consecutiveNegativeCycles: overrides?.consecutiveNegativeCycles ?? 0,
    overdraftSuspended: overrides?.overdraftSuspended ?? false,
    version: overrides?.version ?? 1,
    evaluatedAt: BASE_DATE,
    updatedAt: BASE_DATE,
    lastEvaluatedCycle:
      overrides?.lastEvaluatedCycle === undefined
        ? null
        : BillingCycle.parse(overrides.lastEvaluatedCycle),
  })
}

describe('risk evaluation service (application layer)', () => {
  let repository: DeepMocked<RiskProfileRepositoryPort>
  let unitOfWork: DeepMocked<RiskUnitOfWorkPort>
  let outbox: DeepMocked<OutboxWriterPort>
  let clock: DeepMocked<ClockPort>
  let idGenerator: DeepMocked<IdGeneratorPort>
  let service: RiskEvaluationService

  beforeEach(() => {
    repository = createMock<RiskProfileRepositoryPort>()
    repository.save.mockResolvedValue(undefined)
    repository.recordEvaluation.mockResolvedValue(undefined)
    repository.recordElNrpSnapshots.mockResolvedValue(undefined)
    unitOfWork = createMock<RiskUnitOfWorkPort>()
    unitOfWork.run.mockImplementation(async (work) => work(TX))
    outbox = createMock<OutboxWriterPort>()
    outbox.append.mockResolvedValue(undefined)
    clock = createMock<ClockPort>()
    clock.now.mockReturnValue(CLOCK_NOW)
    idGenerator = createMock<IdGeneratorPort>()
    idGenerator.nextId.mockReturnValue(GENERATED_EVENT_ID)
    service = new RiskEvaluationService(repository, unitOfWork, outbox, clock, idGenerator)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('onboardCustomerProfile', () => {
    it('computes initial Trust Score, persists profile + evaluation + outbox event atomically', async () => {
      const profileId = 'b2222222-2222-4222-8222-222222222222'
      const eventId = 'e2222222-2222-4222-8222-222222222222'
      idGenerator.nextId.mockReturnValueOnce(profileId).mockReturnValueOnce(eventId)

      const snapshot = await service.onboardCustomerProfile({
        userId: USER_ID,
        requestId: REQUEST_ID,
        actorRole: Role.CUSTOMER,
        trustScoreComponents: { kycScore: 35, creditScore: 25, tenureScore: 15 },
      })

      expect(snapshot).toMatchObject({
        riskProfileId: profileId,
        userId: USER_ID,
        trustScore: 75,
        riskTier: RiskTier.LOW,
        kycScore: 35,
        creditScore: 25,
        tenureScore: 15,
        penaltyFlags: 0,
        probabilityOfDefault: '0.0200',
        lossGivenDefault: '0.7500',
        overdraftSuspended: false,
        version: 1,
        evaluatedAt: CLOCK_NOW,
      })
      expect(snapshot.currentOverdraftLimit.toDb()).toBe('500.0000')
      expect(unitOfWork.run).toHaveBeenCalledTimes(1)
      expect(repository.save).toHaveBeenCalledWith(expect.any(RiskProfileAggregate), undefined, TX)
      expect(repository.recordEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({
          riskProfileId: profileId,
          userId: USER_ID,
          triggerReason: 'CUSTOMER_ONBOARDING',
          trustScore: 75,
          riskTier: RiskTier.LOW,
          assignedOverdraftLimit: Money.fromDb('500.0000'),
          evaluatedAt: CLOCK_NOW,
        }),
        TX,
      )
      expect(outbox.append).toHaveBeenCalledWith(TX, [
        expect.objectContaining({
          eventId,
          eventType: RISK_OUTBOX_EVENT_TYPE.PROFILE_EVALUATED,
          aggregateId: profileId,
          audit: expect.objectContaining({
            actorId: USER_ID,
            role: Role.CUSTOMER,
            outcome: 'SUCCESS',
            requestId: REQUEST_ID,
          }),
        }),
      ])
    })

    it('rejects invalid userId, requestId, or triggerReason with RangeError before opening a transaction', async () => {
      await expect(
        service.onboardCustomerProfile({
          userId: '  ',
          requestId: REQUEST_ID,
          trustScoreComponents: { kycScore: 30, creditScore: 20, tenureScore: 10 },
        }),
      ).rejects.toThrowError(RangeError)

      await expect(
        service.onboardCustomerProfile({
          userId: USER_ID,
          requestId: 'x'.repeat(65),
          trustScoreComponents: { kycScore: 30, creditScore: 20, tenureScore: 10 },
        }),
      ).rejects.toThrowError(RangeError)

      await expect(
        service.onboardCustomerProfile({
          userId: USER_ID,
          requestId: REQUEST_ID,
          triggerReason: 'x'.repeat(65),
          trustScoreComponents: { kycScore: 30, creditScore: 20, tenureScore: 10 },
        }),
      ).rejects.toThrowError(RangeError)

      expect(unitOfWork.run).not.toHaveBeenCalled()
    })
  })

  describe('evaluateAccountOpening', () => {
    it('commits KYC manual-review outbox event before throwing ERR_KYC_MANUAL_REVIEW_REQUIRED when no profile exists', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(null)
      let committed = false
      unitOfWork.run.mockImplementation(async (work) => {
        const result = await work(TX)
        committed = true
        return result
      })

      await expect(
        service.evaluateAccountOpening({
          userId: USER_ID,
          accountType: 'CURRENT',
          kycVerified: true,
          requestId: REQUEST_ID,
        }),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }),
      )

      expect(committed).toBe(true)
      expect(repository.recordEvaluation).not.toHaveBeenCalled()
      expect(outbox.append).toHaveBeenCalledWith(TX, [
        expect.objectContaining({
          eventId: GENERATED_EVENT_ID,
          eventType: RISK_OUTBOX_EVENT_TYPE.KYC_MANUAL_REVIEW_REQUIRED,
          aggregateType: 'user',
          aggregateId: USER_ID,
          audit: expect.objectContaining({
            outcome: 'FAILURE',
            reasonCode: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
            requestId: REQUEST_ID,
          }),
          data: expect.objectContaining({
            userId: USER_ID,
            riskProfileId: null,
            manualReviewRequired: true,
          }),
        }),
      ])
    })

    it('creates initial trust profile on first account opening when trustScoreComponents are supplied', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(null)
      const profileId = 'b3333333-3333-4333-8333-333333333333'
      const profileEventId = 'e3333333-3333-4333-8333-333333333333'
      const approvalEventId = 'e4444444-4444-4444-8444-444444444444'
      idGenerator.nextId
        .mockReturnValueOnce(profileId)
        .mockReturnValueOnce(profileEventId)
        .mockReturnValueOnce(approvalEventId)

      const decision = await service.evaluateAccountOpening({
        userId: USER_ID,
        accountId: ACCOUNT_ID,
        accountType: 'CURRENT',
        kycVerified: true,
        requestId: REQUEST_ID,
        actorRole: Role.CUSTOMER,
        trustScoreComponents: { kycScore: 35, creditScore: 20, tenureScore: 10 },
      })

      expect(decision).toMatchObject({
        eligible: true,
        trustScore: 65,
        riskTier: RiskTier.MEDIUM,
        overdraftSuspended: false,
      })
      expect(decision.overdraftLimit.toDb()).toBe('200.0000')
      expect(repository.save).toHaveBeenCalledWith(expect.any(RiskProfileAggregate), undefined, TX)
      expect(repository.recordEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({
          riskProfileId: profileId,
          userId: USER_ID,
          accountId: ACCOUNT_ID,
          triggerReason: 'ACCOUNT_OPENING',
          trustScore: 65,
          riskTier: RiskTier.MEDIUM,
          assignedOverdraftLimit: Money.fromDb('200.0000'),
          evaluatedAt: CLOCK_NOW,
        }),
        TX,
      )
      expect(outbox.append).toHaveBeenCalledWith(TX, [
        expect.objectContaining({
          eventId: profileEventId,
          eventType: RISK_OUTBOX_EVENT_TYPE.PROFILE_EVALUATED,
        }),
        expect.objectContaining({
          eventId: approvalEventId,
          eventType: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_APPROVED,
          audit: expect.objectContaining({
            outcome: 'SUCCESS',
            requestId: REQUEST_ID,
          }),
        }),
      ])
    })

    it('recalculates an existing trust profile when trustScoreComponents are supplied', async () => {
      const existing = makeProfile({ version: 2 })
      repository.findByUserIdForUpdate.mockResolvedValue(existing)

      const decision = await service.evaluateAccountOpening({
        userId: USER_ID,
        accountType: 'CURRENT',
        kycVerified: true,
        requestId: REQUEST_ID,
        trustScoreComponents: { kycScore: 30, creditScore: 25, tenureScore: 10 },
      })

      expect(decision.trustScore).toBe(65)
      expect(decision.riskTier).toBe(RiskTier.MEDIUM)
      expect(decision.overdraftLimit.toDb()).toBe('200.0000')
      expect(repository.save).toHaveBeenCalledWith(existing, 2, TX)
      expect(existing.version).toBe(3)
    })

    it('approves eligible Current account and records immutable evaluation + outbox atomically', async () => {
      const profile = makeProfile()
      repository.findByUserIdForUpdate.mockResolvedValue(profile)
      const evaluatedAt = new Date('2026-12-10T10:00:00.000Z')

      const decision = await service.evaluateAccountOpening({
        userId: USER_ID,
        accountId: ACCOUNT_ID,
        accountType: 'CURRENT',
        kycVerified: true,
        requestId: REQUEST_ID,
        triggerReason: 'ACCOUNT_OPENING',
        evaluatedAt,
      })

      expect(decision.eligible).toBe(true)
      expect(decision.trustScore).toBe(88)
      expect(decision.riskTier).toBe(RiskTier.LOW)
      expect(decision.overdraftLimit.toDb()).toBe('500.0000')
      expect(repository.save).not.toHaveBeenCalled()
      expect(repository.recordEvaluation).toHaveBeenCalledWith(
        {
          riskProfileId: PROFILE_ID,
          userId: USER_ID,
          accountId: ACCOUNT_ID,
          triggerReason: 'ACCOUNT_OPENING',
          kycScore: 38,
          creditScore: 30,
          tenureScore: 20,
          penaltyFlags: 0,
          trustScore: 88,
          riskTier: RiskTier.LOW,
          assignedOverdraftLimit: Money.fromDb('500.0000'),
          evaluatedAt,
        },
        TX,
      )
      expect(outbox.append).toHaveBeenCalledWith(TX, [
        expect.objectContaining({
          eventType: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_APPROVED,
          aggregateId: PROFILE_ID,
          audit: expect.objectContaining({
            outcome: 'SUCCESS',
            requestId: REQUEST_ID,
          }),
        }),
      ])
    })

    it('uses default triggerReason and injected clock timestamp for SAVINGS with valid deposit', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(makeProfile())

      const decision = await service.evaluateAccountOpening({
        userId: USER_ID,
        accountType: 'SAVINGS',
        kycVerified: false,
        openingDeposit: Money.fromDb('100.0000'),
        requestId: REQUEST_ID,
      })

      expect(decision.eligible).toBe(true)
      expect(decision.overdraftLimit.toDb()).toBe('0.0000')
      expect(repository.recordEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerReason: 'ACCOUNT_OPENING',
          evaluatedAt: CLOCK_NOW,
        }),
        TX,
      )
    })

    it('persists profile, rejection evaluation, and FAILURE outbox event BEFORE throwing ERR_KYC_MANUAL_REVIEW_REQUIRED for T < 30', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(null)
      let committed = false
      unitOfWork.run.mockImplementation(async (work) => {
        const result = await work(TX)
        committed = true
        return result
      })

      await expect(
        service.evaluateAccountOpening({
          userId: USER_ID,
          accountType: 'SAVINGS',
          kycVerified: false,
          openingDeposit: Money.fromDb('200.0000'),
          requestId: REQUEST_ID,
          trustScoreComponents: { kycScore: 10, creditScore: 10, tenureScore: 5 },
        }),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }),
      )

      expect(committed).toBe(true)
      expect(repository.save).toHaveBeenCalledTimes(1)
      expect(repository.recordEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerReason: 'ACCOUNT_OPENING_KYC_REVIEW',
          trustScore: 25,
          riskTier: RiskTier.CRITICAL,
          assignedOverdraftLimit: Money.zero(),
        }),
        TX,
      )
      expect(outbox.append).toHaveBeenCalledWith(TX, [
        expect.objectContaining({ eventType: RISK_OUTBOX_EVENT_TYPE.PROFILE_EVALUATED }),
        expect.objectContaining({
          eventType: RISK_OUTBOX_EVENT_TYPE.KYC_MANUAL_REVIEW_REQUIRED,
          audit: expect.objectContaining({
            outcome: 'FAILURE',
            reasonCode: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
            requestId: REQUEST_ID,
          }),
          data: expect.objectContaining({
            manualReviewRequired: true,
            trustScore: 25,
            riskTier: RiskTier.CRITICAL,
          }),
        }),
      ])
    })

    it('commits rejection evaluation + outbox BEFORE throwing ERR_RISK_THRESHOLD_EXCEEDED for HIGH risk requesting Current account', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(
        makeProfile({ kycScore: 25, creditScore: 15, tenureScore: 12, penaltyFlags: 10 }),
      )
      let committed = false
      unitOfWork.run.mockImplementation(async (work) => {
        const result = await work(TX)
        committed = true
        return result
      })

      await expect(
        service.evaluateAccountOpening({
          userId: USER_ID,
          accountType: 'CURRENT',
          kycVerified: true,
          requestId: REQUEST_ID,
        }),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED }),
      )

      expect(committed).toBe(true)
      expect(repository.recordEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({
          riskProfileId: PROFILE_ID,
          triggerReason: 'ACCOUNT_OPENING_RISK_REJECTED',
          trustScore: 42,
          riskTier: RiskTier.HIGH,
          assignedOverdraftLimit: Money.zero(),
        }),
        TX,
      )
      expect(outbox.append).toHaveBeenCalledWith(TX, [
        expect.objectContaining({
          eventType: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_REJECTED,
          audit: expect.objectContaining({
            outcome: 'FAILURE',
            reasonCode: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED,
            requestId: REQUEST_ID,
          }),
          data: expect.objectContaining({
            manualReviewRequired: false,
            trustScore: 42,
            riskTier: RiskTier.HIGH,
          }),
        }),
      ])
    })

    it('aborts transaction with ERR_MIN_BALANCE_FLOOR when SAVINGS omits or underfunds openingDeposit', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(makeProfile())
      let committed = false
      unitOfWork.run.mockImplementation(async (work) => {
        const result = await work(TX)
        committed = true
        return result
      })

      await expect(
        service.evaluateAccountOpening({
          userId: USER_ID,
          accountType: 'SAVINGS',
          kycVerified: true,
          requestId: REQUEST_ID,
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_MIN_BALANCE_FLOOR }))

      expect(committed).toBe(false)
      expect(repository.recordEvaluation).not.toHaveBeenCalled()
      expect(outbox.append).not.toHaveBeenCalled()
    })

    it('rejects invalid requestId with RangeError before opening a transaction', async () => {
      await expect(
        service.evaluateAccountOpening({
          userId: USER_ID,
          accountType: 'CURRENT',
          kycVerified: true,
          requestId: '   ',
        }),
      ).rejects.toThrowError(RangeError)
      expect(unitOfWork.run).not.toHaveBeenCalled()
    })

    it('writes ALLOW evaluation and outbox directly onto caller tx without opening nested unitOfWork', async () => {
      const callerTx = Object.freeze({ tag: 'caller-tx' }) as unknown as TransactionContext
      const profile = makeProfile()
      repository.findByUserId.mockResolvedValueOnce(profile)
      repository.findByUserIdForUpdate.mockResolvedValueOnce(profile)

      const decision = await service.evaluateAccountOpening(
        {
          userId: USER_ID,
          accountId: ACCOUNT_ID,
          accountType: 'CURRENT',
          kycVerified: true,
          requestId: REQUEST_ID,
        },
        callerTx,
      )

      expect(decision.riskTier).toBe(RiskTier.LOW)
      expect(unitOfWork.run).not.toHaveBeenCalled()
      expect(repository.findByUserIdForUpdate).toHaveBeenCalledWith(callerTx, USER_ID)
      expect(repository.recordEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: ACCOUNT_ID, riskProfileId: PROFILE_ID }),
        callerTx,
      )
      expect(outbox.append).toHaveBeenCalledWith(callerTx, [
        expect.objectContaining({
          eventType: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_APPROVED,
        }),
      ])
    })

    it('commits deterministic DENY audit in separate unitOfWork without locking caller tx', async () => {
      const callerTx = Object.freeze({ tag: 'caller-tx' }) as unknown as TransactionContext
      const criticalProfile = makeProfile({ kycScore: 10, creditScore: 10, tenureScore: 5 })
      repository.findByUserId.mockResolvedValueOnce(criticalProfile)
      repository.findByUserIdForUpdate.mockResolvedValueOnce(criticalProfile)

      await expect(
        service.evaluateAccountOpening(
          {
            userId: USER_ID,
            accountId: ACCOUNT_ID,
            accountType: 'CURRENT',
            kycVerified: true,
            requestId: REQUEST_ID,
          },
          callerTx,
        ),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }),
      )

      expect(unitOfWork.run).toHaveBeenCalledTimes(1)
      expect(repository.findByUserIdForUpdate).toHaveBeenCalledWith(TX, USER_ID)
      expect(repository.findByUserIdForUpdate).not.toHaveBeenCalledWith(callerTx, USER_ID)
    })

    it('throws directly without nested unitOfWork if profile downgrades between pre-check and callerTx lock', async () => {
      const callerTx = Object.freeze({ tag: 'caller-tx' }) as unknown as TransactionContext
      repository.findByUserId.mockResolvedValueOnce(makeProfile())
      repository.findByUserIdForUpdate.mockResolvedValueOnce(
        makeProfile({ kycScore: 10, creditScore: 10, tenureScore: 5 }),
      )

      await expect(
        service.evaluateAccountOpening(
          {
            userId: USER_ID,
            accountId: ACCOUNT_ID,
            accountType: 'CURRENT',
            kycVerified: true,
            requestId: REQUEST_ID,
          },
          callerTx,
        ),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }),
      )

      expect(unitOfWork.run).not.toHaveBeenCalled()
    })
  })

  describe('evaluateBillingCycle', () => {
    const DECEMBER_CLOSE = new Date('2026-12-31T23:59:59.000Z')

    const overdrawnCurrent = {
      accountId: ACCOUNT_ID,
      balance: Money.fromDb('-200.0000'),
      pendingUnsettledDebits: Money.zero(),
      grossProfit: Money.fromDb('10.0000'),
    }

    const storedSnapshot = (overrides?: Partial<ElNrpSnapshotRecord>): ElNrpSnapshotRecord => ({
      riskProfileId: PROFILE_ID,
      userId: USER_ID,
      accountId: ACCOUNT_ID,
      billingCycle: '2026-12',
      probabilityOfDefault: '0.1000',
      exposureAtDefault: Money.fromDb('200.0000'),
      lossGivenDefault: '0.7500',
      expectedLoss: Money.fromDb('15.0000'),
      grossProfit: Money.fromDb('10.0000'),
      netRiskAdjustedProfit: Money.fromDb('-5.0000'),
      overdraftSuspended: true,
      evaluatedAt: DECEMBER_CLOSE,
      trustScore: 65,
      riskTier: RiskTier.MEDIUM,
      consecutiveNegativeCycles: 2,
      ...overrides,
    })

    it('rejects a malformed billingCycle with RangeError before opening a transaction', async () => {
      await expect(
        service.evaluateBillingCycle({
          userId: USER_ID,
          requestId: REQUEST_ID,
          billingCycle: '2026-13',
          accounts: [overdrawnCurrent],
        }),
      ).rejects.toThrowError(RangeError)
      expect(unitOfWork.run).not.toHaveBeenCalled()
    })

    it('throws ERR_NOT_FOUND inside the transaction when no trust profile exists', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(null)

      await expect(
        service.evaluateBillingCycle({
          userId: USER_ID,
          requestId: REQUEST_ID,
          billingCycle: '2026-12',
          accounts: [overdrawnCurrent],
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))
      expect(repository.findByUserIdForUpdate).toHaveBeenCalledWith(TX, USER_ID)
      expect(repository.save).not.toHaveBeenCalled()
    })

    it('locks, updates the profile with its optimistic version and writes snapshot rows in one transaction', async () => {
      const profile = makeProfile({
        kycScore: 35,
        creditScore: 20,
        tenureScore: 10,
        consecutiveNegativeCycles: 1,
        lastEvaluatedCycle: '2026-11',
        version: 4,
      })
      repository.findByUserIdForUpdate.mockResolvedValue(profile)

      const result = await service.evaluateBillingCycle({
        userId: USER_ID,
        requestId: REQUEST_ID,
        billingCycle: '2026-12',
        accounts: [overdrawnCurrent],
        evaluatedAt: DECEMBER_CLOSE,
      })

      expect(result).toMatchObject({
        riskProfileId: PROFILE_ID,
        userId: USER_ID,
        billingCycle: '2026-12',
        probabilityOfDefault: '0.1000',
        lossGivenDefault: '0.7500',
        consecutiveNegativeCycles: 2,
        overdraftSuspended: true,
        newlySuspended: true,
        replayed: false,
        evaluatedAt: DECEMBER_CLOSE,
      })
      expect(result.expectedLoss.toDb()).toBe('15.0000')
      expect(result.netRiskAdjustedProfit.toDb()).toBe('-5.0000')
      expect(result.accounts).toHaveLength(1)

      expect(unitOfWork.run).toHaveBeenCalledTimes(1)
      expect(repository.save).toHaveBeenCalledWith(profile, 4, TX)
      expect(profile.version).toBe(5)
      expect(profile.lastEvaluatedCycle?.value).toBe('2026-12')
      expect(repository.recordElNrpSnapshots).toHaveBeenCalledWith(TX, [storedSnapshot()])
    })

    it('publishes OverdraftSuspendedEvent to the outbox in the same transaction, then clears it (#69)', async () => {
      const profile = makeProfile({
        kycScore: 35,
        creditScore: 20,
        tenureScore: 10,
        consecutiveNegativeCycles: 1,
        lastEvaluatedCycle: '2026-11',
      })
      repository.findByUserIdForUpdate.mockResolvedValue(profile)
      const callOrder: string[] = []
      repository.save.mockImplementation(async () => {
        callOrder.push('save')
      })
      repository.recordElNrpSnapshots.mockImplementation(async () => {
        callOrder.push('snapshots')
      })
      let pendingAtPublish: readonly unknown[] = []
      outbox.append.mockImplementation(async () => {
        callOrder.push('outbox')
        pendingAtPublish = profile.getDomainEvents()
      })

      await service.evaluateBillingCycle({
        userId: USER_ID,
        requestId: REQUEST_ID,
        billingCycle: '2026-12',
        accounts: [overdrawnCurrent],
        evaluatedAt: DECEMBER_CLOSE,
      })

      expect(outbox.append).toHaveBeenCalledTimes(1)
      expect(outbox.append).toHaveBeenCalledWith(TX, [
        expect.objectContaining({
          eventId: GENERATED_EVENT_ID,
          eventType: 'risk.overdraft_suspended',
          aggregateType: 'risk_profile',
          aggregateId: PROFILE_ID,
          audit: expect.objectContaining({
            requestId: REQUEST_ID,
            outcome: 'SUCCESS',
            occurredAt: DECEMBER_CLOSE.toISOString(),
          }),
          data: expect.objectContaining({
            userId: USER_ID,
            billingCycle: '2026-12',
            overdraftLimit: '0.0000',
            netRiskAdjustedProfit: '-5.0000',
          }),
        }),
      ])
      // Published while still pending, cleared only afterwards
      expect(pendingAtPublish).toHaveLength(1)
      expect(pendingAtPublish[0]).toBeInstanceOf(OverdraftSuspendedEvent)
      expect(profile.getDomainEvents()).toHaveLength(0)
      expect(callOrder).toEqual(['save', 'snapshots', 'outbox'])
    })

    it('appends no outbox message for an evaluation that does not suspend', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(makeProfile())

      await service.evaluateBillingCycle({
        userId: USER_ID,
        requestId: REQUEST_ID,
        billingCycle: '2026-12',
        accounts: [overdrawnCurrent],
      })

      expect(outbox.append).toHaveBeenCalledWith(TX, [])
    })

    it('keeps the event pending and fails the transaction when the outbox write fails', async () => {
      const profile = makeProfile({
        kycScore: 35,
        creditScore: 20,
        tenureScore: 10,
        consecutiveNegativeCycles: 1,
        lastEvaluatedCycle: '2026-11',
      })
      repository.findByUserIdForUpdate.mockResolvedValue(profile)
      outbox.append.mockRejectedValue(new DomainError(ErrorCode.ERR_TX_ROLLBACK))

      await expect(
        service.evaluateBillingCycle({
          userId: USER_ID,
          requestId: REQUEST_ID,
          billingCycle: '2026-12',
          accounts: [overdrawnCurrent],
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }))
      expect(profile.getDomainEvents()).toHaveLength(1)
    })

    it.each(['', '   ', 'x'.repeat(65)])(
      'rejects requestId %j with RangeError before opening a transaction',
      async (requestId) => {
        await expect(
          service.evaluateBillingCycle({
            userId: USER_ID,
            requestId,
            billingCycle: '2026-12',
            accounts: [overdrawnCurrent],
          }),
        ).rejects.toThrowError(RangeError)
        expect(unitOfWork.run).not.toHaveBeenCalled()
      },
    )

    it('evaluates per customer: one snapshot row per account and customer-level totals', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(
        makeProfile({ kycScore: 35, creditScore: 20, tenureScore: 10 }),
      )

      const result = await service.evaluateBillingCycle({
        userId: USER_ID,
        requestId: REQUEST_ID,
        billingCycle: '2026-12',
        accounts: [
          overdrawnCurrent,
          {
            accountId: SAVINGS_ACCOUNT_ID,
            balance: Money.fromDb('900.0000'),
            pendingUnsettledDebits: Money.zero(),
            grossProfit: Money.fromDb('2.0000'),
          },
        ],
      })

      // EAD 200 + 0; EL 15; GP 10 + 2 = 12 -> NRP -3; first evaluation -> streak 1
      expect(result.exposureAtDefault.toDb()).toBe('200.0000')
      expect(result.grossProfit.toDb()).toBe('12.0000')
      expect(result.netRiskAdjustedProfit.toDb()).toBe('-3.0000')
      expect(result.consecutiveNegativeCycles).toBe(1)
      expect(result.evaluatedAt).toBe(CLOCK_NOW)
      expect(result.accounts.map((a) => [a.accountId, a.netRiskAdjustedProfit.toDb()])).toEqual([
        [ACCOUNT_ID, '-5.0000'],
        [SAVINGS_ACCOUNT_ID, '2.0000'],
      ])
      expect(repository.recordElNrpSnapshots).toHaveBeenCalledWith(TX, [
        expect.objectContaining({
          accountId: ACCOUNT_ID,
          billingCycle: '2026-12',
          trustScore: 65,
          riskTier: RiskTier.MEDIUM,
          consecutiveNegativeCycles: 1,
        }),
        expect.objectContaining({
          accountId: SAVINGS_ACCOUNT_ID,
          billingCycle: '2026-12',
          trustScore: 65,
          riskTier: RiskTier.MEDIUM,
          consecutiveNegativeCycles: 1,
        }),
      ])
    })

    it('replays an already-evaluated cycle from stored snapshots without writing anything', async () => {
      const profile = makeProfile({
        kycScore: 35,
        creditScore: 20,
        tenureScore: 10,
        consecutiveNegativeCycles: 2,
        overdraftSuspended: true,
        lastEvaluatedCycle: '2026-12',
        version: 5,
      })
      repository.findByUserIdForUpdate.mockResolvedValue(profile)
      repository.findElNrpSnapshots.mockResolvedValue([
        storedSnapshot(),
        storedSnapshot({
          accountId: SAVINGS_ACCOUNT_ID,
          exposureAtDefault: Money.zero(),
          expectedLoss: Money.zero(),
          grossProfit: Money.fromDb('2.0000'),
          netRiskAdjustedProfit: Money.fromDb('2.0000'),
        }),
      ])

      const result = await service.evaluateBillingCycle({
        userId: USER_ID,
        requestId: REQUEST_ID,
        billingCycle: '2026-12',
        accounts: [overdrawnCurrent],
        evaluatedAt: new Date('2027-01-01T00:05:00.000Z'),
      })

      expect(repository.findElNrpSnapshots).toHaveBeenCalledWith(TX, PROFILE_ID, '2026-12')
      expect(repository.save).not.toHaveBeenCalled()
      expect(repository.recordElNrpSnapshots).not.toHaveBeenCalled()
      expect(outbox.append).not.toHaveBeenCalled()
      expect(profile.version).toBe(5)
      expect(result).toMatchObject({
        billingCycle: '2026-12',
        consecutiveNegativeCycles: 2,
        overdraftSuspended: true,
        newlySuspended: false,
        replayed: true,
        evaluatedAt: DECEMBER_CLOSE,
      })
      expect(result.exposureAtDefault.toDb()).toBe('200.0000')
      expect(result.expectedLoss.toDb()).toBe('15.0000')
      expect(result.grossProfit.toDb()).toBe('12.0000')
      expect(result.netRiskAdjustedProfit.toDb()).toBe('-3.0000')
      expect(result.accounts).toHaveLength(2)
    })

    it('replays a historical cycle exclusively from stored snapshot columns even after profile re-scoring and suspension (M1)', async () => {
      // Current profile has since been re-scored to LOW (95, PD 0.0200) and suspended at cycle 2026-12.
      const mutatedProfile = makeProfile({
        kycScore: 40,
        creditScore: 35,
        tenureScore: 20,
        consecutiveNegativeCycles: 3,
        overdraftSuspended: true,
        lastEvaluatedCycle: '2026-12',
        version: 9,
      })
      const octoberClose = new Date('2026-10-31T23:59:59.000Z')
      repository.findByUserIdForUpdate.mockResolvedValue(mutatedProfile)
      repository.findElNrpSnapshots.mockResolvedValue([
        storedSnapshot({
          billingCycle: '2026-10',
          trustScore: 65,
          riskTier: RiskTier.MEDIUM,
          probabilityOfDefault: '0.1000',
          lossGivenDefault: '0.8000',
          exposureAtDefault: Money.fromDb('200.0000'),
          expectedLoss: Money.fromDb('16.0000'),
          grossProfit: Money.fromDb('10.0000'),
          netRiskAdjustedProfit: Money.fromDb('-6.0000'),
          consecutiveNegativeCycles: 1,
          overdraftSuspended: false,
          evaluatedAt: octoberClose,
        }),
      ])

      const replayed = await service.evaluateBillingCycle({
        userId: USER_ID,
        requestId: REQUEST_ID,
        billingCycle: '2026-10',
        accounts: [overdrawnCurrent],
      })

      expect(replayed).toMatchObject({
        riskProfileId: PROFILE_ID,
        userId: USER_ID,
        billingCycle: '2026-10',
        trustScore: 65,
        riskTier: RiskTier.MEDIUM,
        probabilityOfDefault: '0.1000',
        lossGivenDefault: '0.8000',
        consecutiveNegativeCycles: 1,
        overdraftSuspended: false,
        newlySuspended: false,
        replayed: true,
        evaluatedAt: octoberClose,
      })
      expect(replayed.expectedLoss.toDb()).toBe('16.0000')
      expect(replayed.netRiskAdjustedProfit.toDb()).toBe('-6.0000')
      expect(repository.save).not.toHaveBeenCalled()
      expect(repository.recordElNrpSnapshots).not.toHaveBeenCalled()
      expect(outbox.append).not.toHaveBeenCalled()
    })

    it('fails with ERR_NOT_FOUND when an earlier, never-evaluated cycle is requested', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(
        makeProfile({ lastEvaluatedCycle: '2026-12' }),
      )
      repository.findElNrpSnapshots.mockResolvedValue([])

      await expect(
        service.evaluateBillingCycle({
          userId: USER_ID,
          requestId: REQUEST_ID,
          billingCycle: '2026-10',
          accounts: [overdrawnCurrent],
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))
      expect(repository.save).not.toHaveBeenCalled()
    })

    it('propagates a snapshot-write failure out of the unit of work (rollback is the adapter job)', async () => {
      repository.findByUserIdForUpdate.mockResolvedValue(makeProfile())
      repository.recordElNrpSnapshots.mockRejectedValue(new DomainError(ErrorCode.ERR_TX_ROLLBACK))

      await expect(
        service.evaluateBillingCycle({
          userId: USER_ID,
          requestId: REQUEST_ID,
          billingCycle: '2026-12',
          accounts: [overdrawnCurrent],
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }))
      expect(repository.save).toHaveBeenCalledTimes(1)
    })
  })

  describe('getRiskProfileByUserId', () => {
    it('exports a dedicated Symbol token for cross-context DI', () => {
      expect(typeof RISK_EVALUATION_PORT_TOKEN).toBe('symbol')
    })

    it('returns null when no profile exists and a full snapshot when found', async () => {
      repository.findByUserId.mockResolvedValueOnce(null)
      expect(await service.getRiskProfileByUserId(USER_ID)).toBeNull()

      repository.findByUserId.mockResolvedValueOnce(makeProfile())
      const snapshot = await service.getRiskProfileByUserId(USER_ID)
      expect(snapshot).toEqual({
        riskProfileId: PROFILE_ID,
        userId: USER_ID,
        trustScore: 88,
        riskTier: RiskTier.LOW,
        kycScore: 38,
        creditScore: 30,
        tenureScore: 20,
        penaltyFlags: 0,
        probabilityOfDefault: '0.0200',
        lossGivenDefault: '0.7500',
        consecutiveNegativeCycles: 0,
        overdraftSuspended: false,
        currentOverdraftLimit: Money.fromDb('500.0000'),
        version: 1,
        evaluatedAt: BASE_DATE,
        updatedAt: BASE_DATE,
        lastEvaluatedCycle: null,
      })
    })
  })
})
