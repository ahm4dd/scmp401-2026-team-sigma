import { PaymentGatewayError } from '@/modules/payments/application/ports/payment-gateway.port.js'

import type {
  PaymentGatewayAuthorizeRequest,
  PaymentGatewayPort,
  PaymentGatewayResult,
} from '@/modules/payments/application/ports/payment-gateway.port.js'

/** Invoice-reference prefixes that select the stub's behaviour; anything else settles. */
export const GATEWAY_INVOICE_PREFIX = {
  DECLINE: 'DECLINE-',
  TIMEOUT: 'TIMEOUT-',
  UNAVAILABLE: 'UNAVAIL-',
} as const

const STUB_TIMEOUT_MS = 5000

/**
 * Deterministic stand-in for the external payment gateway (SR-3.5). It never sleeps: a "timeout"
 * is the typed `PaymentGatewayError.timeout` the real adapter throws after its 5 s SLA, so a
 * suite can prove the hold-release path without waiting. Behaviour is chosen per invoice reference.
 */
export class GatewayStub implements PaymentGatewayPort {
  readonly calls: PaymentGatewayAuthorizeRequest[] = []

  authorizeAndSettle(request: PaymentGatewayAuthorizeRequest): Promise<PaymentGatewayResult> {
    this.calls.push(request)
    const reference = request.invoiceReference
    if (reference.startsWith(GATEWAY_INVOICE_PREFIX.TIMEOUT)) {
      return Promise.reject(PaymentGatewayError.timeout(STUB_TIMEOUT_MS))
    }
    if (reference.startsWith(GATEWAY_INVOICE_PREFIX.UNAVAILABLE)) {
      return Promise.reject(PaymentGatewayError.unavailable('stub upstream failure', 503))
    }
    if (reference.startsWith(GATEWAY_INVOICE_PREFIX.DECLINE)) {
      return Promise.resolve({
        status: 'DECLINED',
        declineCode: 'INSUFFICIENT_GATEWAY_FUNDS',
        gatewayReference: `rtm_gw_decline_${request.paymentId.slice(0, 12)}`,
      })
    }
    return Promise.resolve({
      status: 'SETTLED',
      gatewayReference: `rtm_gw_${request.paymentId.slice(0, 12)}`,
    })
  }

  reset(): void {
    this.calls.length = 0
  }
}
