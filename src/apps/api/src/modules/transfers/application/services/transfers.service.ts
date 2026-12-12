import { Inject, Injectable } from '@nestjs/common'

import { ACCOUNT_LEDGER_PORT_TOKEN } from '@/modules/accounts/application/ports/account-ledger.port.js'
import { RECOVERY_COOLDOWN_PORT_TOKEN } from '@/modules/auth/application/ports/recovery-cooldown.port.js'
import { STEP_UP_MFA_PORT_TOKEN } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import {
  toTransferFailureAuditMessage,
  toTransferForbiddenAuditMessage,
  toTransfersOutboxMessages,
} from '@/modules/transfers/application/services/transfers-outbox.mapper.js'
import { TransferAggregate } from '@/modules/transfers/domain/aggregates/transfer.aggregate.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { ID_GENERATOR_PORT_TOKEN } from '@/shared-kernel/application/ports/id-generator.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type {
  AccountLedgerPort,
  TransferDestinationRef,
  TransferIdempotencyContext,
} from '@/modules/accounts/application/ports/account-ledger.port.js'
import type { RecoveryCooldownPort } from '@/modules/auth/application/ports/recovery-cooldown.port.js'
import type { StepUpMfaPort } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000

const AUDITED_TRANSFER_FAILURES = new Set<string>([
  ErrorCode.ERR_ACCOUNT_STATE_INVALID,
  ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT,
  ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT,
  ErrorCode.ERR_DAILY_LIMIT_EXCEEDED,
  ErrorCode.ERR_STEP_UP_MFA_REQUIRED,
  ErrorCode.ERR_INSUFFICIENT_FUNDS,
])

export interface CreateTransferCommand {
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
  readonly fromAccountId: string
  readonly toAccountId?: string
  readonly toAccountNumber?: string
  readonly amount: string
  readonly referenceNote?: string
  readonly stepUpToken?: string
  readonly idempotency: TransferIdempotencyContext
}

export interface TransferReceiptView {
  readonly transferId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly toAccountId: string
  readonly transactionType: 'TRANSFER'
  readonly status: 'PENDING_SETTLEMENT' | 'COMPLETED' | 'FAILED' | 'REVERSED'
  readonly amount: string
  readonly currency: 'USD'
  readonly balanceAfter: string | null
  readonly amlFlagged: boolean
  readonly referenceNote: string | null
  readonly createdAt: string
}

export type TransferMutationResult =
  | { readonly replayed: false; readonly body: TransferReceiptView }
  | {
      readonly replayed: true
      readonly status: number
      readonly body: Record<string, unknown>
    }

export interface GetTransferByIdQuery {
  readonly transferId: string
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
}

function getUtcDayRange(now: Date): { readonly utcDayStart: Date; readonly utcDayEnd: Date } {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  const day = now.getUTCDate()
  return {
    utcDayStart: new Date(Date.UTC(year, month, day, 0, 0, 0, 0)),
    utcDayEnd: new Date(Date.UTC(year, month, day + 1, 0, 0, 0, 0)),
  }
}

@Injectable()
export class TransfersService {
  constructor(
    @Inject(ACCOUNT_LEDGER_PORT_TOKEN)
    private readonly accountLedgerPort: AccountLedgerPort,
    @Inject(OUTBOX_WRITER_PORT_TOKEN)
    private readonly outboxWriter: OutboxWriterPort,
    @Inject(STEP_UP_MFA_PORT_TOKEN)
    private readonly stepUpMfaPort: StepUpMfaPort,
    @Inject(RECOVERY_COOLDOWN_PORT_TOKEN)
    private readonly recoveryCooldownPort: RecoveryCooldownPort,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
    @Inject(ID_GENERATOR_PORT_TOKEN)
    private readonly idGenerator: IdGeneratorPort,
  ) {}

