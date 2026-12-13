import { Controller, Get, Query, Req, Res, SerializeOptions } from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import {
  transactionHistoryQuerySchema,
  transactionHistoryResponseSchema,
} from '@workspace/contracts/accounts'
import { problemDetailsSchema } from '@workspace/contracts/common'
import { ClsService } from 'nestjs-cls'

import { extractAuthenticatedActor, extractRequestId } from '@/app/http/request-actor.helper.js'
import { AccountsService } from '@/modules/accounts/application/services/accounts.service.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { Roles } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'

import type {
  TransactionHistoryQuery,
  TransactionHistoryResponse,
} from '@workspace/contracts/accounts'
import type { Request, Response } from 'express'

@ApiTags('Accounts')
@Controller('transactions')
export class TransactionsController {
  constructor(
    private readonly accountsService: AccountsService,
    private readonly cls: ClsService,
  ) {}

  @Get('history')
  @Roles(Role.CUSTOMER, Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @SerializeOptions({ schema: transactionHistoryResponseSchema })
  @ApiOperation({
    summary: 'Query cursor-paginated immutable ledger transaction history',
    operationId: 'getTransactionHistory',
  })
  @ApiResponse({
    status: 200,
    description: 'Cursor-paginated ledger transaction history',
    standardSchema: transactionHistoryResponseSchema,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 422,
    description: 'Unprocessable Entity',
    standardSchema: problemDetailsSchema,
  })
  async getTransactionHistory(
    @Query({ schema: transactionHistoryQuerySchema }) query: TransactionHistoryQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TransactionHistoryResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)

    const result = await this.accountsService.getTransactionHistory({
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
      cursor: query.cursor,
      pageSize: query.pageSize,
      accountId: query.accountId,
      transactionType: query.transactionType,
      status: query.status,
      from: query.from,
      to: query.to,
    })

    res.setHeader('Cache-Control', 'no-store')
    return result
  }
}
