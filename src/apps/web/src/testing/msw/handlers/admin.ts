import { HttpResponse, http } from 'msw'

import {
  SAMPLE_EXPORT_SHA256_CSV,
  SAMPLE_EXPORT_SHA256_PDF,
  SEEDED_AUDIT_ENTRIES_PAGE_1,
  SEEDED_AUDIT_ENTRIES_PAGE_2,
  createAccountStateTransitionResponse,
  createAdminAccountLookupResponse,
  createFinancialSummaryReportResponse,
  createRiskExposureReportResponse,
  createSecurityAuditReportResponse,
  createUnlockAccountResponse,
} from '@/testing/fixtures/admin.fixtures.js'
import { createProblemDetails } from '@/testing/fixtures/auth.fixtures.js'
import { SEEDED_ACCOUNTS, createStepUpMfaResponse } from '@/testing/fixtures/banking.fixtures.js'

import type { components } from '@workspace/api-types'

export function createRiskExposureReportHandler() {
  return http.get('*/api/v1/admin/reports/risk-exposure', ({ request }) => {
    const url = new URL(request.url)
    const format = url.searchParams.get('format') ?? 'json'
    const tier = url.searchParams.get('tier')
    const negativeNrpOnly = url.searchParams.get('negativeNrpOnly') === 'true'

    if (format === 'csv') {
      return new HttpResponse('riskTier,customerCount,totalExpectedLoss\nLOW,28,60.0000\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="risk-exposure-2026-12.csv"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256_CSV,
        },
      })
    }

    if (format === 'pdf') {
      return new HttpResponse('%PDF-1.4 SIGMA RISK REPORT', {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="risk-exposure-2026-12.pdf"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256_PDF,
        },
      })
    }

    const base = createRiskExposureReportResponse()
    const filteredCohorts = base.cohorts.filter((cohort) => {
      if (tier && cohort.riskTier !== tier) {
        return false
      }
      if (negativeNrpOnly && cohort.negativeNrpAccountCount === 0) {
        return false
      }
      return true
    })
    const filteredProfiles = base.flaggedProfiles.filter((profile) => {
      if (tier && profile.riskTier !== tier) {
        return false
      }
      if (negativeNrpOnly && !profile.netRiskAdjustedProfit.startsWith('-')) {
        return false
      }
      return true
    })

    return HttpResponse.json<components['schemas']['RiskExposureReportResponse']>(
      {
        ...base,
        cohorts: filteredCohorts,
        flaggedProfiles: filteredProfiles,
      },
      { status: 200 },
    )
  })
}

export function createFinancialSummaryReportHandler() {
  return http.get('*/api/v1/admin/reports/financial-summary', ({ request }) => {
    const url = new URL(request.url)
    const from = url.searchParams.get('from') ?? ''
    const to = url.searchParams.get('to') ?? ''
    const format = url.searchParams.get('format') ?? 'json'

    if (from && to && Date.parse(from) > Date.parse(to)) {
      return HttpResponse.json<components['schemas']['ProblemDetails']>(
        createProblemDetails({
          status: 422,
          title: 'Unprocessable Entity',
          errorCode: 'ERR_INVALID_DATE_RANGE',
          detail: 'Report start date must be earlier than or equal to end date.',
          instance: '/api/v1/admin/reports/financial-summary',
          requestId: 'req_fin_invalid_range_01',
        }),
        { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
      )
    }

    if (format === 'csv') {
      return new HttpResponse('category,count,volume\ndeposits,42,48250.0000\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="financial-summary-2026-12.csv"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256_CSV,
        },
      })
    }

    if (format === 'pdf') {
      return new HttpResponse('%PDF-1.4 SIGMA FINANCIAL SUMMARY', {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="financial-summary-2026-12.pdf"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256_PDF,
        },
      })
    }

    return HttpResponse.json<components['schemas']['FinancialSummaryReportResponse']>(
      createFinancialSummaryReportResponse({ from, to }),
      { status: 200 },
    )
  })
}

