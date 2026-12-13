import { Controller, Get, Query, Req, Res, SerializeOptions } from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import {
  adminAccountLookupQuerySchema,
  adminAccountLookupResponseSchema,
} from '@workspace/contracts/admin'
import { problemDetailsSchema } from '@workspace/contracts/common'
import { ClsService } from 'nestjs-cls'

import { extractAuthenticatedActor, extractRequestId } from '@/app/http/request-actor.helper.js'
import { AdminGovernanceService } from '@/modules/admin/application/services/admin-governance.service.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { Roles } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'

import type {
  AdminAccountLookupQuery,
  AdminAccountLookupResponse,
} from '@workspace/contracts/admin'
import type { Request, Response } from 'express'

@ApiTags('Admin Governance')
@Controller('admin/accounts')
@Roles(Role.BANK_STAFF, Role.ADMIN_AUDITOR)
export class AdminAccountsController {
  constructor(
    private readonly adminGovernanceService: AdminGovernanceService,
    private readonly cls: ClsService,
  ) {}

  @Get()
  @SerializeOptions({ schema: adminAccountLookupResponseSchema })
  @ApiOperation({
    summary: 'Exact-match staff lookup of customer accounts by accountNumber or userId',
    operationId: 'lookupAdminAccounts',
  })
  @ApiResponse({
    status: 200,
    description: 'Matching customer account(s) with current optimistic-locking version',
    standardSchema: adminAccountLookupResponseSchema,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 422,
    description: 'Validation Failed',
    standardSchema: problemDetailsSchema,
  })
  @ApiResponse({
    status: 429,
    description: 'Rate Limit Exceeded',
    standardSchema: problemDetailsSchema,
  })
  async lookupAccounts(
    @Query({ schema: adminAccountLookupQuerySchema }) query: AdminAccountLookupQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AdminAccountLookupResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)

    const result = await this.adminGovernanceService.lookupAccounts({
      accountNumber: query.accountNumber,
      userId: query.userId,
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
    })

    res.setHeader('Cache-Control', 'no-store')
    return result
  }
}
