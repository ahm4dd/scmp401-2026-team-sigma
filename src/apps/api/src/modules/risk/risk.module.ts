import { Global, Module } from '@nestjs/common'

import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { RISK_PROFILE_REPOSITORY_TOKEN } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import { RISK_UNIT_OF_WORK_TOKEN } from '@/modules/risk/application/ports/risk-unit-of-work.port.js'
import { RiskEvaluationService } from '@/modules/risk/application/services/risk-evaluation.service.js'
import { DrizzleRiskUnitOfWork } from '@/modules/risk/infrastructure/adapters/drizzle-risk-unit-of-work.adapter.js'
import { DrizzleRiskProfileRepository } from '@/modules/risk/infrastructure/repositories/drizzle-risk-profile.repository.js'
import { CLOCK_PORT_TOKEN, systemClock } from '@/shared-kernel/application/ports/clock.port.js'
import {
  ID_GENERATOR_PORT_TOKEN,
  uuidIdGenerator,
} from '@/shared-kernel/application/ports/id-generator.port.js'

/**
 * Global NestJS bounded-context module exporting RISK_EVALUATION_PORT_TOKEN
 * for accounts/ (#35) and admin/ (#36) per Rule 01 DI contract.
 */
@Global()
@Module({
  providers: [
    {
      provide: CLOCK_PORT_TOKEN,
      useValue: systemClock,
    },
    {
      provide: ID_GENERATOR_PORT_TOKEN,
      useValue: uuidIdGenerator,
    },
    {
      provide: RISK_PROFILE_REPOSITORY_TOKEN,
      useClass: DrizzleRiskProfileRepository,
    },
    {
      provide: RISK_UNIT_OF_WORK_TOKEN,
      useClass: DrizzleRiskUnitOfWork,
    },
    {
      provide: RISK_EVALUATION_PORT_TOKEN,
      useClass: RiskEvaluationService,
    },
  ],
  exports: [RISK_EVALUATION_PORT_TOKEN],
})
export class RiskModule {}
