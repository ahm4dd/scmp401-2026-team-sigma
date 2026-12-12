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
import { createPaymentRequestSchema, paymentResponseSchema } from '@workspace/contracts/payments'
import { ClsService } from 'nestjs-cls'

import { extractIdempotencyContext } from '@/app/http/idempotency-header.helper.js'
import { extractAuthenticatedActor, extractRequestId } from '@/app/http/request-actor.helper.js'
import { PaymentsService } from '@/modules/payments/application/services/payments.service.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { Idempotent } from '@/shared-kernel/infrastructure/decorators/idempotent.decorator.js'
import { Roles } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'

import type { CreatePaymentRequest, PaymentResponse } from '@workspace/contracts/payments'
import type { Request, Response } from 'express'

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly cls: ClsService,
  ) {}

  @Post()
  @Roles(Role.CUSTOMER)
  @Idempotent()
  @HttpCode(HttpStatus.CREATED)
  @SerializeOptions({ schema: paymentResponseSchema })
  @ApiOperation({
    summary: 'Initiate and settle a bill or merchant payment',
    operationId: 'createPayment',
  })
  @ApiHeader({ name: 'X-Idempotency-Key', required: true, description: 'UUID v4 idempotency key' })
  @ApiResponse({
    status: 201,
    description: 'Payment settled (or replayed from stored committed idempotency record)',
    standardSchema: paymentResponseSchema,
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
  @ApiResponse({
    status: 504,
    description: 'Payment Gateway Timeout or Open Circuit',
    standardSchema: problemDetailsSchema,
  })
  async createPayment(
    @Body({ schema: createPaymentRequestSchema }) body: CreatePaymentRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PaymentResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)
    const idempotency = extractIdempotencyContext(req, actor.userId, body, this.cls)

    const result = await this.paymentsService.createPayment({
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
      fromAccountId: body.fromAccountId,
      merchantId: body.merchantId,
      invoiceReference: body.invoiceReference,
      amount: body.amount,
      idempotency,
    })

    res.setHeader('Cache-Control', 'no-store')
    if (result.replayed) {
      res.setHeader('Idempotent-Replayed', 'true')
      res.status(result.status)
      return result.body as unknown as PaymentResponse
    }
    return result.body
  }

  @Get(':paymentId')
  @Roles(Role.CUSTOMER, Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @SerializeOptions({ schema: paymentResponseSchema })
  @ApiOperation({
    summary: 'Get payment hold/settlement status and receipt by ID',
    operationId: 'getPaymentById',
  })
  @ApiResponse({
    status: 200,
    description: 'Payment receipt',
    standardSchema: paymentResponseSchema,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 404, description: 'Not Found', standardSchema: problemDetailsSchema })
  async getPaymentById(
    @Param('paymentId', { schema: uuidV4Schema }) paymentId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PaymentResponse> {
    const actor = extractAuthenticatedActor(req)
    const requestId = extractRequestId(req, this.cls)

    const receipt = await this.paymentsService.getPaymentById({
      paymentId,
      actorId: actor.userId,
      actorRole: actor.role,
      requestId,
    })

    res.setHeader('Cache-Control', 'no-store')
    return receipt
  }
}