export function createSecurityAuditReportHandler() {
  return http.get('*/api/v1/admin/reports/security-audit', ({ request }) => {
    const url = new URL(request.url)
    const from = url.searchParams.get('from') ?? ''
    const to = url.searchParams.get('to') ?? ''
    const action = url.searchParams.get('action')
    const outcome = url.searchParams.get('outcome')
    const amlOnly = url.searchParams.get('amlOnly') === 'true'
    const cursor = url.searchParams.get('cursor')
    const format = url.searchParams.get('format') ?? 'json'

    if (from && to && Date.parse(from) > Date.parse(to)) {
      return HttpResponse.json<components['schemas']['ProblemDetails']>(
        createProblemDetails({
          status: 422,
          title: 'Unprocessable Entity',
          errorCode: 'ERR_INVALID_DATE_RANGE',
          detail: 'Report start date must be earlier than or equal to end date.',
          instance: '/api/v1/admin/reports/security-audit',
          requestId: 'req_audit_invalid_range_01',
        }),
        { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
      )
    }

    if (format === 'csv') {
      return new HttpResponse('eventId,action,outcome\naa111111,account.frozen,SUCCESS\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="security-audit-2026-12.csv"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256_CSV,
        },
      })
    }

    if (format === 'pdf') {
      return new HttpResponse('%PDF-1.4 SIGMA SECURITY AUDIT', {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="security-audit-2026-12.pdf"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256_PDF,
        },
      })
    }

    if (cursor === 'cur_page_2') {
      return HttpResponse.json<components['schemas']['SecurityAuditReportResponse']>(
        createSecurityAuditReportResponse({
          entries: SEEDED_AUDIT_ENTRIES_PAGE_2,
          nextCursor: null,
          hasMore: false,
        }),
        { status: 200 },
      )
    }

    const filtered = [...SEEDED_AUDIT_ENTRIES_PAGE_1, ...SEEDED_AUDIT_ENTRIES_PAGE_2].filter(
      (entry) => {
        if (action && entry.action !== action) {
          return false
        }
        if (outcome && entry.outcome !== outcome) {
          return false
        }
        if (amlOnly && !entry.action.startsWith('aml.')) {
          return false
        }
        return true
      },
    )

    const isUnfiltered = !action && !outcome && !amlOnly
    return HttpResponse.json<components['schemas']['SecurityAuditReportResponse']>(
      createSecurityAuditReportResponse({
        entries: isUnfiltered ? SEEDED_AUDIT_ENTRIES_PAGE_1 : filtered,
        nextCursor: isUnfiltered ? 'cur_page_2' : null,
        hasMore: isUnfiltered,
      }),
      { status: 200 },
    )
  })
}

export function createAdminAccountsLookupHandler(
  accounts: readonly components['schemas']['AccountResponse'][] = [
    SEEDED_ACCOUNTS.aliceCurrent,
    SEEDED_ACCOUNTS.bobSavings,
  ],
) {
  return http.get('*/api/v1/admin/accounts', ({ request }) => {
    const url = new URL(request.url)
    const accountNumber = url.searchParams.get('accountNumber')
    const userId = url.searchParams.get('userId')

    const matched = accounts.filter((account) => {
      if (accountNumber) {
        return account.accountNumber === accountNumber
      }
      if (userId) {
        return account.userId === userId
      }
      return false
    })

    return HttpResponse.json<components['schemas']['AdminAccountLookupResponse']>(
      createAdminAccountLookupResponse(matched),
      { status: 200 },
    )
  })
}

export function createAdminStepUpHandler() {
  return http.post('*/api/v1/auth/mfa/step-up', async ({ request }) => {
    const body = (await request.json()) as components['schemas']['StepUpMfaRequest']
    return HttpResponse.json<components['schemas']['StepUpMfaResponse']>(
      createStepUpMfaResponse({
        action: body.action,
        stepUpToken: `stp_${body.action.toLowerCase()}_01`,
      }),
      { status: 200 },
    )
  })
}

