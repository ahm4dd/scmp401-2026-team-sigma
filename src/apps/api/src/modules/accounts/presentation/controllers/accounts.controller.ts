import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  SerializeOptions,
} from '@nestjs/common'
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import {
  accountListResponseSchema,
  accountResponseSchema,
  createAccountRequestSchema,
  createDepositRequestSchema,
  createWithdrawalRequestSchema,
  depositResponseSchema,
  listMyAccountsQuerySchema,
  withdrawalResponseSchema,
} from '@workspace/contracts/accounts'
import { problemDetailsSchema, uuidV4Schema } from '@workspace/contracts/common'
import { ClsService } from 'nestjs-cls'

import { extractIdempotencyContext } from '@/app/http/idempotency-header.helper.js'
import { extractAuthenticatedActor, extractRequestId } from '@/app/http/request-actor.helper.js'
import { AccountsService } from '@/modules/accounts/application/services/accounts.service.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { Idempotent } from '@/shared-kernel/infrastructure/decorators/idempotent.decorator.js'
import { Roles } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'

import type {
  AccountListResponse,
  AccountResponse,
  CreateAccountRequest,
  CreateDepositRequest,
  CreateWithdrawalRequest,
  DepositResponse,
  ListMyAccountsQuery,
  WithdrawalResponse,
} from '@workspace/contracts/accounts'
import type { Request, Response } from 'express'

function matchesIfNoneMatch(headerValue: string | string[] | undefined, etag: string): boolean {
  if (headerValue === undefined) {
    return false
  }
  const raw = Array.isArray(headerValue) ? headerValue.join(',') : headerValue
  return raw
    .split(',')
    .map((candidate) => candidate.trim())
    .some((candidate) => candidate === '*' || candidate === etag)
}

@ApiTags('Accounts')
@Controller('accounts')
export class AccountsController {
  constructor(
    private readonly accountsService: AccountsService,
    private readonly cls: ClsService,
  ) {}

  @Post()
  @Roles(Role.CUSTOMER, Role.BANK_STAFF)
  @HttpCode(HttpStatus.CREATED)
  @SerializeOptions({ schema: accountResponseSchema })
  @ApiOperation({
    summary: 'Create a risk-tiered Current or Savings bank account',
    operationId: 'createAccount',
  })
  @ApiResponse({
    status: 201,
    description: 'Active bank account created with strong ETag',
    standardSchema: accountResponseSchema,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 404, description: 'Not Found', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 422,
    description: 'Validation or Risk Violation',
    standardSchema: problemDetailsSchema,
  })
  async createAccount(
    @Body({ schema: createAccountRequestSchema }) body: CreateAccountRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccountResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)

    const account = await this.accountsService.createAccount({
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
      accountType: body.accountType,
      openingDeposit: body.openingDeposit,
      ownerUserId: body.ownerUserId,
    })

