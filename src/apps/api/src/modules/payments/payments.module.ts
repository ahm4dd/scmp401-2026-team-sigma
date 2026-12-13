import { Module } from '@nestjs/common'

import { PAYMENT_GATEWAY_PORT_TOKEN } from '@/modules/payments/application/ports/payment-gateway.port.js'
import { PaymentsService } from '@/modules/payments/application/services/payments.service.js'
import { PaymentCircuitBreaker } from '@/modules/payments/domain/policies/payment-circuit-breaker.js'
import { HttpPaymentGatewayAdapter } from '@/modules/payments/infrastructure/adapters/http-payment-gateway.adapter.js'
import { MerchantsController } from '@/modules/payments/presentation/controllers/merchants.controller.js'
import { PaymentsController } from '@/modules/payments/presentation/controllers/payments.controller.js'
import { CLOCK_PORT_TOKEN, systemClock } from '@/shared-kernel/application/ports/clock.port.js'
import {
  ID_GENERATOR_PORT_TOKEN,
  uuidIdGenerator,
} from '@/shared-kernel/application/ports/id-generator.port.js'

/**
 * Payments & Merchant Settlement context (Stage 4 Full DDD, UR-7, SR-3.5, SRS §6, ADR 0007).
 * Consumes AccountPaymentPort without importing `@workspace/database` or Drizzle ORM directly.
 */
@Module({
  controllers: [MerchantsController, PaymentsController],
  providers: [
    { provide: CLOCK_PORT_TOKEN, useValue: systemClock },
    { provide: ID_GENERATOR_PORT_TOKEN, useValue: uuidIdGenerator },
    { provide: PaymentCircuitBreaker, useFactory: () => new PaymentCircuitBreaker() },
    { provide: PAYMENT_GATEWAY_PORT_TOKEN, useClass: HttpPaymentGatewayAdapter },
    PaymentsService,
  ],
  exports: [PaymentsService],
})
export class PaymentsModule {}
