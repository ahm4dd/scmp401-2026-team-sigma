import { Inject, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { PaymentGatewayError } from '@/modules/payments/application/ports/payment-gateway.port.js'

import type { Env } from '@/app/config/env.schema.js'
import type {
  PaymentGatewayAuthorizeRequest,
  PaymentGatewayPort,
  PaymentGatewayResult,
} from '@/modules/payments/application/ports/payment-gateway.port.js'

const DEFAULT_TIMEOUT_MS = 5000

function isSandboxUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return true
  }
  try {
    const parsed = new URL(rawUrl)
    return parsed.hostname === 'sandbox.local' || parsed.hostname.endsWith('.local')
  } catch {
    return false
  }
}

function isAbortError(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') {
    return true
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

/**
 * HTTP payment gateway adapter enforcing the strict 5-second timeout NFR (SRS §6).
 *
 * Uses `AbortController` with guaranteed `clearTimeout` cleanup so tests never leak
 * timers. In local dev or `.local` sandbox configurations, returns a deterministic sandbox
 * settlement response.
 */
@Injectable()
export class HttpPaymentGatewayAdapter implements PaymentGatewayPort {
  constructor(
    @Inject(ConfigService)
    private readonly config: ConfigService<Env, true> | null = null,
  ) {}

  async authorizeAndSettle(request: PaymentGatewayAuthorizeRequest): Promise<PaymentGatewayResult> {
    const nodeEnv = this.config?.get('NODE_ENV', { infer: true })
    const gatewayUrl = this.config?.get('PAYMENT_GATEWAY_URL', { infer: true })
    const apiKey = this.config?.get('PAYMENT_GATEWAY_API_KEY', { infer: true })
    const timeoutMs =
      this.config?.get('PAYMENT_GATEWAY_TIMEOUT_MS', { infer: true }) ?? DEFAULT_TIMEOUT_MS

    if (isSandboxUrl(gatewayUrl)) {
      if (nodeEnv === 'production') {
        throw PaymentGatewayError.unavailable('Sandbox payment gateway is forbidden in production.')
      }
      return {
        status: 'SETTLED',
        gatewayReference: `sandbox_${request.paymentId.replaceAll('-', '').slice(0, 16)}`,
      }
    }

    const targetUrl = gatewayUrl
    if (!targetUrl) {
      throw PaymentGatewayError.unavailable('Payment gateway URL is missing.')
    }
    if (nodeEnv === 'production' && !targetUrl.startsWith('https://')) {
      throw PaymentGatewayError.unavailable('Payment gateway must use HTTPS in production.')
    }

    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
    }, timeoutMs)

    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'x-request-id': request.requestId,
        'x-payment-id': request.paymentId,
      }
      if (apiKey !== undefined) {
        headers['authorization'] = `Bearer ${apiKey}`
      }

      const response = await fetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          paymentId: request.paymentId,
          transactionId: request.transactionId,
          merchantId: request.merchantId,
          merchantCode: request.merchantCode,
          invoiceReference: request.invoiceReference,
          amount: request.amount.toDb(),
          feeAmount: request.feeAmount.toDb(),
          totalAmount: request.totalAmount.toDb(),
          currency: request.currency,
        }),
        signal: controller.signal,
      })

      if (response.status >= 500) {
        throw PaymentGatewayError.unavailable(
          `Payment gateway returned upstream HTTP ${response.status}.`,
          response.status,
        )
      }

      const payload = (await response.json().catch(() => null)) as Readonly<
        Record<string, unknown>
      > | null

      if (response.status === 402 || payload?.['status'] === 'DECLINED') {
        const declineCode =
          typeof payload?.['declineCode'] === 'string' && payload['declineCode'].length > 0
            ? payload['declineCode']
            : 'GATEWAY_DECLINED'
        const gatewayReference =
          typeof payload?.['gatewayReference'] === 'string'
            ? payload['gatewayReference']
            : undefined
        return {
          status: 'DECLINED',
          declineCode,
          ...(gatewayReference === undefined ? {} : { gatewayReference }),
        }
      }

      if (!response.ok) {
        throw PaymentGatewayError.unavailable(
          `Payment gateway returned unexpected HTTP ${response.status}.`,
          response.status,
        )
      }

      const gatewayReference =
        typeof payload?.['gatewayReference'] === 'string' && payload['gatewayReference'].length > 0
          ? payload['gatewayReference']
          : `gw_${request.paymentId.replaceAll('-', '').slice(0, 16)}`

      return {
        status: 'SETTLED',
        gatewayReference,
      }
    } catch (error) {
      if (isAbortError(error)) {
        throw PaymentGatewayError.timeout(timeoutMs)
      }
      if (error instanceof PaymentGatewayError) {
        throw error
      }
      throw PaymentGatewayError.unavailable('Payment gateway transport failure.')
    } finally {
      clearTimeout(timer)
    }
  }
}
