import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Req,
  Res,
  SerializeOptions,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import {
  authSessionResponseSchema,
  currentUserResponseSchema,
  loginRequestSchema,
  loginResponseSchema,
  mfaRecoveryRequestSchema,
  mfaRecoveryResponseSchema,
  passwordRecoveryConfirmRequestSchema,
  passwordRecoveryConfirmResponseSchema,
  passwordRecoveryRequestedResponseSchema,
  passwordRecoveryRequestSchema,
  staffKycReferenceRequestSchema,
  staffKycReferenceResponseSchema,
  stepUpMfaRequestSchema,
  stepUpMfaResponseSchema,
  unlockAccountRequestSchema,
  unlockAccountResponseSchema,
  verifyMfaRequestSchema,
} from '@workspace/contracts/auth'
import { problemDetailsSchema } from '@workspace/contracts/common'
import { ClsService } from 'nestjs-cls'

import { AuthRecoveryService } from '@/modules/auth/application/services/auth-recovery.service.js'
import { AuthService } from '@/modules/auth/application/services/auth.service.js'
import { StepUpMfaService } from '@/modules/auth/application/services/step-up-mfa.service.js'
import {
  CSRF_COOKIE_NAME,
  SESSION_ABSOLUTE_TTL_SECONDS,
  SESSION_COOKIE_NAME,
} from '@/modules/auth/domain/auth.constants.js'
import { CurrentUser } from '@/modules/auth/presentation/decorators/current-user.decorator.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'
import { Public } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'
import { Roles } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'
import { ThrottleProfile } from '@/shared-kernel/infrastructure/decorators/throttle-profile.decorator.js'

import type { Env } from '@/app/config/env.schema.js'
import type { StepUpPayload } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type {
  AuthenticatedPrincipalContext,
  RequestTelemetry,
} from '@/modules/auth/application/services/auth.service.js'
import type {
  AuthSessionResponse,
  CurrentUserResponse,
  LoginRequest,
  LoginResponse,
  MfaRecoveryRequest,
  MfaRecoveryResponse,
  PasswordRecoveryConfirmRequest,
  PasswordRecoveryConfirmResponse,
  PasswordRecoveryRequest,
  PasswordRecoveryRequestedResponse,
  StaffKycReferenceRequest,
  StaffKycReferenceResponse,
  StepUpMfaRequest,
  StepUpMfaResponse,
  UnlockAccountRequest,
  UnlockAccountResponse,
  VerifyMfaRequest,
} from '@workspace/contracts/auth'
import type { Request, Response } from 'express'

/** Maps the validated step-up request to the payload its proof is bound to (ADR 0013). */
function toStepUpPayload(body: StepUpMfaRequest): StepUpPayload {
  switch (body.action) {
    case 'TRANSFER': {
      const amount = Money.parsePositiveAmount(body.amount, ErrorCode.ERR_INVALID_AMOUNT).toDb()
      if (body.toAccountId !== undefined && body.toAccountNumber === undefined) {
        return {
          action: body.action,
          fromAccountId: body.fromAccountId,
          toAccountId: body.toAccountId,
          amount,
        }
      }
      if (body.toAccountNumber !== undefined && body.toAccountId === undefined) {
        return {
          action: body.action,
          fromAccountId: body.fromAccountId,
          toAccountNumber: body.toAccountNumber,
          amount,
        }
      }
      throw new DomainError(ErrorCode.ERR_VALIDATION_FAILED)
    }
    case 'ACCOUNT_FREEZE':
      return { action: body.action, accountId: body.accountId, reasonCode: body.reasonCode }
    case 'ACCOUNT_UNLOCK':
    case 'MFA_RECOVERY_REFERENCE':
      return { action: body.action, userId: body.userId, reasonCode: body.reasonCode }
  }
}

