import { Inject, Injectable, Logger } from '@nestjs/common'

import { ACCOUNT_GOVERNANCE_PORT_TOKEN } from '@/modules/accounts/application/ports/account-governance.port.js'
import { AUTH_SESSION_REVOCATION_PORT_TOKEN } from '@/modules/auth/application/ports/session-revocation.port.js'
import { STEP_UP_MFA_PORT_TOKEN } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { ID_GENERATOR_PORT_TOKEN } from '@/shared-kernel/application/ports/id-generator.port.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type {
  AccountGovernancePort,
  AccountGovernanceTransitionResult,
  LookupAccountsForGovernanceResult,
} from '@/modules/accounts/application/ports/account-governance.port.js'
import type { SessionRevocationPort } from '@/modules/auth/application/ports/session-revocation.port.js'
import type { StepUpMfaPort } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

export interface FreezeAccountCommand {
  readonly accountId: string
  readonly expectedVersion: number
  readonly reasonCode: string
  readonly notes?: string
  readonly stepUpToken: string | undefined
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
}

export interface UnfreezeAccountCommand {
  readonly accountId: string
  readonly expectedVersion: number
  readonly reasonCode: string
  readonly complianceReference: string
  readonly approverNote?: string
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
}

export interface LookupAdminAccountsQuery {
  readonly accountNumber?: string
  readonly userId?: string
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
}

/**
 * Administrative Account Governance Service (`freeze` / `unfreeze` / exact lookup, SR-1.5, SR-4.4, ADR 0013).
 *
 * Enforces strong optimistic `If-Match` concurrency control, step-up MFA on freeze,
 * atomic DB session revocation inside TX, and post-commit Redis session eviction.
 */
@Injectable()
export class AdminGovernanceService {
  readonly #logger = new Logger(AdminGovernanceService.name)

  constructor(
    @Inject(ACCOUNT_GOVERNANCE_PORT_TOKEN)
    private readonly accountGovernancePort: AccountGovernancePort,
    @Inject(STEP_UP_MFA_PORT_TOKEN)
    private readonly stepUpMfaPort: StepUpMfaPort,
    @Inject(AUTH_SESSION_REVOCATION_PORT_TOKEN)
    private readonly sessionRevocationPort: SessionRevocationPort,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
    @Inject(ID_GENERATOR_PORT_TOKEN)
    private readonly idGenerator: IdGeneratorPort,
  ) {}

  async freezeAccount(command: FreezeAccountCommand): Promise<AccountGovernanceTransitionResult> {
    const stepUpToken = command.stepUpToken?.trim() ?? ''
    if (stepUpToken.length === 0) {
      throw new DomainError(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)
    }

    // Pre-flight ETag version (412) and state (409) BEFORE consuming a supplied single-use X-Step-Up-Token.
    const snapshot = await this.accountGovernancePort.getAccountGovernanceSnapshot(
      command.accountId,
    )
    if (!snapshot) {
      throw new DomainError(ErrorCode.ERR_NOT_FOUND)
    }
    if (snapshot.version !== command.expectedVersion) {
      throw new DomainError(ErrorCode.ERR_PRECONDITION_FAILED)
    }
    if (snapshot.status !== 'ACTIVE') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_STATE_INVALID)
    }

    await this.stepUpMfaPort.verifyAndConsume({
      userId: command.actorId,
      role: command.actorRole,
      payload: {
        action: 'ACCOUNT_FREEZE',
        accountId: command.accountId,
        reasonCode: command.reasonCode,
      },
      token: stepUpToken,
      requestId: command.requestId,
    })

    const outcome = await this.accountGovernancePort.freezeAccount({
      accountId: command.accountId,
      expectedVersion: command.expectedVersion,
      reasonCode: command.reasonCode,
      ...(command.notes === undefined ? {} : { notes: command.notes }),
      actorId: command.actorId,
      actorRole: command.actorRole,
      requestId: command.requestId,
      eventId: this.idGenerator.nextId(),
      occurredAt: this.clock.now(),
    })

    // Strictly post-commit Redis session eviction (SR-4.4, ADR 0007).
    await this.sessionRevocationPort.evictRevokedSessionsFromCache(
      outcome.ownerUserId,
      outcome.revokedJtis,
    )

    return outcome.transition
  }

  async unfreezeAccount(
    command: UnfreezeAccountCommand,
  ): Promise<AccountGovernanceTransitionResult> {
    const outcome = await this.accountGovernancePort.unfreezeAccount({
      accountId: command.accountId,
      expectedVersion: command.expectedVersion,
      reasonCode: command.reasonCode,
      complianceReference: command.complianceReference,
      ...(command.approverNote === undefined ? {} : { approverNote: command.approverNote }),
      actorId: command.actorId,
      actorRole: command.actorRole,
      requestId: command.requestId,
      eventId: this.idGenerator.nextId(),
      occurredAt: this.clock.now(),
    })

    await this.sessionRevocationPort.evictRevokedSessionsFromCache(
      outcome.ownerUserId,
      outcome.revokedJtis,
    )

    // Dual-logged governance event (outbox_events + sanitized application operational log; no PII).
    this.#logger.log({
      eventType: 'account.unfrozen',
      accountId: outcome.transition.accountId,
      actorId: command.actorId,
      reasonCode: command.reasonCode,
      complianceReference: command.complianceReference,
      requestId: command.requestId,
      dualLogged: true,
    })

    return outcome.transition
  }

  async lookupAccounts(
    query: LookupAdminAccountsQuery,
  ): Promise<LookupAccountsForGovernanceResult> {
    return this.accountGovernancePort.lookupAccountsForGovernance({
      ...(query.accountNumber === undefined ? {} : { accountNumber: query.accountNumber }),
      ...(query.userId === undefined ? {} : { userId: query.userId }),
      actorId: query.actorId,
      actorRole: query.actorRole,
      requestId: query.requestId,
      eventId: this.idGenerator.nextId(),
      occurredAt: this.clock.now(),
    })
  }
}
