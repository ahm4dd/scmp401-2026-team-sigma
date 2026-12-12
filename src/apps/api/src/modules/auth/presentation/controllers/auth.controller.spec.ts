import { createMock } from '@golevelup/ts-vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AuthController } from '@/modules/auth/presentation/controllers/auth.controller.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import type { Env } from '@/app/config/env.schema.js'
import type { AuthRecoveryService } from '@/modules/auth/application/services/auth-recovery.service.js'
import type { AuthService } from '@/modules/auth/application/services/auth.service.js'
import type { StepUpMfaService } from '@/modules/auth/application/services/step-up-mfa.service.js'
import type { ConfigService } from '@nestjs/config'
import type { Request, Response } from 'express'
import type { ClsService } from 'nestjs-cls'

function createReqRes() {
  const req = {
    ip: '127.0.0.1',
    headers: { 'user-agent': 'vitest' },
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as Request
  const res = {
    setHeader: vi.fn(),
    cookie: vi.fn(),
    clearCookie: vi.fn(),
  } as unknown as Response
  return { req, res }
}

describe('auth controller', () => {
  const principal = {
    userId: '11111111-1111-4111-8111-111111111111',
    role: Role.CUSTOMER,
    jti: 'jti-1',
    sessionIssuedAt: '2026-12-12T00:00:00.000Z',
    sessionIdleExpiresAt: '2026-12-12T00:15:00.000Z',
    sessionAbsoluteExpiresAt: '2026-12-12T08:00:00.000Z',
  }

  let authService: ReturnType<typeof createMock<AuthService>>
  let stepUpService: ReturnType<typeof createMock<StepUpMfaService>>
  let recoveryService: ReturnType<typeof createMock<AuthRecoveryService>>
  let cls: ReturnType<typeof createMock<ClsService>>
  let configService: ReturnType<typeof createMock<ConfigService<Env, true>>>
  let controller: AuthController

  beforeEach(() => {
    authService = createMock<AuthService>()
    stepUpService = createMock<StepUpMfaService>()
    recoveryService = createMock<AuthRecoveryService>()
    cls = createMock<ClsService>()
    cls.getId.mockReturnValue('req_ctrl_1')
    configService = createMock<ConfigService<Env, true>>()
    configService.get.mockReturnValue(true as never)
    controller = new AuthController(authService, stepUpService, recoveryService, cls, configService)
  })

  it('handles login challenge, 1-step login cookies, verifyMfa, me, and logout', async () => {
    const { req, res } = createReqRes()
    authService.login.mockResolvedValueOnce({
      mfaRequired: true,
      body: {
        mfaRequired: true,
        challengeToken: 'mfa_chg_1',
        challengeExpiresAt: '2026-12-12T00:05:00.000Z',
      },
    })

    const step1 = await controller.login({ email: 'alice@sigma.local', password: 'pw' }, req, res)
    expect(step1.mfaRequired).toBe(true)
    expect(res.cookie).not.toHaveBeenCalled()

    const sessionPayload = {
      mfaRequired: false as const,
      user: {
        userId: principal.userId,
        email: 'alice@sigma.local',
        fullName: 'Alice Carter',
        phoneNumber: '+1-555-0101',
        role: Role.CUSTOMER,
        authStatus: 'ACTIVE' as const,
        mfaEnabled: true,
        kycVerified: true,
        lockedUntil: null,
        recoveryCooldownUntil: null,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      sessionIdleExpiresAt: '2026-12-12T00:15:00.000Z',
      sessionAbsoluteExpiresAt: '2026-12-12T08:00:00.000Z',
    }
    authService.login.mockResolvedValueOnce({
      mfaRequired: false,
      body: sessionPayload,
      jwtToken: 'jwt-1',
      csrfToken: 'csrf-1',
    })
    const step1Direct = await controller.login(
      { email: 'alice@sigma.local', password: 'pw', totpCode: '123456' },
      req,
      res,
    )
    expect(step1Direct.mfaRequired).toBe(false)
    expect(res.cookie).toHaveBeenCalledTimes(2)
    expect(res.cookie).toHaveBeenCalledWith(
      'sigma_session',
      'jwt-1',
      expect.objectContaining({ secure: true, httpOnly: true, sameSite: 'strict' }),
    )

    authService.verifyMfa.mockResolvedValueOnce({
      body: sessionPayload,
      jwtToken: 'jwt-2',
      csrfToken: 'csrf-2',
    })
    await controller.verifyMfa({ challengeToken: 'mfa_chg_1', totpCode: '123456' }, req, res)
    expect(res.cookie).toHaveBeenCalledTimes(4)

    authService.getCurrentUser.mockResolvedValueOnce({
      user: sessionPayload.user,
      sessionIdleExpiresAt: sessionPayload.sessionIdleExpiresAt,
      sessionAbsoluteExpiresAt: sessionPayload.sessionAbsoluteExpiresAt,
    })
    expect((await controller.getCurrentUser(principal, res)).user.email).toBe('alice@sigma.local')

    authService.logout.mockResolvedValueOnce(undefined)
    await controller.logout(principal, res)
    expect(res.clearCookie).toHaveBeenCalledTimes(2)
  })

  it('delegates step-up MFA, password recovery, MFA recovery, and unlock', async () => {
    const { res } = createReqRes()

    stepUpService.requestStepUp.mockResolvedValue({
      stepUpToken: 'stp_1',
      action: 'TRANSFER',
      expiresAt: '2026-12-12T00:05:00.000Z',
    })
    await controller.requestStepUp(
      principal,
      {
        action: 'TRANSFER',
        totpCode: '123456',
        fromAccountId: 'a1',
        toAccountId: 'a2',
        amount: '3000.00',
      },
      res,
    )
    await controller.requestStepUp(
      principal,
      {
        action: 'TRANSFER',
        totpCode: '123456',
        fromAccountId: 'a1',
        toAccountNumber: 'SIGMA-000002',
        amount: '3000.00',
      },
      res,
    )
    expect(stepUpService.requestStepUp).toHaveBeenLastCalledWith(
      principal,
      expect.objectContaining({
        payload: {
          action: 'TRANSFER',
          fromAccountId: 'a1',
          toAccountNumber: 'SIGMA-000002',
          amount: '3000.0000',
        },
      }),
    )

    await controller.requestStepUp(
      principal,
      {
        action: 'ACCOUNT_FREEZE',
        totpCode: '123456',
        accountId: 'a1',
        reasonCode: 'FRAUD',
      },
      res,
    )
    await controller.requestStepUp(
      principal,
      {
        action: 'ACCOUNT_UNLOCK',
        totpCode: '123456',
        userId: 'u2',
        reasonCode: 'KYC_OK',
      },
      res,
    )
    await controller.requestStepUp(
      principal,
      {
        action: 'MFA_RECOVERY_REFERENCE',
        totpCode: '123456',
        userId: 'u2',
        reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
      },
      res,
    )
    expect(stepUpService.requestStepUp).toHaveBeenCalledTimes(5)
    expect(stepUpService.requestStepUp).toHaveBeenLastCalledWith(
      principal,
      expect.objectContaining({
        payload: {
          action: 'MFA_RECOVERY_REFERENCE',
          userId: 'u2',
          reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
        },
      }),
    )
    expect(stepUpService.requestStepUp).toHaveBeenCalledWith(
      principal,
      expect.objectContaining({
        payload: expect.objectContaining({ action: 'TRANSFER', amount: '3000.0000' }),
      }),
    )

    recoveryService.requestPasswordRecovery.mockResolvedValueOnce({
      accepted: true,
      message: 'ok',
      tokenTtlMinutes: 15,
    })
    await controller.requestPasswordRecovery({ email: 'alice@sigma.local' }, res)

    recoveryService.confirmPasswordRecovery.mockResolvedValueOnce({
      status: 'PASSWORD_RESET_COMPLETED',
      sessionsRevoked: true,
      completedAt: '2026-12-12T00:00:00.000Z',
    })
    await controller.confirmPasswordRecovery(
      { resetToken: 'a'.repeat(64), newPassword: 'NewPassword!2026', totpCode: '123456' },
      res,
    )

    recoveryService.recoverMfa.mockResolvedValueOnce({
      status: 'MFA_RECOVERY_COMPLETED',
      sessionsRevoked: true,
      recoveryCooldownUntil: '2026-12-13T00:00:00.000Z',
      dailyOutboundCap: '200.0000',
      currency: 'USD',
      completedAt: '2026-12-12T00:00:00.000Z',
      totpProvisioningUri:
        'otpauth://totp/Team%20SIGMA:alice%40sigma.local?secret=JBSWY3DPEHPK3PXP&issuer=Team%20SIGMA',
    })
    await controller.recoverMfa(
      { email: 'alice@sigma.local', recoveryMethod: 'BACKUP_CODE', backupCode: 'ALICE2026A' },
      res,
    )

    recoveryService.unlockUserAccount.mockResolvedValueOnce({
      userId: 'u2',
      authStatus: 'ACTIVE',
      unlockedBy: principal.userId,
      reasonCode: 'KYC_OK',
      unlockedAt: '2026-12-12T00:00:00.000Z',
    })
    await controller.unlockUserAccount(
      { ...principal, role: Role.BANK_STAFF },
      { userId: 'u2', reasonCode: 'KYC_OK' },
      'stp_1',
      res,
    )
    expect(recoveryService.unlockUserAccount).toHaveBeenCalledTimes(1)

    recoveryService.issueStaffKycRecoveryReference.mockResolvedValueOnce({
      userId: 'u2',
      staffVerificationReference: `KYC-CLR-${'A'.repeat(32)}`,
      issuedBy: principal.userId,
      reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
      expiresAt: '2026-12-12T00:15:00.000Z',
    })
    await controller.issueStaffKycRecoveryReference(
      { ...principal, role: Role.BANK_STAFF },
      { userId: 'u2', reasonCode: 'KYC_REVERIFIED_IN_BRANCH' },
      'stp_2',
      res,
    )
    expect(recoveryService.issueStaffKycRecoveryReference).toHaveBeenCalledWith(
      expect.objectContaining({ role: Role.BANK_STAFF }),
      expect.objectContaining({ userId: 'u2', stepUpToken: 'stp_2' }),
    )
  })

  it('respects AUTH_COOKIE_SECURE=false for both set and clear cookies in local HTTP dev', async () => {
    const devConfig = createMock<ConfigService<Env, true>>()
    devConfig.get.mockReturnValue(false as never)
    const devController = new AuthController(
      authService,
      stepUpService,
      recoveryService,
      cls,
      devConfig,
    )
    const { req, res } = createReqRes()

    authService.login.mockResolvedValueOnce({
      mfaRequired: false,
      body: {
        mfaRequired: false,
        user: {
          userId: principal.userId,
          email: 'alice@sigma.local',
          fullName: 'Alice Carter',
          phoneNumber: '+1-555-0101',
          role: Role.CUSTOMER,
          authStatus: 'ACTIVE',
          mfaEnabled: true,
          kycVerified: true,
          lockedUntil: null,
          recoveryCooldownUntil: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
        sessionIdleExpiresAt: '2026-12-12T00:15:00.000Z',
        sessionAbsoluteExpiresAt: '2026-12-12T08:00:00.000Z',
      },
      jwtToken: 'jwt-dev',
      csrfToken: 'csrf-dev',
    })

    await devController.login(
      { email: 'alice@sigma.local', password: 'pw', totpCode: '123456' },
      req,
      res,
    )
    expect(res.cookie).toHaveBeenCalledWith(
      'sigma_session',
      'jwt-dev',
      expect.objectContaining({ secure: false, httpOnly: true, sameSite: 'strict' }),
    )
    expect(res.cookie).toHaveBeenCalledWith(
      'sigma_csrf',
      'csrf-dev',
      expect.objectContaining({ secure: false, httpOnly: false, sameSite: 'strict' }),
    )

    authService.logout.mockResolvedValueOnce(undefined)
    await devController.logout(principal, res)
    expect(res.clearCookie).toHaveBeenCalledWith(
      'sigma_session',
      expect.objectContaining({ secure: false, httpOnly: true, sameSite: 'strict' }),
    )
    expect(res.clearCookie).toHaveBeenCalledWith(
      'sigma_csrf',
      expect.objectContaining({ secure: false, httpOnly: false, sameSite: 'strict' }),
    )
  })
})
