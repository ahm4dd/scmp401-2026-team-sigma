import { HttpResponse, http } from 'msw'

import {
  SAMPLE_EXPORT_PAYLOADS,
  SAMPLE_EXPORT_SHA256,
  SEEDED_AUDIT_ENTRIES_PAGE_1,
  SEEDED_AUDIT_ENTRIES_PAGE_2,
  createAccountStateTransitionResponse,
  createAdminAccountLookupResponse,
  createFinancialSummaryReportResponse,
  createRiskExposureReportResponse,
  createSecurityAuditReportResponse,
  createStaffKycReferenceResponse,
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
      return new HttpResponse(SAMPLE_EXPORT_PAYLOADS.riskCsv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="risk-exposure-2026-12.csv"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256.riskCsv,
        },
      })
    }

    if (format === 'pdf') {
      return new HttpResponse(SAMPLE_EXPORT_PAYLOADS.riskPdf, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="risk-exposure-2026-12.pdf"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256.riskPdf,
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
      return new HttpResponse(SAMPLE_EXPORT_PAYLOADS.financialCsv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="financial-summary-2026-12.csv"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256.financialCsv,
        },
      })
    }

    if (format === 'pdf') {
      return new HttpResponse(SAMPLE_EXPORT_PAYLOADS.financialPdf, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="financial-summary-2026-12.pdf"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256.financialPdf,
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
      return new HttpResponse(SAMPLE_EXPORT_PAYLOADS.auditCsv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="security-audit-2026-12.csv"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256.auditCsv,
        },
      })
    }

    if (format === 'pdf') {
      return new HttpResponse(SAMPLE_EXPORT_PAYLOADS.auditPdf, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="security-audit-2026-12.pdf"',
          'X-Content-SHA256': SAMPLE_EXPORT_SHA256.auditPdf,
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

export function createStaffKycReferenceHandler() {
  return http.post('*/api/v1/auth/recover/mfa/staff-reference', async ({ request }) => {
    const body = (await request.json()) as components['schemas']['StaffKycReferenceRequest']
    return HttpResponse.json<components['schemas']['StaffKycReferenceResponse']>(
      createStaffKycReferenceResponse({
        userId: body.userId,
        reasonCode: body.reasonCode,
      }),
      { status: 201 },
    )
  })
}

export function createStaffOpenAccountHandler() {
  return http.post('*/api/v1/accounts', async ({ request }) => {
    const body = (await request.json()) as components['schemas']['CreateAccountRequest']
    const isSavings = body.accountType === 'SAVINGS'
    const openingDeposit = body.openingDeposit
      ? `${body.openingDeposit.includes('.') ? body.openingDeposit.padEnd(body.openingDeposit.indexOf('.') + 5, '0') : `${body.openingDeposit}.0000`}`
      : '0.0000'

    return HttpResponse.json<components['schemas']['AccountResponse']>(
      {
        ...SEEDED_ACCOUNTS.aliceCurrent,
        accountId: '990e8400-e29b-41d4-a716-446655440099',
        accountNumber: 'SIGMA-000099',
        userId: body.ownerUserId ?? SEEDED_ACCOUNTS.aliceCurrent.userId,
        accountType: body.accountType,
        accountStatus: 'ACTIVE',
        balance: openingDeposit,
        availableBalance: openingDeposit,
        overdraftLimit: isSavings ? '0.0000' : '500.0000',
        minBalanceFloor: isSavings ? '100.0000' : '0.0000',
        interestRate: isSavings ? '0.0250' : '0.0000',
        version: 1,
      },
      { status: 201, headers: { ETag: '"v1"' } },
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
  createStaffKycReferenceHandler(),
  createStaffOpenAccountHandler(),
]
