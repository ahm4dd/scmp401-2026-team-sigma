import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const PAYMENT_GATEWAY_PORT_TOKEN = Symbol('PAYMENT_GATEWAY_PORT_TOKEN')

export interface PaymentGatewayAuthorizeRequest {
  readonly paymentId: string
  readonly transactionId: string
  readonly merchantId: string
  readonly merchantCode: string
  readonly invoiceReference: string
  readonly amount: Money
  readonly feeAmount: Money
  readonly totalAmount: Money
  readonly currency: 'USD'
  readonly requestId: string
}

export type PaymentGatewayResult =
  | {
      readonly status: 'SETTLED'
      readonly gatewayReference: string
    }
  | {
      readonly status: 'DECLINED'
      readonly declineCode: string
      readonly gatewayReference?: string
    }

export type PaymentGatewayFailureKind = 'TIMEOUT' | 'UNAVAILABLE'

/**
 * Typed infrastructure error thrown by `PaymentGatewayPort` on 5-second SLA timeout,
 * transport failure, or HTTP 5xx upstream failure (SRS §6).
 */
export class PaymentGatewayError extends Error {
  readonly kind: PaymentGatewayFailureKind
  readonly statusCode?: number

  constructor(kind: PaymentGatewayFailureKind, message: string, statusCode?: number) {
    super(message)
    this.name = 'PaymentGatewayError'
    this.kind = kind
    if (statusCode !== undefined) {
      this.statusCode = statusCode
    }
  }

  static timeout(timeoutMs: number): PaymentGatewayError {
    return new PaymentGatewayError(
      'TIMEOUT',
      `Payment gateway request timed out after ${timeoutMs}ms.`,
    )
  }

  static unavailable(message: string, statusCode?: number): PaymentGatewayError {
    return new PaymentGatewayError('UNAVAILABLE', message, statusCode)
  }
}

export interface PaymentGatewayPort {
  authorizeAndSettle(request: PaymentGatewayAuthorizeRequest): Promise<PaymentGatewayResult>
}
