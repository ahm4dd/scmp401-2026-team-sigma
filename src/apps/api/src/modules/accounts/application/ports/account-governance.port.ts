import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

export const ACCOUNT_GOVERNANCE_PORT_TOKEN = Symbol('ACCOUNT_GOVERNANCE_PORT_TOKEN')

export type GovernanceAccountStatusValue = 'ACTIVE' | 'FROZEN' | 'CLOSED'

export interface AccountGovernanceSnapshot {
  readonly accountId: string
  readonly accountNumber: string
  readonly userId: string
  readonly status: GovernanceAccountStatusValue
  readonly version: number
}

export interface FreezeAccountPortInput {
  readonly accountId: string
  readonly expectedVersion: number
  readonly reasonCode: string
  readonly notes?: string
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
  readonly eventId: string
  readonly occurredAt: Date
}

export interface UnfreezeAccountPortInput {
  readonly accountId: string
  readonly expectedVersion: number
  readonly reasonCode: string
  readonly complianceReference: string
  readonly approverNote?: string
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
  readonly eventId: string
  readonly occurredAt: Date
}

export interface AccountGovernanceTransitionResult {
  readonly accountId: string
  readonly accountNumber: string
  readonly previousStatus: GovernanceAccountStatusValue
  readonly accountStatus: GovernanceAccountStatusValue
  readonly reasonCode: string
  readonly version: number
  readonly sessionsRevoked: true
  readonly actorId: string
  readonly updatedAt: string
}

export interface GovernanceMutationOutcome {
  readonly transition: AccountGovernanceTransitionResult
  readonly ownerUserId: string
  readonly revokedJtis: readonly string[]
}

/**
 * Focused cross-context port exported globally by AccountsModule for administrative
 * freeze/unfreeze governance (SR-1.5, SR-4.4, ADR 0003, ADR 0013).
 */
export interface AccountGovernancePort {
  getAccountGovernanceSnapshot(accountId: string): Promise<AccountGovernanceSnapshot | null>
  freezeAccount(input: FreezeAccountPortInput): Promise<GovernanceMutationOutcome>
  unfreezeAccount(input: UnfreezeAccountPortInput): Promise<GovernanceMutationOutcome>
}
