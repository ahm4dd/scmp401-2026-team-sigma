import { Global, Module } from '@nestjs/common'
import { APP_GUARD } from '@nestjs/core'

import { AUTH_EPHEMERAL_STORE_TOKEN } from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import { AUTH_REPOSITORY_TOKEN } from '@/modules/auth/application/ports/auth-repository.port.js'
import { AUTH_UNIT_OF_WORK_TOKEN } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import { FIELD_CRYPTO_TOKEN } from '@/modules/auth/application/ports/field-crypto.port.js'
import { JWT_PORT_TOKEN } from '@/modules/auth/application/ports/jwt.port.js'
import { NOTIFICATION_DISPATCHER_TOKEN } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import { PASSWORD_HASHER_TOKEN } from '@/modules/auth/application/ports/password-hasher.port.js'
import { RECOVERY_COOLDOWN_PORT_TOKEN } from '@/modules/auth/application/ports/recovery-cooldown.port.js'
import { AUTH_SESSION_REVOCATION_PORT_TOKEN } from '@/modules/auth/application/ports/session-revocation.port.js'
import { STEP_UP_MFA_PORT_TOKEN } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import { TOTP_PORT_TOKEN } from '@/modules/auth/application/ports/totp.port.js'
import { USER_KYC_STATUS_PORT_TOKEN } from '@/modules/auth/application/ports/user-kyc-status.port.js'
import { AuthRecoveryService } from '@/modules/auth/application/services/auth-recovery.service.js'
import { AuthService } from '@/modules/auth/application/services/auth.service.js'
import { StepUpMfaService } from '@/modules/auth/application/services/step-up-mfa.service.js'
import { Aes256GcmCryptoAdapter } from '@/modules/auth/infrastructure/adapters/aes256-gcm-crypto.adapter.js'
import { BcryptPasswordHasherAdapter } from '@/modules/auth/infrastructure/adapters/bcrypt-password-hasher.adapter.js'
import { DrizzleAuthUnitOfWork } from '@/modules/auth/infrastructure/adapters/drizzle-auth-unit-of-work.adapter.js'
import { Hs256JwtAdapter } from '@/modules/auth/infrastructure/adapters/hs256-jwt.adapter.js'
import { NoopNotificationDispatcherAdapter } from '@/modules/auth/infrastructure/adapters/noop-notification-dispatcher.adapter.js'
import { RedisAuthStoreAdapter } from '@/modules/auth/infrastructure/adapters/redis-auth-store.adapter.js'
import { Rfc6238TotpAdapter } from '@/modules/auth/infrastructure/adapters/rfc6238-totp.adapter.js'
import { DrizzleAuthRepository } from '@/modules/auth/infrastructure/repositories/drizzle-auth.repository.js'
import { AuthController } from '@/modules/auth/presentation/controllers/auth.controller.js'
import { CsrfGuard } from '@/modules/auth/presentation/guards/csrf.guard.js'
import { JwtAuthGuard } from '@/modules/auth/presentation/guards/jwt-auth.guard.js'
import { RolesGuard } from '@/modules/auth/presentation/guards/roles.guard.js'
import { CLOCK_PORT_TOKEN, systemClock } from '@/shared-kernel/application/ports/clock.port.js'
import {
  ID_GENERATOR_PORT_TOKEN,
  uuidIdGenerator,
} from '@/shared-kernel/application/ports/id-generator.port.js'

/**
 * Global Auth & Credential Recovery bounded context (S3-14 / #33).
 * Registers default-deny global guards (JwtAuthGuard -> RolesGuard -> CsrfGuard) and exports
 * cross-context ports for accounts, transfers, payments, and admin.
 */
@Global()
@Module({
  controllers: [AuthController],
  providers: [
    { provide: CLOCK_PORT_TOKEN, useValue: systemClock },
    { provide: ID_GENERATOR_PORT_TOKEN, useValue: uuidIdGenerator },
    { provide: AUTH_UNIT_OF_WORK_TOKEN, useClass: DrizzleAuthUnitOfWork },
    { provide: AUTH_REPOSITORY_TOKEN, useClass: DrizzleAuthRepository },
    { provide: AUTH_EPHEMERAL_STORE_TOKEN, useClass: RedisAuthStoreAdapter },
    { provide: PASSWORD_HASHER_TOKEN, useClass: BcryptPasswordHasherAdapter },
    { provide: JWT_PORT_TOKEN, useClass: Hs256JwtAdapter },
    { provide: TOTP_PORT_TOKEN, useClass: Rfc6238TotpAdapter },
    { provide: FIELD_CRYPTO_TOKEN, useClass: Aes256GcmCryptoAdapter },
    { provide: NOTIFICATION_DISPATCHER_TOKEN, useClass: NoopNotificationDispatcherAdapter },
    AuthService,
    StepUpMfaService,
    AuthRecoveryService,
    { provide: AUTH_SESSION_REVOCATION_PORT_TOKEN, useExisting: AuthService },
    { provide: USER_KYC_STATUS_PORT_TOKEN, useExisting: AuthService },
    { provide: RECOVERY_COOLDOWN_PORT_TOKEN, useExisting: AuthService },
    { provide: STEP_UP_MFA_PORT_TOKEN, useExisting: StepUpMfaService },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
  ],
  exports: [
    AUTH_SESSION_REVOCATION_PORT_TOKEN,
    USER_KYC_STATUS_PORT_TOKEN,
    RECOVERY_COOLDOWN_PORT_TOKEN,
    STEP_UP_MFA_PORT_TOKEN,
  ],
})
export class AuthModule {}
