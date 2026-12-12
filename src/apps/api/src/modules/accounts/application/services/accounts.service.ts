import { Inject, Injectable } from '@nestjs/common'

import { ACCOUNT_KYC_STATUS_PORT_TOKEN } from '@/modules/accounts/application/ports/account-kyc-status.port.js'
import { ACCOUNT_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/account.repository.port.js'
import { ACCOUNTS_UNIT_OF_WORK_TOKEN } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import { IDEMPOTENCY_STORE_PORT_TOKEN } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import { LEDGER_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import {
  ACCOUNTS_OUTBOX_EVENT_TYPE,
  toAccountsOutboxMessages,
  toDepositCeilingAmlAuditMessage,
  toFinancialFailureAuditMessage,
  toForbiddenResourceAuditMessage,
} from '@/modules/accounts/application/services/accounts-outbox.mapper.js'
import { getUtcDayBounds } from '@/modules/accounts/application/services/utc-date.helper.js'
import {
  AML_TRANSACTION_THRESHOLD,
  DEPOSIT_CEILING_AMOUNT,
  GlAccountCode,
  SAVINGS_MIN_BALANCE_FLOOR,
} from '@/modules/accounts/domain/accounts.constants.js'
import { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { ID_GENERATOR_PORT_TOKEN } from '@/shared-kernel/application/ports/id-generator.port.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { AccountKycStatusPort } from '@/modules/accounts/application/ports/account-kyc-status.port.js'
import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import type {
  IdempotencyScope,
  IdempotencyStorePort,
} from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type {
  LedgerRepositoryPort,
  TransactionHistoryRecord,
  TransactionStatusValue,
  TransactionTypeValue,
} from '@/modules/accounts/application/ports/ledger.repository.port.js'
import type { AccountStatusValue } from '@/modules/accounts/domain/accounts.constants.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type {
  AccountEligibilityDecision,
  RiskEvaluationPort,
} from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

export interface RequestIdempotencyInput {
  readonly userId: string
  readonly idempotencyKey: string
  readonly method: string
  readonly path: string
  readonly requestHash: string
}

export interface CreateAccountCommand {
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
  readonly accountType: AccountTypeValue
  readonly openingDeposit?: string
  readonly ownerUserId?: string
}

export interface AccountSummaryView {
  readonly accountId: string
  readonly accountNumber: string
  readonly userId: string
  readonly accountType: AccountTypeValue
  readonly accountStatus: AccountStatusValue
  readonly currency: 'USD'
  readonly balance: string
  readonly availableBalance: string
  readonly overdraftLimit: string
  readonly minBalanceFloor: string
  readonly interestRate: string
  readonly trustTier: AccountEligibilityDecision['riskTier']
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface ListMyAccountsQuery {
  readonly userId: string
  readonly page: number
  readonly pageSize: number
  readonly accountType?: AccountTypeValue
  readonly accountStatus?: AccountStatusValue
}

export interface ListMyAccountsResult {
  readonly object: 'list'
  readonly data: AccountSummaryView[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
  readonly hasMore: boolean
}

export interface GetAccountByIdQuery {
  readonly accountId: string
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
}

export interface GetTransactionHistoryQuery {
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
  readonly cursor?: string
  readonly pageSize: number
  readonly accountId?: string
  readonly transactionType?: TransactionTypeValue
  readonly status?: TransactionStatusValue
  readonly from?: string
  readonly to?: string
}

export interface TransactionHistoryItemView {
  readonly transactionId: string
  readonly fromAccountId: string | null
  readonly toAccountId: string | null
  readonly merchantId: string | null
  readonly invoiceReference: string | null
  readonly amount: string
  readonly feeAmount: string
  readonly totalAmount: string
  readonly currency: 'USD'
  readonly transactionType: TransactionTypeValue
  readonly status: TransactionStatusValue
  readonly referenceNote: string | null
  readonly amlFlagged: boolean
  readonly balanceAfter: string | null
  readonly createdAt: string
  readonly settledAt: string | null
}

export interface TransactionHistoryResult {
  readonly object: 'list'
  readonly data: TransactionHistoryItemView[]
  readonly nextCursor: string | null
  readonly hasMore: boolean
}

export interface DepositCommand {
  readonly accountId: string
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
  readonly amount: string
  readonly referenceNote?: string
  readonly idempotency: RequestIdempotencyInput
}

export interface DepositReceiptView {
  readonly transactionId: string
  readonly accountId: string
  readonly transactionType: 'DEPOSIT'
  readonly status: TransactionStatusValue
  readonly amount: string
  readonly currency: 'USD'
  readonly balanceAfter: string
  readonly amlFlagged: boolean
  readonly referenceNote: string | null
  readonly createdAt: string
}

export interface WithdrawalCommand {
  readonly accountId: string
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
  readonly amount: string
  readonly referenceNote?: string
  readonly idempotency: RequestIdempotencyInput
}

export interface WithdrawalReceiptView {
  readonly transactionId: string
  readonly accountId: string
  readonly transactionType: 'WITHDRAWAL'
  readonly status: TransactionStatusValue
  readonly amount: string
  readonly currency: 'USD'
  readonly balanceAfter: string
  readonly amlFlagged: boolean
  readonly referenceNote: string | null
  readonly createdAt: string
}

export type IdempotentMutationResult<T> =
  | { readonly replayed: false; readonly body: T }
  | {
      readonly replayed: true
      readonly status: number
      readonly body: Record<string, unknown>
    }

function formatAccountNumber(accountId: string): string {
  return `SIGMA-${accountId.replaceAll('-', '').slice(0, 16).toUpperCase()}`
}

function fallbackRiskTier(account: AccountAggregate): AccountEligibilityDecision['riskTier'] {
  if (account.accountType === AccountType.CURRENT) {
    if (account.overdraftLimit.gte(Money.fromDb('500.0000'))) {
      return 'LOW'
    }
    if (account.overdraftLimit.gte(Money.fromDb('200.0000'))) {
      return 'MEDIUM'
    }
  }
  return 'HIGH'
}

function toAccountSummaryView(
  account: AccountAggregate,
  pendingHolds: Money,
  trustTier: AccountEligibilityDecision['riskTier'],
  riskCurrentOverdraftLimit?: Money,
): AccountSummaryView {
  const effectiveOverdraft = account.effectiveOverdraftLimit(riskCurrentOverdraftLimit)
  return {
    accountId: account.id,
    accountNumber: account.accountNumber,
    userId: account.userId,
    accountType: account.accountType,
    accountStatus: account.status,
    currency: account.currency,
    balance: account.balance.toDb(),
    availableBalance: account.availableBalance(pendingHolds, riskCurrentOverdraftLimit).toDb(),
    overdraftLimit: effectiveOverdraft.toDb(),
    minBalanceFloor: account.minBalanceFloor.toDb(),
    interestRate: account.interestRate,
    trustTier,
    version: account.version,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  }
}

function encodeHistoryCursor(record: TransactionHistoryRecord): string {
  const raw = JSON.stringify({
    createdAt: record.createdAt.toISOString(),
    transactionId: record.transactionId,
  })
  return Buffer.from(raw, 'utf8').toString('base64url')
}

function decodeHistoryCursor(cursor: string): {
  readonly createdAt: Date
  readonly transactionId: string
} {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      createdAt?: unknown
      transactionId?: unknown
    }
    if (
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.transactionId !== 'string' ||
      !UUID_V4_PATTERN.test(parsed.transactionId)
    ) {
      throw new DomainError(ErrorCode.ERR_VALIDATION_FAILED)
    }
    const createdAt = new Date(parsed.createdAt)
    if (Number.isNaN(createdAt.getTime())) {
      throw new DomainError(ErrorCode.ERR_VALIDATION_FAILED)
    }
    return { createdAt, transactionId: parsed.transactionId }
  } catch (error) {
    if (error instanceof DomainError) {
      throw error
    }
    throw new DomainError(ErrorCode.ERR_VALIDATION_FAILED)
  }
}

function toHistoryItemView(record: TransactionHistoryRecord): TransactionHistoryItemView {
  return {
    transactionId: record.transactionId,
    fromAccountId: record.fromAccountId,
    toAccountId: record.toAccountId,
    merchantId: record.merchantId,
    invoiceReference: record.invoiceReference,
    amount: record.amount.toDb(),
    feeAmount: record.feeAmount.toDb(),
    totalAmount: record.totalAmount.toDb(),
    currency: record.currency,
    transactionType: record.transactionType,
    status: record.status,
    referenceNote: record.referenceNote,
    amlFlagged: record.amlFlagged,
    balanceAfter: record.balanceAfter ? record.balanceAfter.toDb() : null,
    createdAt: record.createdAt.toISOString(),
    settledAt: record.settledAt ? record.settledAt.toISOString() : null,
  }
}

@Injectable()
export class AccountsService {
  constructor(
    @Inject(ACCOUNTS_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: AccountsUnitOfWorkPort,
    @Inject(ACCOUNT_REPOSITORY_PORT_TOKEN)
    private readonly accountRepository: AccountRepositoryPort,
    @Inject(LEDGER_REPOSITORY_PORT_TOKEN)
    private readonly ledgerRepository: LedgerRepositoryPort,
    @Inject(IDEMPOTENCY_STORE_PORT_TOKEN)
    private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(RISK_EVALUATION_PORT_TOKEN)
    private readonly riskEvaluationPort: RiskEvaluationPort,
    @Inject(ACCOUNT_KYC_STATUS_PORT_TOKEN)
    private readonly accountKycStatusPort: AccountKycStatusPort,
    @Inject(OUTBOX_WRITER_PORT_TOKEN)
    private readonly outboxWriter: OutboxWriterPort,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
    @Inject(ID_GENERATOR_PORT_TOKEN)
    private readonly idGenerator: IdGeneratorPort,
  ) {}

  async createAccount(command: CreateAccountCommand): Promise<AccountSummaryView> {
    if (
      command.actorRole === Role.CUSTOMER &&
      command.ownerUserId !== undefined &&
      command.ownerUserId !== command.actorId
    ) {
      await this.#recordStandaloneAuditSafely([
        toForbiddenResourceAuditMessage({
          eventId: this.idGenerator.nextId(),
          actorId: command.actorId,
          role: command.actorRole,
          accountId: null,
          requestId: command.requestId,
          occurredAt: this.clock.now(),
        }),
      ])
      throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
    }

    const targetUserId =
      command.actorRole === Role.BANK_STAFF
        ? (command.ownerUserId ?? command.actorId)
        : command.actorId

    const openingDeposit =
      command.openingDeposit === undefined
        ? undefined
        : Money.parsePositiveAmount(command.openingDeposit, ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT)

    if (
      command.accountType === AccountType.SAVINGS &&
      (openingDeposit === undefined || openingDeposit.lt(Money.fromDb(SAVINGS_MIN_BALANCE_FLOOR)))
    ) {
      throw new DomainError(ErrorCode.ERR_MIN_BALANCE_FLOOR)
    }

    if (openingDeposit !== undefined && openingDeposit.gt(Money.fromDb(DEPOSIT_CEILING_AMOUNT))) {
      await this.#recordStandaloneAuditSafely([
        toDepositCeilingAmlAuditMessage({
          eventId: this.idGenerator.nextId(),
          actorId: command.actorId,
          role: command.actorRole,
          accountId: null,
          aggregateId: targetUserId,
          amount: openingDeposit,
          requestId: command.requestId,
          occurredAt: this.clock.now(),
        }),
      ])
      throw new DomainError(ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED)
    }

    const kycStatus = await this.accountKycStatusPort.getOwnerKycStatus(targetUserId)
    if (kycStatus === null) {
      throw new DomainError(ErrorCode.ERR_NOT_FOUND)
    }

    const now = this.clock.now()
    const accountId = this.idGenerator.nextId()
    const openingTransactionId =
      openingDeposit === undefined ? undefined : this.idGenerator.nextId()
    const openingDepositEventId =
      openingDeposit === undefined ? undefined : this.idGenerator.nextId()
    const accountCreatedEventId = this.idGenerator.nextId()

    const { account, decision } = await this.unitOfWork.run(async (tx) => {
      const evaluated = await this.riskEvaluationPort.evaluateAccountOpening(
        {
          userId: targetUserId,
          accountId,
          accountType: command.accountType,
          kycVerified: kycStatus.kycVerified,
          requestId: command.requestId,
          openingDeposit,
          actorId: command.actorId,
          actorRole: command.actorRole,
          evaluatedAt: now,
        },
        tx,
      )

      const opened = AccountAggregate.open({
        id: accountId,
        accountNumber: formatAccountNumber(accountId),
        userId: targetUserId,
        accountType: command.accountType,
        overdraftLimit: evaluated.overdraftLimit,
        openingDeposit,
        openingTransactionId,
        accountCreatedEventId,
        openingDepositEventId,
        occurredAt: now,
      })

      await this.accountRepository.create(tx, opened)

      if (openingDeposit !== undefined && openingTransactionId !== undefined) {
        const roundedOpening = openingDeposit.roundToStorage()
        await this.ledgerRepository.postTransactionWithJournal(tx, {
          transactionId: openingTransactionId,
          sourceAccountId: null,
          destinationAccountId: opened.id,
          merchantId: null,
          transactionType: 'DEPOSIT',
          status: 'COMPLETED',
          amount: roundedOpening,
          feeAmount: Money.zero(),
          referenceNote: 'OPENING_BALANCE',
          amlFlagged: roundedOpening.gte(Money.fromDb(AML_TRANSACTION_THRESHOLD)),
          idempotencyKey: null,
          createdAt: now,
          settledAt: now,
          legs: [
            {
              kind: 'GL',
              glCode: GlAccountCode.CASH_CLEARING,
              side: 'DEBIT',
              amount: roundedOpening,
            },
            {
              kind: 'CUSTOMER',
              accountId: opened.id,
              side: 'CREDIT',
              amount: roundedOpening,
              balanceAfter: roundedOpening,
            },
          ],
        })

        await this.accountRepository.setOpeningBalance(tx, opened)
        await this.accountRepository.upsertDailyBalance(tx, {
          accountId: opened.id,
          balanceDateUtc: getUtcDayBounds(now).utcDateString,
          balanceAfter: opened.balance,
          recordedAt: now,
        })
      }

      await this.outboxWriter.append(
        tx,
        toAccountsOutboxMessages(
          opened.getDomainEvents(),
          {
            actorId: command.actorId,
            role: command.actorRole,
            requestId: command.requestId,
          },
          () => this.idGenerator.nextId(),
        ),
      )
      opened.clearDomainEvents()

      return { account: opened, decision: evaluated }
    })

    return toAccountSummaryView(account, Money.zero(), decision.riskTier, decision.overdraftLimit)
  }

  async listMyAccounts(query: ListMyAccountsQuery): Promise<ListMyAccountsResult> {
    const { items, total } = await this.accountRepository.findByUserIdPaginated({
      userId: query.userId,
      page: query.page,
      pageSize: query.pageSize,
      accountType: query.accountType,
      accountStatus: query.accountStatus,
    })

    const accountIds = items.map((account) => account.id)
    const [pendingHoldsMap, riskProfile] = await Promise.all([
      accountIds.length > 0
        ? this.ledgerRepository.getPendingHoldTotalsForAccounts(accountIds)
        : Promise.resolve(new Map<string, Money>()),
      this.riskEvaluationPort.getRiskProfileByUserId(query.userId),
    ])

    const data = items.map((account) => {
      const pendingHolds = pendingHoldsMap.get(account.id) ?? Money.zero()
      const trustTier = riskProfile?.riskTier ?? fallbackRiskTier(account)
      return toAccountSummaryView(
        account,
        pendingHolds,
        trustTier,
        riskProfile?.currentOverdraftLimit,
      )
    })

    return {
      object: 'list',
      data,
      page: query.page,
      pageSize: query.pageSize,
      total,
      hasMore: query.page * query.pageSize < total,
    }
  }

  async getAccountById(query: GetAccountByIdQuery): Promise<AccountSummaryView> {
    const account = await this.accountRepository.findById(query.accountId)
    if (!account) {
      throw new DomainError(ErrorCode.ERR_NOT_FOUND)
    }

    if (query.actorRole === Role.CUSTOMER && account.userId !== query.actorId) {
      await this.#recordStandaloneAuditSafely([
        toForbiddenResourceAuditMessage({
          eventId: this.idGenerator.nextId(),
          actorId: query.actorId,
          role: query.actorRole,
          accountId: account.id,
          requestId: query.requestId,
          occurredAt: this.clock.now(),
        }),
      ])
      throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
    }

    const [pendingHolds, riskProfile] = await Promise.all([
      this.ledgerRepository.getPendingHoldTotal(account.id),
      this.riskEvaluationPort.getRiskProfileByUserId(account.userId),
    ])

    const trustTier = riskProfile?.riskTier ?? fallbackRiskTier(account)
    return toAccountSummaryView(
      account,
      pendingHolds,
      trustTier,
      riskProfile?.currentOverdraftLimit,
    )
  }

  async getTransactionHistory(
    query: GetTransactionHistoryQuery,
  ): Promise<TransactionHistoryResult> {
    const fromDate = query.from === undefined ? undefined : new Date(query.from)
    const toDate = query.to === undefined ? undefined : new Date(query.to)

    if (fromDate !== undefined && toDate !== undefined && fromDate.getTime() > toDate.getTime()) {
      throw new DomainError(ErrorCode.ERR_INVALID_DATE_RANGE)
    }

    let scopedAccountIds: readonly string[] | undefined
    let participantAccountIds: readonly string[] | undefined
    if (query.accountId !== undefined) {
      const account = await this.accountRepository.findById(query.accountId)
      if (!account) {
        throw new DomainError(ErrorCode.ERR_NOT_FOUND)
      }
      if (query.actorRole === Role.CUSTOMER && account.userId !== query.actorId) {
        await this.#recordStandaloneAuditSafely([
          toForbiddenResourceAuditMessage({
            eventId: this.idGenerator.nextId(),
            actorId: query.actorId,
            role: query.actorRole,
            accountId: account.id,
            requestId: query.requestId,
            occurredAt: this.clock.now(),
          }),
        ])
        throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
      }
    }

    if (query.actorRole === Role.CUSTOMER && query.accountId === undefined) {
      scopedAccountIds = await this.accountRepository.findAccountIdsByUserId(query.actorId)
      if (scopedAccountIds.length === 0) {
        return {
          object: 'list',
          data: [],
          nextCursor: null,
          hasMore: false,
        }
      }
    } else if (query.actorRole !== Role.CUSTOMER) {
      participantAccountIds = await this.accountRepository.findAccountIdsByUserId(query.actorId)
    }

    const decodedCursor = query.cursor === undefined ? undefined : decodeHistoryCursor(query.cursor)

    const result = await this.ledgerRepository.findTransactionHistory({
      scopedAccountIds,
      participantAccountIds,
      accountId: query.accountId,
      transactionType: query.transactionType,
      status: query.status,
      from: fromDate,
      to: toDate,
      cursor: decodedCursor,
      pageSize: query.pageSize,
    })

    const lastItem = result.items.at(-1)
    const nextCursor = result.hasMore && lastItem ? encodeHistoryCursor(lastItem) : null

    return {
      object: 'list',
      data: result.items.map((item) => toHistoryItemView(item)),
      nextCursor,
      hasMore: result.hasMore,
    }
  }

  async deposit(command: DepositCommand): Promise<IdempotentMutationResult<DepositReceiptView>> {
    const amount = Money.parsePositiveAmount(command.amount, ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT)
    const referenceNote = command.referenceNote ?? null
    const scope: IdempotencyScope = {
      userId: command.idempotency.userId,
      method: command.idempotency.method,
      path: command.idempotency.path,
      idempotencyKey: command.idempotency.idempotencyKey,
    }

    try {
      return await this.unitOfWork.run<IdempotentMutationResult<DepositReceiptView>>(async (tx) => {
        const account = await this.accountRepository.findByIdForUpdate(tx, command.accountId)
        if (!account) {
          throw new DomainError(ErrorCode.ERR_NOT_FOUND)
        }
        if (account.userId !== command.actorId) {
          throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
        }

        const now = this.clock.now()
        const existing = await this.idempotencyStore.findActiveRecord(tx, scope, now)
        if (existing.found) {
          if (existing.requestHash !== command.idempotency.requestHash) {
            throw new DomainError(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
          }
          return {
            replayed: true,
            status: existing.responseStatus,
            body: existing.responseBody,
          }
        }
        await this.idempotencyStore.deleteExpiredRecord(tx, scope, now)

        const expectedVersion = account.version
        const transactionId = this.idGenerator.nextId()
        const outcome = account.deposit({
          amount,
          transactionId,
          eventId: this.idGenerator.nextId(),
          occurredAt: now,
          referenceNote,
        })

        const receipt: DepositReceiptView = {
          transactionId,
          accountId: account.id,
          transactionType: 'DEPOSIT',
          status: 'COMPLETED',
          amount: amount.roundToStorage().toDb(),
          currency: 'USD',
          balanceAfter: outcome.balanceAfter.toDb(),
          amlFlagged: outcome.amlFlagged,
          referenceNote,
          createdAt: now.toISOString(),
        }

        await this.accountRepository.updateBalanceAndVersion(tx, account, expectedVersion)
        await this.accountRepository.upsertDailyBalance(tx, {
          accountId: account.id,
          balanceDateUtc: getUtcDayBounds(now).utcDateString,
          balanceAfter: account.balance,
          recordedAt: now,
        })

        await this.ledgerRepository.postTransactionWithJournal(tx, {
          transactionId,
          sourceAccountId: null,
          destinationAccountId: account.id,
          merchantId: null,
          transactionType: 'DEPOSIT',
          status: 'COMPLETED',
          amount: amount.roundToStorage(),
          feeAmount: Money.zero(),
          referenceNote,
          amlFlagged: outcome.amlFlagged,
          idempotencyKey: scope.idempotencyKey,
          createdAt: now,
          settledAt: now,
          legs: [
            {
              kind: 'GL',
              glCode: GlAccountCode.CASH_CLEARING,
              side: 'DEBIT',
              amount: amount.roundToStorage(),
            },
            {
              kind: 'CUSTOMER',
              accountId: account.id,
              side: 'CREDIT',
              amount: amount.roundToStorage(),
              balanceAfter: outcome.balanceAfter,
            },
          ],
        })

        await this.idempotencyStore.saveRecord(tx, {
          ...scope,
          requestHash: command.idempotency.requestHash,
          responseStatus: 201,
          responseBody: { ...receipt },
          createdAt: now,
          expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
        })

        await this.outboxWriter.append(
          tx,
          toAccountsOutboxMessages(
            account.getDomainEvents(),
            {
              actorId: command.actorId,
              role: command.actorRole,
              requestId: command.requestId,
            },
            () => this.idGenerator.nextId(),
          ),
        )
        account.clearDomainEvents()

        return { replayed: false, body: receipt }
      })
    } catch (error) {
      if (error instanceof DomainError) {
        if (error.code === ErrorCode.ERR_TX_ROLLBACK) {
          const replay = await this.#recoverIdempotentReplay(scope, command.idempotency.requestHash)
          if (replay !== null) {
            return replay
          }
        }
        await this.#auditDepositFailure(command, amount, error)
        throw error
      }
      throw error
    }
  }

  async withdraw(
    command: WithdrawalCommand,
  ): Promise<IdempotentMutationResult<WithdrawalReceiptView>> {
    const amount = Money.parsePositiveAmount(command.amount, ErrorCode.ERR_INVALID_AMOUNT)
    const referenceNote = command.referenceNote ?? null
    const scope: IdempotencyScope = {
      userId: command.idempotency.userId,
      method: command.idempotency.method,
      path: command.idempotency.path,
      idempotencyKey: command.idempotency.idempotencyKey,
    }

    // Read risk profile before opening the row-locked account transaction (ADR 0005, ADR 0007).
    const riskProfile = await this.riskEvaluationPort.getRiskProfileByUserId(command.actorId)

    try {
      return await this.unitOfWork.run<IdempotentMutationResult<WithdrawalReceiptView>>(
        async (tx) => {
          const account = await this.accountRepository.findByIdForUpdate(tx, command.accountId)
          if (!account) {
            throw new DomainError(ErrorCode.ERR_NOT_FOUND)
          }
          if (account.userId !== command.actorId) {
            throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
          }

          const now = this.clock.now()
          const existing = await this.idempotencyStore.findActiveRecord(tx, scope, now)
          if (existing.found) {
            if (existing.requestHash !== command.idempotency.requestHash) {
              throw new DomainError(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
            }
            return {
              replayed: true,
              status: existing.responseStatus,
              body: existing.responseBody,
            }
          }
          await this.idempotencyStore.deleteExpiredRecord(tx, scope, now)

          const { utcDayStart, utcDayEnd, utcDateString } = getUtcDayBounds(now)
          const dailyWithdrawnSoFar = await this.ledgerRepository.getDailyWithdrawalTotalUtc(
            tx,
            account.id,
            utcDayStart,
            utcDayEnd,
          )
          const pendingHolds = await this.ledgerRepository.getPendingHoldTotal(account.id, tx)

          const expectedVersion = account.version
          const transactionId = this.idGenerator.nextId()
          const outcome = account.withdraw({
            amount,
            dailyWithdrawnSoFar,
            pendingHolds,
            riskCurrentOverdraftLimit: riskProfile?.currentOverdraftLimit,
            transactionId,
            eventId: this.idGenerator.nextId(),
            occurredAt: now,
            referenceNote,
          })

          const receipt: WithdrawalReceiptView = {
            transactionId,
            accountId: account.id,
            transactionType: 'WITHDRAWAL',
            status: 'COMPLETED',
            amount: amount.roundToStorage().toDb(),
            currency: 'USD',
            balanceAfter: outcome.balanceAfter.toDb(),
            amlFlagged: outcome.amlFlagged,
            referenceNote,
            createdAt: now.toISOString(),
          }

          await this.accountRepository.updateBalanceAndVersion(tx, account, expectedVersion)
          await this.accountRepository.upsertDailyBalance(tx, {
            accountId: account.id,
            balanceDateUtc: utcDateString,
            balanceAfter: account.balance,
            recordedAt: now,
          })

          await this.ledgerRepository.postTransactionWithJournal(tx, {
            transactionId,
            sourceAccountId: account.id,
            destinationAccountId: null,
            merchantId: null,
            transactionType: 'WITHDRAWAL',
            status: 'COMPLETED',
            amount: amount.roundToStorage(),
            feeAmount: Money.zero(),
            referenceNote,
            amlFlagged: outcome.amlFlagged,
            idempotencyKey: scope.idempotencyKey,
            createdAt: now,
            settledAt: now,
            legs: [
              {
                kind: 'CUSTOMER',
                accountId: account.id,
                side: 'DEBIT',
                amount: amount.roundToStorage(),
                balanceAfter: outcome.balanceAfter,
              },
              {
                kind: 'GL',
                glCode: GlAccountCode.CASH_CLEARING,
                side: 'CREDIT',
                amount: amount.roundToStorage(),
              },
            ],
          })

          await this.idempotencyStore.saveRecord(tx, {
            ...scope,
            requestHash: command.idempotency.requestHash,
            responseStatus: 201,
            responseBody: { ...receipt },
            createdAt: now,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
          })

          await this.outboxWriter.append(
            tx,
            toAccountsOutboxMessages(
              account.getDomainEvents(),
              {
                actorId: command.actorId,
                role: command.actorRole,
                requestId: command.requestId,
              },
              () => this.idGenerator.nextId(),
            ),
          )
          account.clearDomainEvents()

          return { replayed: false, body: receipt }
        },
      )
    } catch (error) {
      if (error instanceof DomainError) {
        if (error.code === ErrorCode.ERR_TX_ROLLBACK) {
          const replay = await this.#recoverIdempotentReplay(scope, command.idempotency.requestHash)
          if (replay !== null) {
            return replay
          }
        }
        await this.#auditWithdrawalFailure(command, amount, error)
        throw error
      }
      throw error
    }
  }

  async #recoverIdempotentReplay(
    scope: IdempotencyScope,
    requestHash: string,
  ): Promise<{
    readonly replayed: true
    readonly status: number
    readonly body: Record<string, unknown>
  } | null> {
    const existing = await this.idempotencyStore.findActiveRecordOutsideTx(scope, this.clock.now())
    if (!existing.found) {
      return null
    }
    if (existing.requestHash !== requestHash) {
      throw new DomainError(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
    }
    return {
      replayed: true,
      status: existing.responseStatus,
      body: existing.responseBody,
    }
  }

  async #auditDepositFailure(
    command: DepositCommand,
    amount: Money,
    error: DomainError,
  ): Promise<void> {
    const occurredAt = this.clock.now()
    if (error.code === ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED) {
      await this.#recordStandaloneAuditSafely([
        toDepositCeilingAmlAuditMessage({
          eventId: this.idGenerator.nextId(),
          actorId: command.actorId,
          role: command.actorRole,
          accountId: command.accountId,
          amount,
          requestId: command.requestId,
          occurredAt,
        }),
      ])
      return
    }
    if (error.code === ErrorCode.ERR_FORBIDDEN_RESOURCE) {
      await this.#recordStandaloneAuditSafely([
        toForbiddenResourceAuditMessage({
          eventId: this.idGenerator.nextId(),
          actorId: command.actorId,
          role: command.actorRole,
          accountId: command.accountId,
          requestId: command.requestId,
          occurredAt,
        }),
      ])
      return
    }
    if (error.code === ErrorCode.ERR_ACCOUNT_STATE_INVALID) {
      await this.#recordStandaloneAuditSafely([
        toFinancialFailureAuditMessage({
          eventId: this.idGenerator.nextId(),
          eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.DEPOSIT_FAILED,
          actorId: command.actorId,
          role: command.actorRole,
          accountId: command.accountId,
          amount,
          reasonCode: error.code,
          requestId: command.requestId,
          occurredAt,
        }),
      ])
    }
  }

  async #auditWithdrawalFailure(
    command: WithdrawalCommand,
    amount: Money,
    error: DomainError,
  ): Promise<void> {
    const occurredAt = this.clock.now()
    if (error.code === ErrorCode.ERR_FORBIDDEN_RESOURCE) {
      await this.#recordStandaloneAuditSafely([
        toForbiddenResourceAuditMessage({
          eventId: this.idGenerator.nextId(),
          actorId: command.actorId,
          role: command.actorRole,
          accountId: command.accountId,
          requestId: command.requestId,
          occurredAt,
        }),
      ])
      return
    }
    if (
      error.code === ErrorCode.ERR_ACCOUNT_STATE_INVALID ||
      error.code === ErrorCode.ERR_DAILY_LIMIT_EXCEEDED ||
      error.code === ErrorCode.ERR_INSUFFICIENT_FUNDS
    ) {
      await this.#recordStandaloneAuditSafely([
        toFinancialFailureAuditMessage({
          eventId: this.idGenerator.nextId(),
          eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_FAILED,
          actorId: command.actorId,
          role: command.actorRole,
          accountId: command.accountId,
          amount,
          reasonCode: error.code,
          requestId: command.requestId,
          occurredAt,
        }),
      ])
    }
  }

  async #recordStandaloneAuditSafely(
    messages: Parameters<OutboxWriterPort['append']>[1],
  ): Promise<void> {
    if (messages.length === 0) {
      return
    }
    try {
      await this.unitOfWork.run(async (tx) => {
        await this.outboxWriter.append(tx, messages)
      })
    } catch {
      // Never mask the original business DomainError if secondary failure auditing fails.
    }
  }
}
