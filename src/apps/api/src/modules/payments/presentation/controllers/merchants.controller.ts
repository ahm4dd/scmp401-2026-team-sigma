import { Controller, Get, Query, Res, SerializeOptions } from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { problemDetailsSchema } from '@workspace/contracts/common'
import { listMerchantsQuerySchema, merchantListResponseSchema } from '@workspace/contracts/payments'

import { PaymentsService } from '@/modules/payments/application/services/payments.service.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { Roles } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'

import type { ListMerchantsQuery, MerchantListResponse } from '@workspace/contracts/payments'
import type { Response } from 'express'

@ApiTags('Payments')
@Controller('merchants')
export class MerchantsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get()
  @Roles(Role.CUSTOMER, Role.BANK_STAFF, Role.ADMIN_AUDITOR)
  @SerializeOptions({ schema: merchantListResponseSchema })
  @ApiOperation({
    summary: 'List registered billers and merchants',
    operationId: 'listMerchants',
  })
  @ApiResponse({
    status: 200,
    description: 'Offset-paginated list of registered merchants and billers',
    standardSchema: merchantListResponseSchema,
  })
  @ApiResponse({ status: 400, description: 'Bad Request', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 422,
    description: 'Validation Failed',
    standardSchema: problemDetailsSchema,
  })
  async listMerchants(
    @Query({ schema: listMerchantsQuerySchema }) query: ListMerchantsQuery,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MerchantListResponse> {
    const result = await this.paymentsService.listMerchants({
      page: query.page,
      pageSize: query.pageSize,
      activeOnly: query.activeOnly,
      ...(query.category === undefined ? {} : { category: query.category }),
    })

    res.setHeader('Cache-Control', 'no-store')
    return result
  }
}
