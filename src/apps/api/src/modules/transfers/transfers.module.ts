import { Module } from '@nestjs/common'

import { RECOVERY_COOLDOWN_PORT_TOKEN } from '@/modules/transfers/application/ports/recovery-cooldown.port.js'
import { STEP_UP_MFA_PORT_TOKEN } from '@/modules/transfers/application/ports/step-up-mfa.port.js'
import { TransfersService } from '@/modules/transfers/application/services/transfers.service.js'
import { DefaultRecoveryCooldownAdapter } from '@/modules/transfers/infrastructure/adapters/default-recovery-cooldown.adapter.js'
import { FailClosedStepUpMfaAdapter } from '@/modules/transfers/infrastructure/adapters/fail-closed-step-up-mfa.adapter.js'
import { TransfersController } from '@/modules/transfers/presentation/controllers/transfers.controller.js'
import { CLOCK_PORT_TOKEN, systemClock } from '@/shared-kernel/application/ports/clock.port.js'
import {
  ID_GENERATOR_PORT_TOKEN,
  uuidIdGenerator,
} from '@/shared-kernel/application/ports/id-generator.port.js'

@Module({
  controllers: [TransfersController],
  providers: [
    { provide: CLOCK_PORT_TOKEN, useValue: systemClock },
    { provide: ID_GENERATOR_PORT_TOKEN, useValue: uuidIdGenerator },
    { provide: STEP_UP_MFA_PORT_TOKEN, useClass: FailClosedStepUpMfaAdapter },
    { provide: RECOVERY_COOLDOWN_PORT_TOKEN, useClass: DefaultRecoveryCooldownAdapter },
    TransfersService,
  ],
})
export class TransfersModule {}
