import { HttpResponse, http } from 'msw'

import {
  createStepUpMfaResponse,
  createTransferResponse,
} from '@/testing/fixtures/banking.fixtures.js'

import type { components } from '@workspace/api-types'

export const defaultTransfersHandlers = [
  http.post('*/api/v1/auth/mfa/step-up', () =>
    HttpResponse.json<components['schemas']['StepUpMfaResponse']>(createStepUpMfaResponse(), {
      status: 200,
    }),
  ),
  http.post('*/api/v1/transfers', () =>
    HttpResponse.json<components['schemas']['TransferResponse']>(createTransferResponse(), {
      status: 201,
    }),
  ),
  http.get('*/api/v1/transfers/:transferId', () =>
    HttpResponse.json<components['schemas']['TransferResponse']>(createTransferResponse(), {
      status: 200,
    }),
  ),
]