    res.setHeader('ETag', `"v${account.version}"`)
    res.setHeader('Cache-Control', 'no-store')
    return account
  }

  @Get('me')
  @Roles(Role.CUSTOMER)
  @SerializeOptions({ schema: accountListResponseSchema })
  @ApiOperation({
    summary: 'List all bank accounts owned by the authenticated customer',
    operationId: 'listMyAccounts',
  })
  @ApiResponse({
    status: 200,
    description: 'Offset-paginated list of customer bank accounts',
    standardSchema: accountListResponseSchema,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  async listMyAccounts(
    @Query({ schema: listMyAccountsQuerySchema }) query: ListMyAccountsQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccountListResponse> {
    const actor = extractAuthenticatedActor(req)

    const result = await this.accountsService.listMyAccounts({
      userId: actor.userId,
      page: query.page,
      pageSize: query.pageSize,
      accountType: query.accountType,
      accountStatus: query.accountStatus,
    })

    res.setHeader('Cache-Control', 'no-store')
    return result
  }

  @Get(':accountId')
  @Roles(Role.CUSTOMER, Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @SerializeOptions({ schema: accountResponseSchema })
  @ApiOperation({
    summary: 'Get real-time balance, limits, and ETag for an account',
    operationId: 'getAccountById',
  })
  @ApiHeader({
    name: 'If-None-Match',
    required: false,
    description: 'Optional strong ETag "v<version>"',
  })
  @ApiResponse({
    status: 200,
    description: 'Real-time account details with strong ETag',
    standardSchema: accountResponseSchema,
  })
  @ApiResponse({
    status: 304,
    description: 'Resource unchanged (matches strong If-None-Match ETag)',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 404, description: 'Not Found', standardSchema: problemDetailsSchema })
  async getAccountById(
    @Param('accountId', { schema: uuidV4Schema }) accountId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccountResponse | undefined> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)

    const account = await this.accountsService.getAccountById({
      accountId,
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
    })

    const etag = `"v${account.version}"`
    res.setHeader('ETag', etag)
    res.setHeader('Cache-Control', 'no-store')

    if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
      res.status(HttpStatus.NOT_MODIFIED)
      return undefined
    }

    return account
  }

  @Post(':accountId/deposits')
  @Roles(Role.CUSTOMER)
  @Idempotent()
  @HttpCode(HttpStatus.CREATED)
  @SerializeOptions({ schema: depositResponseSchema })
  @ApiOperation({
    summary: 'Execute an atomic, idempotent deposit into an active account',
    operationId: 'createDeposit',
  })
  @ApiHeader({ name: 'X-Idempotency-Key', required: true, description: 'UUID v4 idempotency key' })
  @ApiResponse({
    status: 201,
    description: 'Deposit committed (or replayed from stored committed idempotency record)',
    standardSchema: depositResponseSchema,
  })
  @ApiResponse({ status: 400, description: 'Bad Request', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 404, description: 'Not Found', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 409, description: 'Conflict', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 422,
    description: 'Unprocessable Entity',
    standardSchema: problemDetailsSchema,
  })
  async createDeposit(
    @Param('accountId', { schema: uuidV4Schema }) accountId: string,
    @Body({ schema: createDepositRequestSchema }) body: CreateDepositRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DepositResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)
    const idempotency = extractIdempotencyContext(req, actor.userId, body)

    const result = await this.accountsService.deposit({
      accountId,
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
      amount: body.amount,
      referenceNote: body.referenceNote,
      idempotency,
    })

    res.setHeader('Cache-Control', 'no-store')
    if (result.replayed) {
      res.setHeader('Idempotent-Replayed', 'true')
      res.status(result.status)
      return result.body as unknown as DepositResponse
    }
    return result.body
  }

  @Post(':accountId/withdrawals')
  @Roles(Role.CUSTOMER)
  @Idempotent()
  @HttpCode(HttpStatus.CREATED)
  @SerializeOptions({ schema: withdrawalResponseSchema })
  @ApiOperation({
    summary: 'Execute an atomic, idempotent withdrawal from an active account',
    operationId: 'createWithdrawal',
  })
  @ApiHeader({ name: 'X-Idempotency-Key', required: true, description: 'UUID v4 idempotency key' })
  @ApiResponse({
    status: 201,
    description: 'Withdrawal committed (or replayed from stored committed idempotency record)',
    standardSchema: withdrawalResponseSchema,
  })
  @ApiResponse({ status: 400, description: 'Bad Request', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 404, description: 'Not Found', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 409, description: 'Conflict', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 422,
    description: 'Unprocessable Entity',
    standardSchema: problemDetailsSchema,
  })
  async createWithdrawal(
    @Param('accountId', { schema: uuidV4Schema }) accountId: string,
    @Body({ schema: createWithdrawalRequestSchema }) body: CreateWithdrawalRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WithdrawalResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)
    const idempotency = extractIdempotencyContext(req, actor.userId, body)

    const result = await this.accountsService.withdraw({
      accountId,
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
      amount: body.amount,
      referenceNote: body.referenceNote,
      idempotency,
    })

    res.setHeader('Cache-Control', 'no-store')
    if (result.replayed) {
      res.setHeader('Idempotent-Replayed', 'true')
      res.status(result.status)
      return result.body as unknown as WithdrawalResponse
    }
    return result.body
  }
}
