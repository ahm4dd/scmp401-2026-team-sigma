import { Module } from '@nestjs/common'

import { ADMIN_UNIT_OF_WORK_TOKEN } from '@/modules/admin/application/ports/admin-unit-of-work.port.js'
import { REPORTING_REPOSITORY_PORT_TOKEN } from '@/modules/admin/application/ports/reporting.repository.port.js'
import { AdminGovernanceService } from '@/modules/admin/application/services/admin-governance.service.js'
import { AdminReportsService } from '@/modules/admin/application/services/admin-reports.service.js'
import { DrizzleAdminUnitOfWork } from '@/modules/admin/infrastructure/adapters/drizzle-admin-unit-of-work.adapter.js'
import { PgReportingRepository } from '@/modules/admin/infrastructure/repositories/pg-reporting.repository.js'
import { AdminAccountsController } from '@/modules/admin/presentation/controllers/admin-accounts.controller.js'
import { AdminGovernanceController } from '@/modules/admin/presentation/controllers/admin-governance.controller.js'
import { AdminReportsController } from '@/modules/admin/presentation/controllers/admin-reports.controller.js'
import { CLOCK_PORT_TOKEN, systemClock } from '@/shared-kernel/application/ports/clock.port.js'
import {
  ID_GENERATOR_PORT_TOKEN,
  uuidIdGenerator,
} from '@/shared-kernel/application/ports/id-generator.port.js'

/**
 * Administrative Governance & Reporting context (Stage 2-3 Lean, SR-1.5, SR-4.1..4.4, ADR 0003,
 * ADR 0013). Reporting reads run exclusively on the read-only `sigma_reporting` pool; state
 * mutations delegate atomically to `AccountGovernancePort`.
 */
@Module({
  controllers: [AdminAccountsController, AdminGovernanceController, AdminReportsController],
  providers: [
    { provide: CLOCK_PORT_TOKEN, useValue: systemClock },
    { provide: ID_GENERATOR_PORT_TOKEN, useValue: uuidIdGenerator },
    { provide: REPORTING_REPOSITORY_PORT_TOKEN, useClass: PgReportingRepository },
    { provide: ADMIN_UNIT_OF_WORK_TOKEN, useClass: DrizzleAdminUnitOfWork },
    AdminGovernanceService,
    AdminReportsService,
  ],
  exports: [AdminGovernanceService, AdminReportsService],
})
export class AdminModule {}
