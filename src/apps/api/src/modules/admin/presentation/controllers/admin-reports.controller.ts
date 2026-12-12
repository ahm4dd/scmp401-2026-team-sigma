import { Controller, Get, Query, Res, StreamableFile } from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import {
  financialSummaryReportQuerySchema,
  financialSummaryReportResponseSchema,
  riskExposureReportQuerySchema,
  riskExposureReportResponseSchema,
  securityAuditReportQuerySchema,
  securityAuditReportResponseSchema,
} from '@workspace/contracts/admin'
import { problemDetailsSchema } from '@workspace/contracts/common'

import { AdminReportsService } from '@/modules/admin/application/services/admin-reports.service.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { Roles } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'

import type { RenderedReportResult } from '@/modules/admin/application/services/admin-reports.service.js'
import type {
  FinancialSummaryReportQuery,
  RiskExposureReportQuery,
  SecurityAuditReportQuery,
} from '@workspace/contracts/admin'
import type { Response } from 'express'
import type { z } from 'zod'

function sendRenderedReport<TJson>(
  res: Response,
  rendered: RenderedReportResult<TJson>,
  jsonSchema: z.ZodType<TJson>,
): TJson | StreamableFile {
  res.setHeader('Cache-Control', 'no-store')
  if (rendered.format === 'json') {
    return jsonSchema.parse(rendered.payload)
  }

  res.setHeader('Content-Disposition', `attachment; filename="${rendered.filename}"`)
  res.setHeader('X-Content-SHA256', rendered.document.sha256Hex)
  return new StreamableFile(rendered.document.buffer, {
    type: rendered.contentType,
  })
}

@ApiTags('Admin Reports')
@Controller('admin/reports')
@Roles(Role.BANK_STAFF, Role.ADMIN_AUDITOR)
export class AdminReportsController {
  constructor(private readonly adminReportsService: AdminReportsService) {}

  @Get('financial-summary')
  @ApiOperation({
    summary: 'Generate Financial Activity Summary report (JSON, CSV, or PDF)',
    operationId: 'getFinancialSummaryReport',
  })
  @ApiResponse({
    status: 200,
    description: 'Financial Activity Summary report',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/FinancialSummaryReportResponse' },
      },
      'text/csv': {
        schema: { type: 'string' },
      },
      'application/pdf': {
        schema: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Bad Request', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 422,
    description: 'Invalid Date Range',
    standardSchema: problemDetailsSchema,
  })
  async getFinancialSummaryReport(
    @Query({ schema: financialSummaryReportQuerySchema }) query: FinancialSummaryReportQuery,
    @Res({ passthrough: true }) res: Response,
  ) {
    const rendered = await this.adminReportsService.generateFinancialSummary({
      from: query.from,
      to: query.to,
      format: query.format,
    })
    return sendRenderedReport(res, rendered, financialSummaryReportResponseSchema)
  }

  @Get('security-audit')
  @ApiOperation({
    summary:
      'Generate Security & Recovery Audit report with tamper-evident hashes (JSON, CSV, or PDF)',
    operationId: 'getSecurityAuditReport',
  })
  @ApiResponse({
    status: 200,
    description: 'Security & Recovery Audit report',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/SecurityAuditReportResponse' },
      },
      'text/csv': {
        schema: { type: 'string' },
      },
      'application/pdf': {
        schema: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Bad Request', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 422,
    description: 'Invalid Date Range or Cursor',
    standardSchema: problemDetailsSchema,
  })
  async getSecurityAuditReport(
    @Query({ schema: securityAuditReportQuerySchema }) query: SecurityAuditReportQuery,
    @Res({ passthrough: true }) res: Response,
  ) {
    const rendered = await this.adminReportsService.generateSecurityAudit({
      from: query.from,
      to: query.to,
      ...(query.action === undefined ? {} : { action: query.action }),
      ...(query.outcome === undefined ? {} : { outcome: query.outcome }),
      amlOnly: query.amlOnly,
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      pageSize: query.pageSize,
      format: query.format,
    })
    return sendRenderedReport(res, rendered, securityAuditReportResponseSchema)
  }

  @Get('risk-exposure')
  @ApiOperation({
    summary: 'Generate Risk & Profit/Loss Exposure report across Trust Tiers (JSON, CSV, or PDF)',
    operationId: 'getRiskExposureReport',
  })
  @ApiResponse({
    status: 200,
    description: 'Risk & Profit/Loss Exposure report',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/RiskExposureReportResponse' },
      },
      'text/csv': {
        schema: { type: 'string' },
      },
      'application/pdf': {
        schema: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Bad Request', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 401, description: 'Unauthorized', standardSchema: problemDetailsSchema })
  @ApiResponse({ status: 403, description: 'Forbidden', standardSchema: problemDetailsSchema })
  @ApiResponse({
    status: 422,
    description: 'Validation Failed',
    standardSchema: problemDetailsSchema,
  })
  async getRiskExposureReport(
    @Query({ schema: riskExposureReportQuerySchema }) query: RiskExposureReportQuery,
    @Res({ passthrough: true }) res: Response,
  ) {
    const rendered = await this.adminReportsService.generateRiskExposure({
      ...(query.tier === undefined ? {} : { tier: query.tier }),
      negativeNrpOnly: query.negativeNrpOnly,
      format: query.format,
    })
    return sendRenderedReport(res, rendered, riskExposureReportResponseSchema)
  }
}
