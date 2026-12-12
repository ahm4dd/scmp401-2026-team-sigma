import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  SerializeOptions,
} from '@nestjs/common'
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { problemDetailsSchema, uuidV4Schema } from '@workspace/contracts/common'
import { createTransferRequestSchema, transferResponseSchema } from '@workspace/contracts/transfers'
import { ClsService } from 'nestjs-cls'

import { extractIdempotencyContext } from '@/app/http/idempotency-header.helper.js'
import { extractAuthenticatedActor, extractRequestId } from '@/app/http/request-actor.helper.js'
import { TransfersService } from '@/modules/transfers/application/services/transfers.service.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { Idempotent } from '@/shared-kernel/infrastructure/decorators/idempotent.decorator.js'
import { Roles } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'

import type { CreateTransferRequest, TransferResponse } from '@workspace/contracts/transfers'
import type { Request, Response } from 'express'

@ApiTags('Transfers')
@Controller('transfers')
export class TransfersController {
  constructor(
    private readonly transfersService: TransfersService,
    private readonly cls: ClsService,
  ) {}

  @Post()
  @Roles(Role.CUSTOMER)
  @Idempotent()
  @HttpCode(HttpStatus.CREATED)
  @SerializeOptions({ schema: transferResponseSchema })
  @ApiOperation({
    summary: 'Execute an atomic double-entry transfer between two accounts',
    operationId: 'createTransfer',
  })
  @ApiHeader({ name: 'X-Idempotency-Key', required: true, description: 'UUID v4 idempotency key' })
  @ApiHeader({
    name: 'X-Step-Up-Token',
    required: false,
    description: 'Single-use step-up MFA token required for transfers > $2,500.00',
  })
  @ApiResponse({
    status: 201,
    description: 'Atomic transfer committed (or replayed from stored committed idempotency record)',
    standardSchema: transferResponseSchema,
  })
  @ApiResponse({ status: 400, description: 'Bad Request', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 409, description: 'Conflict', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 422,
    description: 'Unprocessable Entity',
    standardSchema: problemDetailsSchema,
  })
  async createTransfer(
    @Body({ schema: createTransferRequestSchema }) body: CreateTransferRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TransferResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)
    const idempotency = extractIdempotencyContext(req, actor.userId, body, this.cls)
    const rawStepUp = req.headers['x-step-up-token']
    const stepUpToken = typeof rawStepUp === 'string' ? rawStepUp : undefined

    const result = await this.transfersService.createTransfer({
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
      fromAccountId: body.fromAccountId,
      toAccountId: body.toAccountId,
      toAccountNumber: body.toAccountNumber,
      amount: body.amount,
      referenceNote: body.referenceNote,
      stepUpToken,
      idempotency,
    })

    res.setHeader('Cache-Control', 'no-store')
    if (result.replayed) {
      res.setHeader('Idempotent-Replayed', 'true')
      res.status(result.status)
      return result.body as unknown as TransferResponse
    }
    return result.body
  }

  @Get(':transferId')
  @Roles(Role.CUSTOMER, Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @SerializeOptions({ schema: transferResponseSchema })
  @ApiOperation({
    summary: 'Get transfer status and immutable receipt by ID',
    operationId: 'getTransferById',
  })
  @ApiResponse({
    status: 200,
    description: 'Transfer receipt',
    standardSchema: transferResponseSchema,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 404, description: 'Not Found', standardSchema: problemDetailsSchema })
  async getTransferById(
    @Param('transferId', { schema: uuidV4Schema }) transferId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TransferResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)

    const receipt = await this.transfersService.getTransferById({
      transferId,
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
    })

    res.setHeader('Cache-Control', 'no-store')
    return receipt
  }
}
