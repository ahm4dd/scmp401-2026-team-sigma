import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  SerializeOptions,
} from '@nestjs/common'
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { accountIdParamSchema } from '@workspace/contracts/accounts'
import {
  accountStateTransitionResponseSchema,
  freezeAccountRequestSchema,
  unfreezeAccountRequestSchema,
} from '@workspace/contracts/admin'
import { problemDetailsSchema } from '@workspace/contracts/common'
import { ClsService } from 'nestjs-cls'

import {
  formatStrongEtag,
  parseRequiredIfMatchVersion,
} from '@/app/http/etag-precondition.helper.js'
import { extractAuthenticatedActor, extractRequestId } from '@/app/http/request-actor.helper.js'
import { AdminGovernanceService } from '@/modules/admin/application/services/admin-governance.service.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { Roles } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'

import type {
  AccountStateTransitionResponse,
  FreezeAccountRequest,
  UnfreezeAccountRequest,
} from '@workspace/contracts/admin'
import type { Request, Response } from 'express'

@ApiTags('Admin Governance')
@Controller('accounts')
export class AdminGovernanceController {
  constructor(
    private readonly adminGovernanceService: AdminGovernanceService,
    private readonly cls: ClsService,
  ) {}

  @Post(':accountId/freeze')
  @Roles(Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: accountStateTransitionResponseSchema })
  @ApiOperation({
    summary: 'Freeze an active customer account and immediately revoke all active owner sessions',
    operationId: 'freezeAccount',
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'Strong ETag matching current account version (e.g., "v1")',
  })
  @ApiHeader({
    name: 'X-Step-Up-Token',
    required: true,
    description: 'Single-use step-up MFA token bound to ACCOUNT_FREEZE',
  })
  @ApiResponse({
    status: 200,
    description: 'Account frozen and active owner sessions revoked',
    standardSchema: accountStateTransitionResponseSchema,
  })
  @ApiResponse({ status: 400, description: 'Bad Request', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 404, description: 'Not Found', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 409,
    description: 'Account state invalid',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 412,
    description: 'Precondition Failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 422,
    description: 'Validation Failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 428,
    description: 'Precondition Required',
    standardSchema: problemDetailsSchema,
  })
  async freezeAccount(
    @Param('accountId', { schema: accountIdParamSchema.shape.accountId }) accountId: string,
    @Body({ schema: freezeAccountRequestSchema }) body: FreezeAccountRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccountStateTransitionResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)
    const expectedVersion = parseRequiredIfMatchVersion(req.headers['if-match'])
    const rawStepUp = req.headers['x-step-up-token']
    const stepUpToken = typeof rawStepUp === 'string' ? rawStepUp : undefined

    const transition = await this.adminGovernanceService.freezeAccount({
      accountId,
      expectedVersion,
      reasonCode: body.reasonCode,
      ...(body.notes === undefined ? {} : { notes: body.notes }),
      stepUpToken,
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
    })

    res.setHeader('ETag', formatStrongEtag(transition.version))
    res.setHeader('Cache-Control', 'no-store')
    return transition
  }

  @Post(':accountId/unfreeze')
  @Roles(Role.BANK_STAFF)
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: accountStateTransitionResponseSchema })
  @ApiOperation({
    summary:
      'Unfreeze a frozen customer account with compliance clearance reference (BANK_STAFF only)',
    operationId: 'unfreezeAccount',
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'Strong ETag matching current account version (e.g., "v2")',
  })
  @ApiResponse({
    status: 200,
    description: 'Account unfrozen and dual-logged',
    standardSchema: accountStateTransitionResponseSchema,
  })
  @ApiResponse({ status: 400, description: 'Bad Request', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 404, description: 'Not Found', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 409,
    description: 'Account state invalid',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 412,
    description: 'Precondition Failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 422,
    description: 'Validation Failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 428,
    description: 'Precondition Required',
    standardSchema: problemDetailsSchema,
  })
  async unfreezeAccount(
    @Param('accountId', { schema: accountIdParamSchema.shape.accountId }) accountId: string,
    @Body({ schema: unfreezeAccountRequestSchema }) body: UnfreezeAccountRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccountStateTransitionResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)
    const expectedVersion = parseRequiredIfMatchVersion(req.headers['if-match'])

    const transition = await this.adminGovernanceService.unfreezeAccount({
      accountId,
      expectedVersion,
      reasonCode: body.reasonCode,
      complianceReference: body.complianceReference,
      ...(body.approverNote === undefined ? {} : { approverNote: body.approverNote }),
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
    })

    res.setHeader('ETag', formatStrongEtag(transition.version))
    res.setHeader('Cache-Control', 'no-store')
    return transition
  }
}