type TransitionOrProblem =
  | components['schemas']['AccountStateTransitionResponse']
  | components['schemas']['ProblemDetails']

export function createFreezeAccountHandler(options?: {
  readonly expectedEtag?: string
  readonly nextVersion?: number
}) {
  const expectedEtag = options?.expectedEtag ?? '"v2"'
  const nextVersion = options?.nextVersion ?? 3

  return http.post('*/api/v1/accounts/:accountId/freeze', async ({ request, params }) => {
    const ifMatch = request.headers.get('If-Match')
    if (ifMatch !== expectedEtag) {
      return HttpResponse.json<TransitionOrProblem>(
        createProblemDetails({
          status: 412,
          title: 'Precondition Failed',
          errorCode: 'ERR_PRECONDITION_FAILED',
          detail: 'Resource version does not match If-Match header; refresh and retry.',
          instance: `/api/v1/accounts/${String(params.accountId)}/freeze`,
          requestId: 'req_freeze_412_01',
        }),
        { status: 412, headers: { 'Content-Type': 'application/problem+json' } },
      )
    }

    const body = (await request.json()) as components['schemas']['FreezeAccountRequest']
    return HttpResponse.json<TransitionOrProblem>(
      createAccountStateTransitionResponse({
        accountId: String(params.accountId),
        previousStatus: 'ACTIVE',
        accountStatus: 'FROZEN',
        reasonCode: body.reasonCode,
        version: nextVersion,
      }),
      { status: 200, headers: { ETag: `"v${nextVersion}"` } },
    )
  })
}

export function createUnfreezeAccountHandler(options?: {
  readonly expectedEtag?: string
  readonly nextVersion?: number
}) {
  const expectedEtag = options?.expectedEtag ?? '"v3"'
  const nextVersion = options?.nextVersion ?? 4

  return http.post('*/api/v1/accounts/:accountId/unfreeze', async ({ request, params }) => {
    const ifMatch = request.headers.get('If-Match')
    if (ifMatch !== expectedEtag) {
      return HttpResponse.json<TransitionOrProblem>(
        createProblemDetails({
          status: 412,
          title: 'Precondition Failed',
          errorCode: 'ERR_PRECONDITION_FAILED',
          detail: 'Resource version does not match If-Match header; refresh and retry.',
          instance: `/api/v1/accounts/${String(params.accountId)}/unfreeze`,
          requestId: 'req_unfreeze_412_01',
        }),
        { status: 412, headers: { 'Content-Type': 'application/problem+json' } },
      )
    }

    const body = (await request.json()) as components['schemas']['UnfreezeAccountRequest']
    return HttpResponse.json<TransitionOrProblem>(
      createAccountStateTransitionResponse({
        accountId: String(params.accountId),
        previousStatus: 'FROZEN',
        accountStatus: 'ACTIVE',
        reasonCode: body.reasonCode,
        version: nextVersion,
      }),
      { status: 200, headers: { ETag: `"v${nextVersion}"` } },
    )
  })
}

export function createUnlockUserHandler() {
  return http.post('*/api/v1/auth/recover/unlock', async ({ request }) => {
    const body = (await request.json()) as components['schemas']['UnlockAccountRequest']
    return HttpResponse.json<components['schemas']['UnlockAccountResponse']>(
      createUnlockAccountResponse({
        userId: body.userId,
        reasonCode: body.reasonCode,
      }),
      { status: 200 },
    )
  })
}

export const defaultAdminHandlers = [
  createRiskExposureReportHandler(),
  createFinancialSummaryReportHandler(),
  createSecurityAuditReportHandler(),
  createAdminAccountsLookupHandler(),
  createAdminStepUpHandler(),
  createFreezeAccountHandler(),
  createUnfreezeAccountHandler(),
  createUnlockUserHandler(),
]
