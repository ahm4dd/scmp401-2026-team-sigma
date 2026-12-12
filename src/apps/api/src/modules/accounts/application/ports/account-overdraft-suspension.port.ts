export const ACCOUNT_OVERDRAFT_SUSPENSION_PORT_TOKEN = Symbol(
  'ACCOUNT_OVERDRAFT_SUSPENSION_PORT_TOKEN',
)

/**
 * Focused cross-context port allowing `outbox/` (`risk.overdraft_suspended` consumer) to
 * idempotently zero out Current Account overdraft limits for a suspended customer (SR-2.4, ADR 0005).
 */
export interface AccountOverdraftSuspensionPort {
  suspendOverdraftForUser(userId: string, occurredAt: Date): Promise<number>
}
