import type { UserAuthStatusValue } from '@/modules/auth/domain/auth.constants.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

/**
 * Cross-context port exposing a customer's KYC verification and security state to `accounts` (DR-3)
 * without importing `auth_schema` outside `modules/auth/infrastructure/`.
 */
export const USER_KYC_STATUS_PORT_TOKEN = Symbol('USER_KYC_STATUS_PORT_TOKEN')

export interface UserSecurityContext {
  readonly userId: string
  readonly role: RoleValue
  readonly authStatus: UserAuthStatusValue
  readonly kycVerified: boolean
}

export interface UserKycStatusPort {
  getUserSecurityContext(userId: string): Promise<UserSecurityContext | null>
}
