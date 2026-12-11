export const ACCOUNT_KYC_STATUS_PORT_TOKEN = Symbol('ACCOUNT_KYC_STATUS_PORT_TOKEN')

export interface AccountOwnerKycStatus {
  readonly kycVerified: boolean
}

/**
 * Cross-context boundary port for querying a customer's KYC verification status
 * from `auth` without coupling `accounts` to `auth_schema` (ADR 0003).
 *
 * Returns `null` if the user does not exist; otherwise `{ kycVerified }`.
 * Replaced by `AuthModule` once S3-14 lands.
 */
export interface AccountKycStatusPort {
  getOwnerKycStatus(userId: string): Promise<AccountOwnerKycStatus | null>
}