const COOKIE_MAX_AGE_MS = SESSION_ABSOLUTE_TTL_SECONDS * 1000

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  readonly #cookieSecure: boolean

  constructor(
    private readonly authService: AuthService,
    private readonly stepUpMfaService: StepUpMfaService,
    private readonly recoveryService: AuthRecoveryService,
    private readonly cls: ClsService,
    configService: ConfigService<Env, true>,
  ) {
    this.#cookieSecure = configService.get('AUTH_COOKIE_SECURE', { infer: true }) ?? true
  }

  @Public()
  @ThrottleProfile('auth')
  @Post('login')
  @HttpCode(200)
  @SerializeOptions({ schema: loginResponseSchema })
  @ApiOperation({
    operationId: 'login',
    summary: 'Authenticate user credentials and optional inline TOTP',
  })
  @ApiResponse({
    status: 200,
    description: 'MFA challenge issued or authenticated session established via HttpOnly cookie',
    standardSchema: loginResponseSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid credentials or TOTP code',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'Account is frozen',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 422,
    description: 'Request validation failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 423,
    description: 'Account is temporarily locked after repeated failures',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 500,
    description: 'Internal server error',
    standardSchema: problemDetailsSchema,
  })
  async login(
    @Body({ schema: loginRequestSchema }) body: LoginRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    res.setHeader('Cache-Control', 'no-store')
    const result = await this.authService.login({
      ...this.#extractTelemetry(req),
      email: body.email,
      password: body.password,
      totpCode: body.totpCode,
    })

    if (!result.mfaRequired) {
      this.#setAuthCookies(res, result.jwtToken, result.csrfToken)
    }

    return result.body
  }

  @Public()
  @ThrottleProfile('auth')
  @Post('mfa/verify')
  @HttpCode(200)
  @SerializeOptions({ schema: authSessionResponseSchema })
  @ApiOperation({
    operationId: 'verifyMfa',
    summary: 'Complete second-step TOTP MFA verification',
  })
  @ApiResponse({
    status: 200,
    description: 'MFA verified and session cookies issued',
    standardSchema: authSessionResponseSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid challenge token or TOTP code',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'Account is frozen',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 422,
    description: 'Request validation failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 423,
    description: 'Account is temporarily locked after repeated failures',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 500,
    description: 'Internal server error',
    standardSchema: problemDetailsSchema,
  })
  async verifyMfa(
    @Body({ schema: verifyMfaRequestSchema }) body: VerifyMfaRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSessionResponse> {
    res.setHeader('Cache-Control', 'no-store')
    const completed = await this.authService.verifyMfa({
      ...this.#extractTelemetry(req),
      challengeToken: body.challengeToken,
      totpCode: body.totpCode,
    })

    this.#setAuthCookies(res, completed.jwtToken, completed.csrfToken)
    return completed.body
  }

  @ThrottleProfile('auth')
  @Post('mfa/step-up')
  @Roles(Role.CUSTOMER, Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @HttpCode(200)
  @SerializeOptions({ schema: stepUpMfaResponseSchema })
  @ApiCookieAuth('sigma_session')
  @ApiHeader({ name: 'X-CSRF-Token', required: true, description: 'Double-submit CSRF token' })
  @ApiOperation({
    operationId: 'requestStepUpMfa',
    summary:
      'Obtain a single-use step-up MFA token for high-value transfers or privileged freeze/unlock actions',
  })
  @ApiResponse({
    status: 200,
    description: 'Single-use step-up MFA token issued',
    standardSchema: stepUpMfaResponseSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Session or TOTP invalid',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'CSRF or role authorization failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 422,
    description: 'Request validation failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 423,
    description: 'Account locked after repeated failed attempts',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 500,
    description: 'Internal server error',
    standardSchema: problemDetailsSchema,
  })
  async requestStepUp(
    @CurrentUser() principal: AuthenticatedPrincipalContext,
    @Body({ schema: stepUpMfaRequestSchema }) body: StepUpMfaRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StepUpMfaResponse> {
    res.setHeader('Cache-Control', 'no-store')
    return this.stepUpMfaService.requestStepUp(principal, {
      totpCode: body.totpCode,
      payload: toStepUpPayload(body),
      requestId: this.#resolveRequestId(),
    })
  }

  @Get('me')
  @Roles(Role.CUSTOMER, Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @SerializeOptions({ schema: currentUserResponseSchema })
  @ApiCookieAuth('sigma_session')
  @ApiOperation({
    operationId: 'getCurrentUser',
    summary: 'Get authenticated user profile and active session metadata',
  })
  @ApiResponse({
    status: 200,
    description: 'Current authenticated principal and session expiry timestamps',
    standardSchema: currentUserResponseSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Session missing, expired, or revoked',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 500,
    description: 'Internal server error',
    standardSchema: problemDetailsSchema,
  })
  async getCurrentUser(
    @CurrentUser() principal: AuthenticatedPrincipalContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CurrentUserResponse> {
    res.setHeader('Cache-Control', 'no-store')
    return this.authService.getCurrentUser(principal)
  }

  @Post('logout')
  @Roles(Role.CUSTOMER, Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @HttpCode(204)
  @ApiCookieAuth('sigma_session')
  @ApiHeader({ name: 'X-CSRF-Token', required: true, description: 'Double-submit CSRF token' })
  @ApiOperation({
    operationId: 'logout',
    summary: 'Revoke current session and clear authentication cookies',
  })
  @ApiResponse({ status: 204, description: 'Session revoked and cookies cleared' })
  @ApiResponse({
    status: 401,
    description: 'Session missing, expired, or revoked',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'CSRF validation failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 500,
    description: 'Internal server error',
    standardSchema: problemDetailsSchema,
  })
  async logout(
    @CurrentUser() principal: AuthenticatedPrincipalContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    res.setHeader('Cache-Control', 'no-store')
    await this.authService.logout(principal, this.#resolveRequestId())
    this.#clearAuthCookies(res)
  }

  @Public()
  @ThrottleProfile('auth')
  @Post('recover/password/request')
  @HttpCode(202)
  @SerializeOptions({ schema: passwordRecoveryRequestedResponseSchema })
  @ApiOperation({
    operationId: 'requestPasswordRecovery',
    summary: 'Initiate password recovery with a single-use 15-minute reset token',
  })
  @ApiResponse({
    status: 202,
    description: 'Uniform acceptance response',
    standardSchema: passwordRecoveryRequestedResponseSchema,
  })
  @ApiResponse({
    status: 422,
    description: 'Request validation failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 500,
    description: 'Internal server error',
    standardSchema: problemDetailsSchema,
  })
  async requestPasswordRecovery(
    @Body({ schema: passwordRecoveryRequestSchema }) body: PasswordRecoveryRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PasswordRecoveryRequestedResponse> {
    res.setHeader('Cache-Control', 'no-store')
    return this.recoveryService.requestPasswordRecovery({
      email: body.email,
      requestId: this.#resolveRequestId(),
    })
  }

  @Public()
  @ThrottleProfile('auth')
  @Post('recover/password/confirm')
  @HttpCode(200)
  @SerializeOptions({ schema: passwordRecoveryConfirmResponseSchema })
  @ApiOperation({
    operationId: 'confirmPasswordRecovery',
    summary: 'Confirm password reset using reset token and secondary verification',
  })
  @ApiResponse({
    status: 200,
    description: 'Password updated and all active sessions revoked',
    standardSchema: passwordRecoveryConfirmResponseSchema,
  })
  @ApiResponse({
    status: 400,
    description: 'Reset token or backup code invalid, expired, or exceeded retry limit',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid TOTP verification code',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'Account is frozen',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 422,
    description: 'Validation failed or password reuses one of the last 5 passwords',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 500,
    description: 'Internal server error',
    standardSchema: problemDetailsSchema,
  })
  async confirmPasswordRecovery(
    @Body({ schema: passwordRecoveryConfirmRequestSchema }) body: PasswordRecoveryConfirmRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PasswordRecoveryConfirmResponse> {
    res.setHeader('Cache-Control', 'no-store')
    return this.recoveryService.confirmPasswordRecovery({
      resetToken: body.resetToken,
      newPassword: body.newPassword,
      totpCode: body.totpCode,
      backupCode: body.backupCode,
      requestId: this.#resolveRequestId(),
    })
  }

  @Public()
  @ThrottleProfile('auth')
  @Post('recover/mfa')
  @HttpCode(200)
  @SerializeOptions({ schema: mfaRecoveryResponseSchema })
  @ApiOperation({
    operationId: 'recoverMfa',
    summary: 'Recover lost MFA factor and activate 24-hour $200/day outbound cooldown',
  })
  @ApiResponse({
    status: 200,
    description: 'MFA factor recovered, sessions revoked, and 24-hour cooldown applied',
    standardSchema: mfaRecoveryResponseSchema,
  })
  @ApiResponse({
    status: 400,
    description: 'Backup code or staff KYC reference invalid, expired, or exceeded retry limit',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'Account is frozen',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 422,
    description: 'Request validation failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 500,
    description: 'Internal server error',
    standardSchema: problemDetailsSchema,
  })
  async recoverMfa(
    @Body({ schema: mfaRecoveryRequestSchema }) body: MfaRecoveryRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MfaRecoveryResponse> {
    res.setHeader('Cache-Control', 'no-store')
    return this.recoveryService.recoverMfa({
      email: body.email,
      recoveryMethod: body.recoveryMethod,
      backupCode: body.backupCode,
      staffVerificationReference: body.staffVerificationReference,
      requestId: this.#resolveRequestId(),
    })
  }

  @ThrottleProfile('auth')
  @Post('recover/mfa/staff-reference')
  @Roles(Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @HttpCode(201)
  @SerializeOptions({ schema: staffKycReferenceResponseSchema })
  @ApiCookieAuth('sigma_session')
  @ApiHeader({ name: 'X-CSRF-Token', required: true, description: 'Double-submit CSRF token' })
  @ApiHeader({
    name: 'X-Step-Up-Token',
    required: true,
    description: 'Single-use 5-minute step-up MFA proof bound to MFA_RECOVERY_REFERENCE',
  })
  @ApiOperation({
    operationId: 'issueStaffKycRecoveryReference',
    summary:
      'Issue a single-use KYC reference for STAFF_KYC_VERIFICATION MFA recovery after staff re-verify a customer (requires step-up MFA)',
  })
  @ApiResponse({
    status: 201,
    description: 'Single-use 15-minute reference issued and audit entry recorded',
    standardSchema: staffKycReferenceResponseSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Session missing, expired, or revoked',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 403,
    description:
      'CSRF, role authorization, step-up MFA, or self-issuance (ERR_FORBIDDEN_RESOURCE) failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Target user not found',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 422,
    description: 'Request validation failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 500,
    description: 'Internal server error',
    standardSchema: problemDetailsSchema,
  })
  async issueStaffKycRecoveryReference(
    @CurrentUser() actor: AuthenticatedPrincipalContext,
    @Body({ schema: staffKycReferenceRequestSchema }) body: StaffKycReferenceRequest,
    @Headers('x-step-up-token') stepUpToken: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StaffKycReferenceResponse> {
    res.setHeader('Cache-Control', 'no-store')
    return this.recoveryService.issueStaffKycRecoveryReference(actor, {
      userId: body.userId,
      reasonCode: body.reasonCode,
      complianceNote: body.complianceNote,
      stepUpToken,
      requestId: this.#resolveRequestId(),
    })
  }

  @ThrottleProfile('auth')
  @Post('recover/unlock')
  @Roles(Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @HttpCode(200)
  @SerializeOptions({ schema: unlockAccountResponseSchema })
  @ApiCookieAuth('sigma_session')
  @ApiHeader({ name: 'X-CSRF-Token', required: true, description: 'Double-submit CSRF token' })
  @ApiHeader({
    name: 'X-Step-Up-Token',
    required: true,
    description: 'Single-use 5-minute step-up MFA proof bound to ACCOUNT_UNLOCK',
  })
  @ApiOperation({
    operationId: 'unlockUserAccount',
    summary: 'Staff-verified early unlock of a LOCKED user account (requires step-up MFA)',
  })
  @ApiResponse({
    status: 200,
    description: 'User account unlocked and audit entry recorded',
    standardSchema: unlockAccountResponseSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Session missing, expired, or revoked',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'CSRF, role authorization, step-up MFA, or frozen-account restriction failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Target user not found',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 422,
    description: 'Request validation failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 500,
    description: 'Internal server error',
    standardSchema: problemDetailsSchema,
  })
  async unlockUserAccount(
    @CurrentUser() actor: AuthenticatedPrincipalContext,
    @Body({ schema: unlockAccountRequestSchema }) body: UnlockAccountRequest,
    @Headers('x-step-up-token') stepUpToken: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<UnlockAccountResponse> {
    res.setHeader('Cache-Control', 'no-store')
    return this.recoveryService.unlockUserAccount(actor, {
      userId: body.userId,
      reasonCode: body.reasonCode,
      complianceNote: body.complianceNote,
      stepUpToken,
      requestId: this.#resolveRequestId(),
    })
  }

  #setAuthCookies(res: Response, jwtToken: string, csrfToken: string): void {
    res.cookie(SESSION_COOKIE_NAME, jwtToken, {
      httpOnly: true,
      secure: this.#cookieSecure,
      sameSite: 'strict',
      path: '/',
      maxAge: COOKIE_MAX_AGE_MS,
    })
    res.cookie(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      secure: this.#cookieSecure,
      sameSite: 'strict',
      path: '/',
      maxAge: COOKIE_MAX_AGE_MS,
    })
  }

  #clearAuthCookies(res: Response): void {
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: this.#cookieSecure,
      sameSite: 'strict',
      path: '/',
    })
    res.clearCookie(CSRF_COOKIE_NAME, {
      httpOnly: false,
      secure: this.#cookieSecure,
      sameSite: 'strict',
      path: '/',
    })
  }

  #resolveRequestId(): string {
    return this.cls.getId() || 'req_unknown'
  }

  #extractTelemetry(req: Request): RequestTelemetry {
    const rawUserAgent = req.headers['user-agent']
    return {
      requestId: this.#resolveRequestId(),
      ipAddress: req.ip || req.socket?.remoteAddress || '0.0.0.0',
      userAgent: typeof rawUserAgent === 'string' ? rawUserAgent : null,
    }
  }
}