  async createTransfer(command: CreateTransferCommand): Promise<TransferMutationResult> {
    const amount = Money.parsePositiveAmount(command.amount, ErrorCode.ERR_INVALID_AMOUNT)
    const destinationRef = this.#resolveDestinationRef(command)
    if (destinationRef.kind === 'ID') {
      TransferAggregate.assertNotSelfTransfer(command.fromAccountId, destinationRef.accountId)
    }

    const referenceNote = command.referenceNote ?? null
    const preCheckNow = this.clock.now()

    // Check committed replay before verifying single-use step-up MFA or opening a DB tx.
    const preReplay = await this.accountLedgerPort.findIdempotencyOutsideTx(
      command.idempotency,
      preCheckNow,
    )
    if (preReplay !== null) {
      return {
        replayed: true,
        status: preReplay.responseStatus,
        body: preReplay.responseBody,
      }
    }

    // Query auth cooldown and risk suspension outside the row-locked DB transaction (ADR 0007).
    const [cooldownStatus, riskCurrentOverdraftLimit] = await Promise.all([
      this.recoveryCooldownPort.getCooldownStatus(command.actorId),
      this.accountLedgerPort.getEffectiveOverdraftLimit(command.actorId),
    ])
    const inRecoveryCooldown = cooldownStatus.active

    const requiresStepUp = TransferAggregate.requiresStepUpMfa(amount)
    let stepUpVerified = false
    if (requiresStepUp) {
      // Pre-validate accounts, daily limits, and balance capacity on pool reads before touching
      // single-use step-up MFA so deterministic domain errors never burn the token (ADR 0007).
      const { utcDayStart, utcDayEnd } = getUtcDayRange(preCheckNow)
      const preFlight = await this.accountLedgerPort.getTransferPreFlightContext(
        command.fromAccountId,
        destinationRef,
        command.actorId,
        utcDayStart,
        utcDayEnd,
      )
      try {
        if (!preFlight.source) {
          throw new DomainError(ErrorCode.ERR_NOT_FOUND)
        }
        if (preFlight.source.userId !== command.actorId) {
          throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
        }
        if (preFlight.destination !== null) {
          TransferAggregate.assertNotSelfTransfer(
            command.fromAccountId,
            preFlight.destination.accountId,
          )
        }
        TransferAggregate.execute({
          transferId: '00000000-0000-4000-8000-000000000000',
          eventId: '00000000-0000-4000-8000-000000000000',
          actorUserId: command.actorId,
          source: preFlight.source,
          destination: preFlight.destination,
          amount,
          sourcePendingHolds: preFlight.sourcePendingHolds,
          riskCurrentOverdraftLimit,
          dailyTransferTotalUtc: preFlight.dailyTransferTotalUtc,
          dailyOutboundTotalUtc: preFlight.dailyOutboundTotalUtc,
          inRecoveryCooldown,
          stepUpVerified: true,
          referenceNote,
          occurredAt: preCheckNow,
        })
      } catch (error) {
        if (error instanceof DomainError) {
          await this.#auditTransferFailureSafely(command, amount, error)
        }
        throw error
      }

      // Trade-off (ADR 0007): pre-flight checks above avoid burning the single-use step-up MFA
      // token on deterministic domain errors; however, a rare post-verify `409 ERR_CONCURRENT_TX_CONFLICT`
      // lock timeout intentionally requires a fresh step-up token because Redis I/O is prohibited
      // inside the row-locked DB transaction.
      const trimmedToken = command.stepUpToken?.trim()
      const stepUpPayload =
        destinationRef.kind === 'ID'
          ? ({
              action: 'TRANSFER',
              fromAccountId: command.fromAccountId,
              toAccountId: destinationRef.accountId,
              amount: amount.toDb(),
            } as const)
          : ({
              action: 'TRANSFER',
              fromAccountId: command.fromAccountId,
              toAccountNumber: destinationRef.accountNumber,
              amount: amount.toDb(),
            } as const)
      try {
        await this.stepUpMfaPort.verifyAndConsume({
          userId: command.actorId,
          role: command.actorRole,
          payload: stepUpPayload,
          token: trimmedToken === undefined || trimmedToken.length === 0 ? undefined : trimmedToken,
          requestId: command.requestId,
        })
        stepUpVerified = true
      } catch (error) {
        if (error instanceof DomainError && error.code === ErrorCode.ERR_STEP_UP_MFA_REQUIRED) {
          await this.#auditTransferFailureSafely(command, amount, error)
        }
        throw error
      }
    }

    try {
      return await this.accountLedgerPort.executeInTransaction<TransferMutationResult>(
        async (tx) => {
          const { source, destination } = await this.accountLedgerPort.lockAccountsForTransfer(
            tx,
            command.fromAccountId,
            destinationRef,
            inRecoveryCooldown ? command.actorId : undefined,
          )

          if (!source) {
            throw new DomainError(ErrorCode.ERR_NOT_FOUND)
          }
          if (source.userId !== command.actorId) {
            throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
          }

          const now = this.clock.now()
          const replay = await this.accountLedgerPort.checkIdempotencyInTx(
            tx,
            command.idempotency,
            now,
          )
          if (replay !== null) {
            return {
              replayed: true,
              status: replay.responseStatus,
              body: replay.responseBody,
            }
          }

          if (destination !== null) {
            TransferAggregate.assertNotSelfTransfer(source.accountId, destination.accountId)
          }

          const { utcDayStart, utcDayEnd } = getUtcDayRange(now)
          const sourcePendingHolds = await this.accountLedgerPort.getPendingHoldTotal(
            tx,
            source.accountId,
          )
          const dailyTransferTotalUtc = await this.accountLedgerPort.getDailyTransferTotalUtc(
            tx,
            source.accountId,
            utcDayStart,
            utcDayEnd,
          )
          const dailyOutboundTotalUtc =
            await this.accountLedgerPort.getDailyOutboundTotalForUserUtc(
              tx,
              command.actorId,
              utcDayStart,
              utcDayEnd,
            )

          const transferId = this.idGenerator.nextId()
          const transfer = TransferAggregate.execute({
            transferId,
            eventId: this.idGenerator.nextId(),
            actorUserId: command.actorId,
            source,
            destination,
            amount,
            sourcePendingHolds,
            riskCurrentOverdraftLimit,
            dailyTransferTotalUtc,
            dailyOutboundTotalUtc,
            inRecoveryCooldown,
            stepUpVerified,
            referenceNote,
            occurredAt: now,
          })

          const receipt: TransferReceiptView = {
            transferId: transfer.transferId,
            transactionId: transfer.transferId,
            fromAccountId: transfer.fromAccountId,
            toAccountId: transfer.toAccountId,
            transactionType: 'TRANSFER',
            status: 'COMPLETED',
            amount: transfer.amount.toDb(),
            currency: 'USD',
            balanceAfter: transfer.sourceBalanceAfter.toDb(),
            amlFlagged: transfer.amlFlagged,
            referenceNote: transfer.referenceNote,
            createdAt: transfer.createdAt.toISOString(),
          }

          if (!destination) {
            throw new DomainError(ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT)
          }

          await this.accountLedgerPort.applyTransferPosting(tx, {
            source,
            newSourceBalance: transfer.sourceBalanceAfter,
            destination,
            newDestinationBalance: transfer.destinationBalanceAfter,
            transactionId: transfer.transferId,
            amount: transfer.amount,
            amlFlagged: transfer.amlFlagged,
            referenceNote: transfer.referenceNote,
            occurredAt: now,
            idempotency: {
              scope: {
                userId: command.idempotency.userId,
                method: command.idempotency.method,
                path: command.idempotency.path,
                idempotencyKey: command.idempotency.idempotencyKey,
              },
              requestHash: command.idempotency.requestHash,
              responseStatus: 201,
              responseBody: { ...receipt },
              expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
            },
          })

          await this.outboxWriter.append(
            tx,
            toTransfersOutboxMessages(
              transfer.getDomainEvents(),
              {
                actorId: command.actorId,
                role: command.actorRole,
                requestId: command.requestId,
              },
              () => this.idGenerator.nextId(),
            ),
          )
          transfer.clearDomainEvents()

          return { replayed: false, body: receipt }
        },
      )
    } catch (error) {
      if (error instanceof DomainError) {
        if (error.code === ErrorCode.ERR_TX_ROLLBACK) {
          const replay = await this.accountLedgerPort.findIdempotencyOutsideTx(
            command.idempotency,
            this.clock.now(),
          )
          if (replay !== null) {
            return {
              replayed: true,
              status: replay.responseStatus,
              body: replay.responseBody,
            }
          }
        }
        await this.#auditTransferFailureSafely(command, amount, error)
        throw error
      }
      throw error
    }
  }

