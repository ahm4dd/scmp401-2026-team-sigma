import { createHmac, timingSafeEqual } from 'node:crypto'

import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Env } from '@/app/config/env.schema.js'
import type { JwtPort, JwtSessionClaims } from '@/modules/auth/application/ports/jwt.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

const JWT_HEADER_B64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString(
  'base64url',
)
const ALLOWED_ROLES = new Set<string>(Object.values(Role))

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

@Injectable()
export class Hs256JwtAdapter implements JwtPort {
  readonly #secret: string | undefined

  constructor(private readonly configService: ConfigService<Env, true>) {
    this.#secret = this.configService.get('JWT_SECRET', { infer: true })
  }

  #requireSecret(): string {
    if (!this.#secret || this.#secret.trim().length < 32) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.#secret
  }

  sign(claims: JwtSessionClaims): string {
    const secret = this.#requireSecret()
    const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
    const signingInput = `${JWT_HEADER_B64}.${payloadB64}`
    const signature = createHmac('sha256', secret).update(signingInput, 'utf8').digest('base64url')
    return `${signingInput}.${signature}`
  }

  verify(
    token: string,
    nowSeconds: number = Math.floor(Date.now() / 1000),
  ): JwtSessionClaims | null {
    const secret = this.#requireSecret()
    const parts = token.split('.')
    if (parts.length !== 3) {
      return null
    }
    const [headerB64, payloadB64, signatureB64] = parts
    if (!headerB64 || !payloadB64 || !signatureB64) {
      return null
    }

    const signingInput = `${headerB64}.${payloadB64}`
    const expectedSig = createHmac('sha256', secret).update(signingInput, 'utf8').digest()
    let providedSig: Buffer
    try {
      providedSig = Buffer.from(signatureB64, 'base64url')
    } catch {
      return null
    }

    if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
      return null
    }

    let headerRaw: unknown
    let payloadRaw: unknown
    try {
      headerRaw = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'))
      payloadRaw = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
    } catch {
      return null
    }

    if (!isRecord(headerRaw) || headerRaw['alg'] !== 'HS256' || headerRaw['typ'] !== 'JWT') {
      return null
    }
    if (!isRecord(payloadRaw)) {
      return null
    }

    const sub = payloadRaw['sub']
    const jti = payloadRaw['jti']
    const role = payloadRaw['role']
    const iat = payloadRaw['iat']
    const exp = payloadRaw['exp']

    if (
      typeof sub !== 'string' ||
      sub.length === 0 ||
      typeof jti !== 'string' ||
      jti.length === 0 ||
      typeof role !== 'string' ||
      !ALLOWED_ROLES.has(role) ||
      typeof iat !== 'number' ||
      !Number.isInteger(iat) ||
      typeof exp !== 'number' ||
      !Number.isInteger(exp) ||
      exp <= nowSeconds
    ) {
      return null
    }

    return {
      sub,
      jti,
      role: role as RoleValue,
      iat,
      exp,
    }
  }
}
