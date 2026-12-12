import { ConfigService } from '@nestjs/config'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HttpPaymentGatewayAdapter } from '@/modules/payments/infrastructure/adapters/http-payment-gateway.adapter.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { Env } from '@/app/config/env.schema.js'
import type { PaymentGatewayAuthorizeRequest } from '@/modules/payments/application/ports/payment-gateway.port.js'

const SAMPLE_REQUEST: PaymentGatewayAuthorizeRequest = {
  paymentId: '11111111-1111-4111-8111-111111111111',
  transactionId: '22222222-2222-4222-8222-222222222222',
  merchantId: '33333333-3333-4333-8333-333333333333',
  merchantCode: 'UTIL-POWER-01',
  invoiceReference: 'INV-001',
  amount: Money.fromDb('100.0000'),
  feeAmount: Money.zero(),
  totalAmount: Money.fromDb('100.0000'),
  currency: 'USD',
  requestId: 'req_gw_001',
}

function createConfig(
  overrides: Partial<Record<keyof Env, unknown>> = {},
): ConfigService<Env, true> {
  const values: Record<string, unknown> = {
    NODE_ENV: 'test',
    PAYMENT_GATEWAY_URL: undefined,
    PAYMENT_GATEWAY_API_KEY: undefined,
    PAYMENT_GATEWAY_TIMEOUT_MS: 5000,
    ...overrides,
  }
  return {
    get: vi.fn((key: string) => values[key]),
  } as unknown as ConfigService<Env, true>
}

