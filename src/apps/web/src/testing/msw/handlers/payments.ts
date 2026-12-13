import { HttpResponse, http } from 'msw'

import {
  createMerchantListResponse,
  createPaymentResponse,
} from '@/testing/fixtures/banking.fixtures.js'

import type { components } from '@workspace/api-types'

export const defaultPaymentsHandlers = [
  http.get('*/api/v1/merchants', () =>
    HttpResponse.json<components['schemas']['MerchantListResponse']>(createMerchantListResponse(), {
      status: 200,
    }),
  ),
  http.post('*/api/v1/payments', () =>
    HttpResponse.json<components['schemas']['PaymentResponse']>(createPaymentResponse(), {
      status: 201,
    }),
  ),
  http.get('*/api/v1/payments/:paymentId', () =>
    HttpResponse.json<components['schemas']['PaymentResponse']>(createPaymentResponse(), {
      status: 200,
    }),
  ),
]
