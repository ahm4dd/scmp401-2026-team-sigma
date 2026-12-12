import { Inject, Injectable } from '@nestjs/common'

import { ACCOUNT_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/account.repository.port.js'
import { ACCOUNTS_UNIT_OF_WORK_TOKEN } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import { AUTH_SESSION_REVOCATION_PORT_TOKEN } from '@/modules/auth/application/ports/session-revocation.port.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type {
  AccountGovernancePort,
  AccountGovernanceSnapshot,
  FreezeAccountPortInput,
  GovernanceMutationOutcome,
  UnfreezeAccountPortInput,
} from '@/modules/accounts/application/ports/account-governance.port.js'
import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import type { SessionRevocationPort } from '@/modules/auth/application/ports/session-revocation.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'

const ACCOUNT_RESOURCE = 'account'

function clampRequestId(requestId: string): string {
  return requestId.slice(0, 64)
}

/**
 * Transaction-bound adapter executing atomic account freeze/unfreeze state transitions,
 * optimistic ETag version enforcement, DB session revocation, and outbox event appends
 * (SR-1.5, SR-4.4, ADR 0003, ADR 0007, ADR 0013).
 */
@Injectable()
export class AccountGovernanceAdapter implements AccountGovernancePort {
  constructor(
    @Inject(ACCOUNTS_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: AccountsUnitOfWorkPort,
    @Inject(ACCOUNT_REPOSITORY_PORT_TOKEN)
    private readonly accountRepository: AccountRepositoryPort,
    @Inject(AUTH_SESSION_REVOCATION_PORT_TOKEN)
    private readonly sessionRevocationPort: SessionRevocationPort,
    @Inject(OUTBOX_WRITER_PORT_TOKEN)
    private readonly outboxWriter: OutboxWriterPort,
  ) {}

  async getAccountGovernanceSnapshot(accountId: string): Promise<AccountGovernanceSnapshot | null> {
    const account = await this.accountRepository.findById(accountId)
    if (!account) {
      return null
    }
    return {
      accountId: account.id,
      accountNumber: account.accountNumber,
      userId: account.userId,
      status: account.status,
      version: account.version,
    }
  }

  async freezeAccount(input: FreezeAccountPortInput): Promise<GovernanceMutationOutcome> {
    return this.unitOfWork.run(async (tx) => {
      const account = await this.accountRepository.findByIdForUpdate(tx, input.accountId)
      if (!account) {
        throw new DomainError(ErrorCode.ERR_NOT_FOUND)
      }
      if (account.version !== input.expectedVersion) {
        throw new DomainError(ErrorCode.ERR_PRECONDITION_FAILED)
      }
      if (account.status !== 'ACTIVE') {
        throw new DomainError(ErrorCode.ERR_ACCOUNT_STATE_INVALID)
      }

      const previousStatus = account.status
      account.freeze(input.reasonCode, input.occurredAt)

      await this.accountRepository.updateStatusAndVersion(
        tx,
        {
          id: account.id,
          status: account.status,
          freezeReasonCode: account.freezeReasonCode,
          version: account.version,
          updatedAt: account.updatedAt,
        },
        input.expectedVersion,
      )

      // A freeze also blocks the owner's login, in the same commit (SR-4.4, UC-01 1a, ADR 0015).
      await this.sessionRevocationPort.freezeUserInTx(tx, account.userId, input.occurredAt)
      const revokedJtis = await this.sessionRevocationPort.revokeSessionsInTx(tx, account.userId)

      await this.outboxWriter.append(tx, [
        {
          eventId: input.eventId,
          eventType: 'account.frozen',
          aggregateType: ACCOUNT_RESOURCE,
          aggregateId: account.id,
          audit: {
            actorId: input.actorId,
            role: input.actorRole,
            accountId: account.id,
            action: 'account.frozen',
            resourceType: ACCOUNT_RESOURCE,
            resourceId: account.id,
            amount: null,
            outcome: 'SUCCESS',
            reasonCode: input.reasonCode,
            requestId: clampRequestId(input.requestId),
            occurredAt: input.occurredAt.toISOString(),
          },
          data: {
            previousStatus,
            accountStatus: account.status,
            ownerUserId: account.userId,
            notes: input.notes ?? null,
            ownerAuthStatus: 'FROZEN',
            revokedSessionCount: revokedJtis.length,
          },
        },
      ])

      return {
        transition: {
          accountId: account.id,
          accountNumber: account.accountNumber,
          previousStatus,
          accountStatus: account.status,
          reasonCode: input.reasonCode,
          version: account.version,
          sessionsRevoked: true,
          actorId: input.actorId,
          updatedAt: account.updatedAt.toISOString(),
        },
        ownerUserId: account.userId,
        revokedJtis,
      }
    })
  }

  async unfreezeAccount(input: UnfreezeAccountPortInput): Promise<GovernanceMutationOutcome> {
    return this.unitOfWork.run(async (tx) => {
      const account = await this.accountRepository.findByIdForUpdate(tx, input.accountId)
      if (!account) {
        throw new DomainError(ErrorCode.ERR_NOT_FOUND)
      }
      if (account.version !== input.expectedVersion) {
        throw new DomainError(ErrorCode.ERR_PRECONDITION_FAILED)
      }
      if (account.status !== 'FROZEN') {
        throw new DomainError(ErrorCode.ERR_ACCOUNT_STATE_INVALID)
      }

      const previousStatus = account.status
      account.unfreeze(input.occurredAt)

      await this.accountRepository.updateStatusAndVersion(
        tx,
        {
          id: account.id,
          status: account.status,
          freezeReasonCode: account.freezeReasonCode,
          version: account.version,
          updatedAt: account.updatedAt,
        },
        input.expectedVersion,
      )

      // The owner signs in again only when none of their accounts is still frozen. The count runs
      // after auth locks the user row, so it sees any concurrent freeze that committed (ADR 0015).
      const ownerAuthStatus = await this.sessionRevocationPort.releaseUserFreezeInTx(
        tx,
        account.userId,
        input.occurredAt,
        async () => (await this.accountRepository.countFrozenByUserId(tx, account.userId)) === 0,
      )
      const revokedJtis = await this.sessionRevocationPort.revokeSessionsInTx(tx, account.userId)

      await this.outboxWriter.append(tx, [
        {
          eventId: input.eventId,
          eventType: 'account.unfrozen',
          aggregateType: ACCOUNT_RESOURCE,
          aggregateId: account.id,
          audit: {
            actorId: input.actorId,
            role: input.actorRole,
            accountId: account.id,
            action: 'account.unfrozen',
            resourceType: ACCOUNT_RESOURCE,
            resourceId: account.id,
            amount: null,
            outcome: 'SUCCESS',
            reasonCode: input.reasonCode,
            requestId: clampRequestId(input.requestId),
            occurredAt: input.occurredAt.toISOString(),
          },
          data: {
            previousStatus,
            accountStatus: account.status,
            ownerUserId: account.userId,
            complianceReference: input.complianceReference,
            approverNote: input.approverNote ?? null,
            dualLogged: true,
            ownerAuthStatus,
            revokedSessionCount: revokedJtis.length,
          },
        },
      ])

      return {
        transition: {
          accountId: account.id,
          accountNumber: account.accountNumber,
          previousStatus,
          accountStatus: account.status,
          reasonCode: input.reasonCode,
          version: account.version,
          sessionsRevoked: true,
          actorId: input.actorId,
          updatedAt: account.updatedAt.toISOString(),
        },
        ownerUserId: account.userId,
        revokedJtis,
      }
    })
  }
}