describe('http payment gateway adapter (SRS §6)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('settles deterministically in .local sandbox mode without external calls', async () => {
    const adapter = new HttpPaymentGatewayAdapter(
      createConfig({ PAYMENT_GATEWAY_URL: 'https://payments.sandbox.local/authorize' }),
    )

    const result = await adapter.authorizeAndSettle(SAMPLE_REQUEST)
    expect(result).toEqual({
      status: 'SETTLED',
      gatewayReference: expect.stringMatching(/^sandbox_/u),
    })
  })

  it('propagates X-Request-Id, X-Payment-Id, Authorization, and parses DECLINED cleanly', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'DECLINED', declineCode: 'INSUFFICIENT_FUNDS' }), {
        status: 402,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const adapter = new HttpPaymentGatewayAdapter(
      createConfig({
        PAYMENT_GATEWAY_URL: 'https://gateway.example.com/v1/authorize',
        PAYMENT_GATEWAY_API_KEY: 'secret-api-key',
      }),
    )

    const result = await adapter.authorizeAndSettle(SAMPLE_REQUEST)
    expect(result).toEqual({
      status: 'DECLINED',
      declineCode: 'INSUFFICIENT_FUNDS',
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example.com/v1/authorize',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'x-request-id': 'req_gw_001',
          'x-payment-id': SAMPLE_REQUEST.paymentId,
          'authorization': 'Bearer secret-api-key',
        }),
      }),
    )
  })

  it('throws PaymentGatewayUnavailableError on upstream HTTP 5xx', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('bad gateway', { status: 503 })))

    const adapter = new HttpPaymentGatewayAdapter(
      createConfig({ PAYMENT_GATEWAY_URL: 'https://gateway.example.com/v1/authorize' }),
    )

    await expect(adapter.authorizeAndSettle(SAMPLE_REQUEST)).rejects.toMatchObject({
      name: 'PaymentGatewayError',
      kind: 'UNAVAILABLE',
      statusCode: 503,
    })
  })

  it('aborts and throws PaymentGatewayError(TIMEOUT) when timeout elapses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }),
    )

    const adapter = new HttpPaymentGatewayAdapter(
      createConfig({
        PAYMENT_GATEWAY_URL: 'https://gateway.example.com/v1/authorize',
        PAYMENT_GATEWAY_TIMEOUT_MS: 20,
      }),
    )

    await expect(adapter.authorizeAndSettle(SAMPLE_REQUEST)).rejects.toMatchObject({
      name: 'PaymentGatewayError',
      kind: 'TIMEOUT',
    })
  })

  it('handles unset config, SETTLED fallback reference, explicit gatewayReference, HTTP 400, and transport errors', async () => {
    const defaultAdapter = new HttpPaymentGatewayAdapter()
    await expect(defaultAdapter.authorizeAndSettle(SAMPLE_REQUEST)).resolves.toMatchObject({
      status: 'SETTLED',
      gatewayReference: expect.stringMatching(/^sandbox_/u),
    })

    // HTTP 200 with missing JSON body falls back to generated gw_ reference
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not-json', { status: 200 })))
    const liveAdapter = new HttpPaymentGatewayAdapter(
      createConfig({ PAYMENT_GATEWAY_URL: 'https://gateway.example.com/v1/authorize' }),
    )
    await expect(liveAdapter.authorizeAndSettle(SAMPLE_REQUEST)).resolves.toEqual({
      status: 'SETTLED',
      gatewayReference: `gw_${SAMPLE_REQUEST.paymentId.replaceAll('-', '').slice(0, 16)}`,
    })

    // HTTP 200 with explicit gatewayReference preserves it
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ gatewayReference: 'ext_999' }), { status: 200 }),
        ),
    )
    await expect(liveAdapter.authorizeAndSettle(SAMPLE_REQUEST)).resolves.toEqual({
      status: 'SETTLED',
      gatewayReference: 'ext_999',
    })

    // DECLINED carrying gatewayReference preserves it
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ status: 'DECLINED', gatewayReference: 'dec_1' }), {
          status: 200,
        }),
      ),
    )
    await expect(liveAdapter.authorizeAndSettle(SAMPLE_REQUEST)).resolves.toEqual({
      status: 'DECLINED',
      declineCode: 'GATEWAY_DECLINED',
      gatewayReference: 'dec_1',
    })

    // Unexpected 4xx -> UNAVAILABLE
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('bad req', { status: 400 })))
    await expect(liveAdapter.authorizeAndSettle(SAMPLE_REQUEST)).rejects.toMatchObject({
      kind: 'UNAVAILABLE',
      statusCode: 400,
    })

    // Transport failure -> UNAVAILABLE
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('connect ECONNREFUSED')))
    await expect(liveAdapter.authorizeAndSettle(SAMPLE_REQUEST)).rejects.toMatchObject({
      kind: 'UNAVAILABLE',
    })
  })

  it('fails closed in NODE_ENV=production for unset, .local sandbox, and plain http:// URLs', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    const prodUnset = new HttpPaymentGatewayAdapter(
      createConfig({ NODE_ENV: 'production', PAYMENT_GATEWAY_URL: undefined }),
    )
    await expect(prodUnset.authorizeAndSettle(SAMPLE_REQUEST)).rejects.toMatchObject({
      name: 'PaymentGatewayError',
      kind: 'UNAVAILABLE',
    })

    const prodLocal = new HttpPaymentGatewayAdapter(
      createConfig({
        NODE_ENV: 'production',
        PAYMENT_GATEWAY_URL: 'https://sandbox.payment-gateway.local',
      }),
    )
    await expect(prodLocal.authorizeAndSettle(SAMPLE_REQUEST)).rejects.toMatchObject({
      name: 'PaymentGatewayError',
      kind: 'UNAVAILABLE',
    })

    const prodPlainHttp = new HttpPaymentGatewayAdapter(
      createConfig({
        NODE_ENV: 'production',
        PAYMENT_GATEWAY_URL: 'http://gateway.example.com/v1/authorize',
      }),
    )
    await expect(prodPlainHttp.authorizeAndSettle(SAMPLE_REQUEST)).rejects.toMatchObject({
      name: 'PaymentGatewayError',
      kind: 'UNAVAILABLE',
    })

    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