  async getTransferById(query: GetTransferByIdQuery): Promise<TransferReceiptView> {
    const record = await this.accountLedgerPort.findTransferById(query.transferId)
    if (!record) {
      throw new DomainError(ErrorCode.ERR_NOT_FOUND)
    }

    const isParticipant =
      query.actorId === record.sourceUserId || query.actorId === record.destinationUserId
    if (query.actorRole === Role.CUSTOMER && !isParticipant) {
      try {
        await this.accountLedgerPort.recordStandaloneAudit([
          toTransferForbiddenAuditMessage({
            eventId: this.idGenerator.nextId(),
            actorId: query.actorId,
            role: query.actorRole,
            accountId: record.fromAccountId,
            resourceId: record.transferId,
            requestId: query.requestId,
            occurredAt: this.clock.now(),
          }),
        ])
      } catch {
        // Never mask ERR_FORBIDDEN_RESOURCE if secondary audit fails.
      }
      throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
    }

    let balanceAfter: Money | null = null
    if (query.actorId === record.sourceUserId) {
      balanceAfter = record.sourceBalanceAfter
    } else if (query.actorId === record.destinationUserId) {
      balanceAfter = record.destinationBalanceAfter
    }

    return {
      transferId: record.transferId,
      transactionId: record.transactionId,
      fromAccountId: record.fromAccountId,
      toAccountId: record.toAccountId,
      transactionType: 'TRANSFER',
      status: record.status,
      amount: record.amount.toDb(),
      currency: record.currency,
      balanceAfter: balanceAfter ? balanceAfter.toDb() : null,
      amlFlagged: record.amlFlagged,
      referenceNote: record.referenceNote,
      createdAt: record.createdAt.toISOString(),
    }
  }

