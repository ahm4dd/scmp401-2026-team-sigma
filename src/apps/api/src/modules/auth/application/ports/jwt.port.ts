import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

export const JWT_PORT_TOKEN = Symbol('JWT_PORT_TOKEN')

export interface JwtSessionClaims {
  readonly sub: string
  readonly jti: string
  readonly role: RoleValue
  readonly iat: number
  readonly exp: number
}

export interface JwtPort {
  sign(claims: JwtSessionClaims): string
  verify(token: string, nowSeconds?: number): JwtSessionClaims | null
}
