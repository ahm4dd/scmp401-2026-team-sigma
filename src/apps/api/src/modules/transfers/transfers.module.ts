import { Module } from '@nestjs/common'

import { TransfersService } from '@/modules/transfers/application/services/transfers.service.js'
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
    TransfersService,
  ],
})
export class TransfersModule {}