  #resolveDestinationRef(command: CreateTransferCommand): TransferDestinationRef {
    const hasAccountId = command.toAccountId !== undefined
    const hasAccountNumber = command.toAccountNumber !== undefined
    if (hasAccountId === hasAccountNumber) {
      throw new DomainError(ErrorCode.ERR_VALIDATION_FAILED)
    }
    if (command.toAccountId !== undefined) {
      return { kind: 'ID', accountId: command.toAccountId }
    }
    return { kind: 'NUMBER', accountNumber: command.toAccountNumber as string }
  }

  async #auditTransferFailureSafely(
    command: CreateTransferCommand,
    amount: Money,
    error: DomainError,
  ): Promise<void> {
    const occurredAt = this.clock.now()
    try {
      if (error.code === ErrorCode.ERR_FORBIDDEN_RESOURCE) {
        await this.accountLedgerPort.recordStandaloneAudit([
          toTransferForbiddenAuditMessage({
            eventId: this.idGenerator.nextId(),
            actorId: command.actorId,
            role: command.actorRole,
            accountId: command.fromAccountId,
            resourceId: command.fromAccountId,
            requestId: command.requestId,
            occurredAt,
          }),
        ])
        return
      }
      if (AUDITED_TRANSFER_FAILURES.has(error.code)) {
        await this.accountLedgerPort.recordStandaloneAudit([
          toTransferFailureAuditMessage({
            eventId: this.idGenerator.nextId(),
            actorId: command.actorId,
            role: command.actorRole,
            fromAccountId: command.fromAccountId,
            toAccountId: command.toAccountId ?? null,
            toAccountNumber: command.toAccountNumber ?? null,
            amount,
            reasonCode: error.code,
            requestId: command.requestId,
            occurredAt,
          }),
        ])
      }
    } catch {
      // Never mask original DomainError.
    }
  }
}
