import { createHash, randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { AUTH_OUTBOX_EVENT_TYPE } from '@/modules/auth/application/services/auth-outbox.mapper.js'
import { RISK_OUTBOX_EVENT_TYPE } from '@/modules/risk/application/services/risk-outbox.mapper.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import { bootApp } from './support/app-harness.js'
import {
  auditLogsForEvents,
  binaryParser,
  expectLedgerConserved,
  expectOutboxCount,
  expectOutboxEvent,
  expectProblem,
  outboxEventsFor,
  readBalance,
  responseBody,
  single,
  stringField,
} from './support/assertions.js'
import {
  accountVersion,
  createCustomer,
  createCustomerSession,
  createStaffSession,
  freezeAccountViaApi,
  freezeOk,
  openAccount,
  setAccountFrozen,
  TRUST_COMPONENTS,
  unfreezeAccountViaApi,
} from './support/fixtures.js'
import { authedGet, authedPost, freshTotp, login } from './support/session.js'

import type { RtmHarness } from './support/app-harness.js'
import type { Session } from './support/session.js'

// Step-up proofs and logins each spend one TOTP step; the issuer waits for a fresh one when needed.
vi.setConfig({ testTimeout: 150_000 })

const FROM = '2020-01-01T00:00:00.000Z'
const TO = '2100-01-01T00:00:00.000Z'
const WINDOW = `from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}`
const REPORT_PATHS = {
  financialSummary: `/api/v1/admin/reports/financial-summary?${WINDOW}`,
  securityAudit: `/api/v1/admin/reports/security-audit?${WINDOW}&pageSize=10`,
  riskExposure: '/api/v1/admin/reports/risk-exposure?negativeNrpOnly=true',
} as const

interface ExposureProfile {
  readonly userId: string
  readonly expectedLoss: string
  readonly netRiskAdjustedProfit: string
  readonly exposureAtDefault: string
  readonly overdraftSuspended: boolean
  readonly consecutiveNegativeCycles: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isExposureProfile(value: unknown): value is ExposureProfile {
  return (
    isRecord(value) &&
    typeof value['userId'] === 'string' &&
    typeof value['expectedLoss'] === 'string' &&
    typeof value['netRiskAdjustedProfit'] === 'string' &&
    typeof value['exposureAtDefault'] === 'string' &&
    typeof value['overdraftSuspended'] === 'boolean' &&
    typeof value['consecutiveNegativeCycles'] === 'number'
  )
}

function exposureProfiles(body: Record<string, unknown>): readonly ExposureProfile[] {
  const profiles = body['flaggedProfiles']
  if (!Array.isArray(profiles) || !profiles.every((item) => isExposureProfile(item))) {
    throw new TypeError('Expected well-formed flaggedProfiles in the risk exposure report.')
  }
  return profiles.filter((item) => isExposureProfile(item))
}

function headerValue(headers: Record<string, unknown>, name: string): string | undefined {
  const value = headers[name]
  return typeof value === 'string' ? value : undefined
}

interface ReportRequest {
  readonly format: 'json' | 'csv' | 'pdf'
  readonly status: number
  readonly requestId: string
  readonly contentSha256: string | undefined
}

/** The JSON object a report response carries (the buffer parser keeps the raw bytes). */
function jsonObject(res: { readonly body: unknown }): Record<string, unknown> {
  const parsed: unknown = JSON.parse(Buffer.from(res.body as Buffer).toString('utf8'))
  if (!isRecord(parsed)) {
    throw new TypeError('Expected a JSON object response.')
  }
  return parsed
}

describe('admin risk reporting (UR-9, SR-2.4, SR-4.1, SR-4.2, SR-4.3, SR-4.4, DR-4, UC-09, UC-10)', () => {
  let harness: RtmHarness
  let auditor: Session
  let staff: Session

  beforeAll(async () => {
    harness = await bootApp({ suite: 'admin-reporting' })
    auditor = await createStaffSession(harness, Role.ADMIN_AUDITOR, 's14_auditor')
    staff = await createStaffSession(harness, Role.BANK_STAFF, 's14_staff')
  })

  afterAll(async () => {
    await harness.close()
  })

  function report(session: Session, path: string, format?: 'json' | 'csv' | 'pdf') {
    const url = format === undefined ? path : `${path}&format=${format}`
    return authedGet(harness, session, url).buffer(true).parse(binaryParser)
  }

  async function generate(
    session: Session,
    path: string,
    format: 'json' | 'csv' | 'pdf',
  ): Promise<ReportRequest> {
    const res = await report(session, path, format)
    return {
      format,
      status: res.status,
      requestId: headerValue(res.headers, 'x-request-id') ?? '',
      contentSha256: headerValue(res.headers, 'x-content-sha256'),
    }
  }

  /** A MEDIUM-tier customer (T = 60, PD 0.1000) with a negative-NRP billing cycle on record. */
  async function negativeNrpCustomer(tag: string) {
    const user = await createCustomer(harness, { tag, trust: TRUST_COMPONENTS.MEDIUM })
    const evaluation = await harness.riskPort.evaluateBillingCycle({
      userId: user.userId,
      requestId: `${globalThis.e2ePrefix}_${tag}`.slice(0, 64),
      billingCycle: '2026-11',
      accounts: [
        {
          accountId: randomUUID(),
          balance: Money.fromDb('-200.0000'),
          pendingUnsettledDebits: Money.fromDb('50.0000'),
          grossProfit: Money.fromDb('5.0000'),
        },
      ],
      evaluatedAt: new Date('2026-11-28T23:59:59.000Z'),
    })
    return { user, evaluation }
  }

  async function ownerWithAccount(tag: string) {
    const user = await createCustomer(harness, { tag, mfa: true, trust: TRUST_COMPONENTS.LOW })
    const session = await login(harness, user)
    const { accountId } = await openAccount(harness, session, 'CURRENT', '300.00')
    return { user, session, accountId }
  }

  describe('S14 reports, exports and RBAC (SR-4.1, SR-4.2, SR-4.3, UC-09)', () => {
    it('S14 SR-4.2 serves all three reports as JSON to BANK_STAFF and ADMIN_AUDITOR with no-store', async () => {
      const results = await Promise.all([
        report(staff, REPORT_PATHS.financialSummary, 'json'),
        report(auditor, REPORT_PATHS.securityAudit, 'json'),
        report(auditor, REPORT_PATHS.riskExposure, 'json'),
      ])

      const bodies = results.map((res) => jsonObject(res))
      expect(results.map((res) => res.status)).toEqual([200, 200, 200])
      expect(bodies.map((body) => body['reportType'])).toEqual([
        'FINANCIAL_SUMMARY',
        'SECURITY_AUDIT',
        'RISK_EXPOSURE',
      ])
      for (const res of results) {
        expect(res.headers['cache-control']).toBe('no-store')
      }
    })

    it.each([
      ['financial-summary', REPORT_PATHS.financialSummary],
      ['security-audit', REPORT_PATHS.securityAudit],
      ['risk-exposure', REPORT_PATHS.riskExposure],
    ])(
      'S14 SR-4.2 exports %s as CSV and PDF whose X-Content-SHA256 equals the SHA-256 of the exact bytes',
      async (_name, path) => {
        const csv = await report(auditor, path, 'csv')
        const pdf = await report(auditor, path, 'pdf')

        expect(csv.status).toBe(200)
        expect(csv.headers['content-type']).toMatch(/^text\/csv; charset=utf-8/u)
        expect(csv.headers['content-disposition']).toContain('attachment; filename=')
        expect(csv.headers['x-content-sha256']).toBe(
          createHash('sha256')
            .update(csv.body as Buffer)
            .digest('hex'),
        )
        expect(pdf.status).toBe(200)
        expect(pdf.headers['content-type']).toMatch(/^application\/pdf/u)
        expect(pdf.headers['x-content-sha256']).toBe(
          createHash('sha256')
            .update(pdf.body as Buffer)
            .digest('hex'),
        )
        expect((pdf.body as Buffer).toString('latin1').startsWith('%PDF-')).toBe(true)
      },
    )

    it('S14 SR-4.2 rejects from later than to with 422 ERR_INVALID_DATE_RANGE', async () => {
      const res = await authedGet(
        harness,
        auditor,
        `/api/v1/admin/reports/financial-summary?from=${encodeURIComponent(TO)}&to=${encodeURIComponent(FROM)}`,
      )

      expectProblem(res, 422, ErrorCode.ERR_INVALID_DATE_RANGE)
    })

    it('S14 SR-4.1 refuses a customer on every report route with 403 ERR_FORBIDDEN_ROLE and one auth.forbidden_role security event each', async () => {
      const customer = await createCustomerSession(harness, {
        tag: 's14_customer',
        trust: TRUST_COMPONENTS.LOW,
      })

      const responses = await Promise.all(
        Object.values(REPORT_PATHS).map((path) => authedGet(harness, customer, path)),
      )

      for (const res of responses) {
        expectProblem(res, 403, ErrorCode.ERR_FORBIDDEN_ROLE)
      }
      await expectOutboxCount(
        harness.pool,
        {
          eventType: AUTH_OUTBOX_EVENT_TYPE.FORBIDDEN_ROLE,
          aggregateId: customer.user.userId,
          outcome: 'FAILURE',
          reasonCode: ErrorCode.ERR_FORBIDDEN_ROLE,
        },
        3,
      )
    })
  })

  describe('S14 report audit rows (DR-4, SR-4.2, UC-09)', () => {
    let reader: Session
    let generation: {
      readonly json: ReportRequest
      readonly csv: ReportRequest
      readonly pdf: ReportRequest
    }

    // Setup lives here, not in the test body: a setup failure must never read as an audit failure.
    beforeAll(async () => {
      reader = await createStaffSession(harness, Role.ADMIN_AUDITOR, 's14_audit_reader')
      const json = await generate(reader, REPORT_PATHS.financialSummary, 'json')
      const csv = await generate(reader, REPORT_PATHS.financialSummary, 'csv')
      const pdf = await generate(reader, REPORT_PATHS.securityAudit, 'pdf')
      generation = { json, csv, pdf }
    })

    it('S14 DR-4 generates one JSON view, one CSV export and one PDF export for the audit-row check (setup)', () => {
      expect([generation.json.status, generation.csv.status, generation.pdf.status]).toEqual([
        200, 200, 200,
      ])
      expect(Object.values(generation).every((entry) => entry.requestId !== '')).toBe(true)
    })

    it('S14 DR-4 audits report generation: admin.report_generated for a JSON view and admin.report_exported for CSV and PDF exports, with actor, role, request id and the export SHA-256', async () => {
      const rows = await harness.pool.query<{
        event_id: string
        event_type: string
        payload: {
          audit: Record<string, unknown>
          data: Record<string, unknown>
        }
      }>(
        `SELECT event_id::text AS event_id, event_type, payload FROM audit_schema.outbox_events
          WHERE payload->'audit'->>'actorId' = $1 AND event_type LIKE 'admin.report_%'
          ORDER BY seq_no`,
        [reader.user.userId],
      )

      expect(rows.rows).toHaveLength(3)
      const rowFor = (requestId: string) =>
        single(
          rows.rows.filter((row) => row.payload.audit['requestId'] === requestId),
          `audit row for request ${requestId}`,
        )
      const json = rowFor(generation.json.requestId)
      const csv = rowFor(generation.csv.requestId)
      const pdf = rowFor(generation.pdf.requestId)
      const expectedAudit = (action: string, requestId: string) => ({
        actorId: reader.user.userId,
        role: Role.ADMIN_AUDITOR,
        accountId: null,
        action,
        resourceType: 'admin_report',
        resourceId: null,
        amount: null,
        outcome: 'SUCCESS',
        reasonCode: null,
        requestId,
      })

      expect(json.event_type).toBe('admin.report_generated')
      expect(json.payload.audit).toMatchObject(
        expectedAudit('admin.report_generated', generation.json.requestId),
      )
      expect(json.payload.data).toEqual({
        reportType: 'FINANCIAL_SUMMARY',
        format: 'json',
        filters: { from: FROM, to: TO },
      })
      expect(csv.event_type).toBe('admin.report_exported')
      expect(csv.payload.audit).toMatchObject(
        expectedAudit('admin.report_exported', generation.csv.requestId),
      )
      expect(csv.payload.data).toEqual({
        reportType: 'FINANCIAL_SUMMARY',
        format: 'csv',
        filters: { from: FROM, to: TO },
        contentSha256: generation.csv.contentSha256,
      })
      expect(pdf.event_type).toBe('admin.report_exported')
      expect(pdf.payload.audit).toMatchObject(
        expectedAudit('admin.report_exported', generation.pdf.requestId),
      )
      expect(pdf.payload.data).toEqual({
        reportType: 'SECURITY_AUDIT',
        format: 'pdf',
        filters: { from: FROM, to: TO, amlOnly: false, pageSize: 5000, paged: false },
        contentSha256: generation.pdf.contentSha256,
      })
      expect(generation.csv.contentSha256).toMatch(/^[0-9a-f]{64}$/u)
      expect(generation.pdf.contentSha256).toMatch(/^[0-9a-f]{64}$/u)

      const eventIds = rows.rows.map((row) => row.event_id)
      await harness.drainOutbox({ eventIds })
      const audited = await auditLogsForEvents(harness.pool, eventIds)
      expect(audited.map((entry) => entry.action).toSorted()).toEqual([
        'admin.report_exported',
        'admin.report_exported',
        'admin.report_generated',
      ])
      expect(audited.every((entry) => entry.outcome === 'SUCCESS')).toBe(true)
    })
  })

  describe('S14 risk exposure: EL = PD x EAD x LGD and NRP = GP - EL (SR-2.4, SR-4.3, DR-1)', () => {
    it('S14 SR-2.4 computes EL 18.7500 and NRP -13.7500 for PD 0.10, EAD 250.0000 (200 overdrawn + 50 pending), LGD 0.75, GP 5.0000, and the report shows the same exact strings', async () => {
      const { user, evaluation } = await negativeNrpCustomer('s14_risk_exact')

      expect(evaluation.expectedLoss.toDb()).toBe('18.7500')
      expect(evaluation.netRiskAdjustedProfit.toDb()).toBe('-13.7500')
      const res = await authedGet(harness, auditor, `${REPORT_PATHS.riskExposure}&tier=MEDIUM`)
      expect(res.status).toBe(200)
      const profile = single(
        exposureProfiles(responseBody(res)).filter((row) => row.userId === user.userId),
        'fixture risk profile',
      )
      expect(profile).toMatchObject({
        exposureAtDefault: '250.0000',
        expectedLoss: '18.7500',
        netRiskAdjustedProfit: '-13.7500',
        overdraftSuspended: false,
        consecutiveNegativeCycles: 1,
      })
    })

    it('S14 SR-2.4 suspends overdraft after two adjacent negative cycles even when the account is already overdrawn: L_max becomes 0.0000, the balance stays, the profile is flagged', async () => {
      const user = await createCustomer(harness, {
        tag: 's14_suspend',
        trust: TRUST_COMPONENTS.MEDIUM,
      })
      const owner = await login(harness, user)
      const { accountId } = await openAccount(harness, owner, 'CURRENT', '100.00')
      await authedPost(harness, owner, `/api/v1/accounts/${accountId}/withdrawals`, {
        amount: '300.00',
      }).expect(201)
      expect(await readBalance(harness.pool, accountId)).toBe('-200.0000')
      const cycle = (billingCycle: string) =>
        harness.riskPort.evaluateBillingCycle({
          userId: user.userId,
          requestId: `${globalThis.e2ePrefix}_suspend_${billingCycle}`.slice(0, 64),
          billingCycle,
          accounts: [
            {
              accountId,
              balance: Money.fromDb('-200.0000'),
              pendingUnsettledDebits: Money.zero(),
              grossProfit: Money.fromDb('5.0000'),
            },
          ],
          evaluatedAt: new Date(`${billingCycle}-28T23:59:59.000Z`),
        })

      const first = await cycle('2026-11')
      const second = await cycle('2026-12')

      expect(first).toMatchObject({ consecutiveNegativeCycles: 1, overdraftSuspended: false })
      expect(second).toMatchObject({
        consecutiveNegativeCycles: 2,
        overdraftSuspended: true,
        newlySuspended: true,
      })
      expect(second.netRiskAdjustedProfit.toDb()).toBe('-10.0000')
      await harness.drainOutbox({ accountIds: [accountId] })
      const account = await harness.pool.query<{ overdraft_limit: string; balance: string }>(
        `SELECT overdraft_limit::text AS overdraft_limit, balance::text AS balance
           FROM accounts_schema.accounts WHERE account_id = $1`,
        [accountId],
      )
      expect(account.rows[0]).toEqual({ overdraft_limit: '0.0000', balance: '-200.0000' })
      const profileId = single(
        (
          await harness.pool.query<{ risk_profile_id: string }>(
            'SELECT risk_profile_id::text AS risk_profile_id FROM risk_schema.trust_profiles WHERE user_id = $1',
            [user.userId],
          )
        ).rows,
        'trust profile',
      ).risk_profile_id
      await expectOutboxCount(
        harness.pool,
        {
          eventType: RISK_OUTBOX_EVENT_TYPE.OVERDRAFT_SUSPENDED,
          aggregateId: profileId,
          outcome: 'SUCCESS',
        },
        1,
      )
      const flagged = single(
        exposureProfiles(
          responseBody(
            await authedGet(harness, auditor, `${REPORT_PATHS.riskExposure}&tier=MEDIUM`),
          ),
        ).filter((row) => row.userId === user.userId),
        'flagged profile',
      )
      expect(flagged).toMatchObject({ overdraftSuspended: true, consecutiveNegativeCycles: 2 })
      // With L_max 0 the overdrawn customer can no longer debit.
      const next = await authedPost(harness, owner, `/api/v1/accounts/${accountId}/withdrawals`, {
        amount: '0.01',
      })
      expectProblem(next, 422, ErrorCode.ERR_INSUFFICIENT_FUNDS)
      await expectLedgerConserved(harness.pool, [accountId])
    })
  })

  describe('S15 freeze and unfreeze (SR-1.5, SR-4.4, ADR 0013, ADR 0015, UC-10)', () => {
    it('S15 SR-4.4 lets the auditor freeze with step-up and If-Match: 200, ETag v+1, owner sessions revoked, account.frozen audited', async () => {
      const { session, accountId } = await ownerWithAccount('s15_freeze')
      const version = await accountVersion(harness, accountId)

      const res = await freezeAccountViaApi(harness, auditor, accountId)

      expect(res.status).toBe(200)
      expect(res.headers['etag']).toBe(`"v${version + 1}"`)
      expect(responseBody(res)).toMatchObject({
        accountId,
        previousStatus: 'ACTIVE',
        accountStatus: 'FROZEN',
        reasonCode: 'FRAUD_SUSPECTED',
        version: version + 1,
        sessionsRevoked: true,
        actorId: auditor.user.userId,
      })
      expectProblem(
        await authedGet(harness, session, '/api/v1/auth/me'),
        401,
        ErrorCode.ERR_UNAUTHORIZED_ACCESS,
      )
      const events = await expectOutboxEvent(harness.pool, {
        eventType: 'account.frozen',
        accountId,
        outcome: 'SUCCESS',
        reasonCode: 'FRAUD_SUSPECTED',
      })
      await harness.drainOutbox({ eventIds: events.map((event) => event.event_id) })
      expect(
        await auditLogsForEvents(
          harness.pool,
          events.map((event) => event.event_id),
        ),
      ).toHaveLength(1)
    })

    it('S15 SR-4.4 blocks the frozen owner at sign-in with 403 ERR_ACCOUNT_FROZEN even with valid credentials and TOTP', async () => {
      const { user, accountId } = await ownerWithAccount('s15_login_block')
      await freezeOk(harness, staff, accountId)

      const res = await harness
        .http()
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: harness.password, totpCode: await freshTotp(user) })

      expectProblem(res, 403, ErrorCode.ERR_ACCOUNT_FROZEN)
    })

    it('S15 SR-4.4 refuses money movement on a FROZEN account with 409 ERR_ACCOUNT_STATE_INVALID', async () => {
      const { session, accountId } = await ownerWithAccount('s15_state')
      await setAccountFrozen(harness, accountId)

      const withdrawal = await authedPost(
        harness,
        session,
        `/api/v1/accounts/${accountId}/withdrawals`,
        { amount: '10.00' },
      )

      expectProblem(withdrawal, 409, ErrorCode.ERR_ACCOUNT_STATE_INVALID)
      expect(await readBalance(harness.pool, accountId)).toBe('300.0000')
    })

    it('S15 ADR 0013 keeps unfreeze with BANK_STAFF: the auditor gets 403 ERR_FORBIDDEN_ROLE, staff gets 200 with ETag v+1 and account.unfrozen, and the owner can sign in again', async () => {
      const { user, accountId } = await ownerWithAccount('s15_unfreeze')
      await freezeOk(harness, staff, accountId)

      const asAuditor = await unfreezeAccountViaApi(harness, auditor, accountId)
      const frozenVersion = await accountVersion(harness, accountId)
      const asStaff = await unfreezeAccountViaApi(harness, staff, accountId)

      expectProblem(asAuditor, 403, ErrorCode.ERR_FORBIDDEN_ROLE)
      expect(asStaff.status).toBe(200)
      expect(asStaff.headers['etag']).toBe(`"v${frozenVersion + 1}"`)
      expect(responseBody(asStaff)).toMatchObject({
        previousStatus: 'FROZEN',
        accountStatus: 'ACTIVE',
        reasonCode: 'COMPLIANCE_CLEARED',
        version: frozenVersion + 1,
        actorId: staff.user.userId,
      })
      const unfrozen = single(
        await expectOutboxEvent(harness.pool, {
          eventType: 'account.unfrozen',
          accountId,
          outcome: 'SUCCESS',
          reasonCode: 'COMPLIANCE_CLEARED',
        }),
        'account.unfrozen event',
      )
      expect(JSON.stringify(unfrozen.payload)).toContain('COMP-RTM-0001')
      await login(harness, user)
    })

    it('S15 SR-4.4 enforces optimistic locking: no If-Match is 428 ERR_PRECONDITION_REQUIRED, a stale one 412 ERR_PRECONDITION_FAILED, for freeze and unfreeze alike', async () => {
      const { accountId } = await ownerWithAccount('s15_precondition')
      const before = await accountVersion(harness, accountId)

      const freezeNoMatch = await freezeAccountViaApi(harness, staff, accountId, { ifMatch: null })
      const freezeStale = await freezeAccountViaApi(harness, staff, accountId, {
        ifMatch: `"v${before - 1}"`,
      })
      expectProblem(freezeNoMatch, 428, ErrorCode.ERR_PRECONDITION_REQUIRED)
      expectProblem(freezeStale, 412, ErrorCode.ERR_PRECONDITION_FAILED)
      expect(await accountVersion(harness, accountId)).toBe(before)

      await freezeOk(harness, staff, accountId)
      const unfreezeNoMatch = await unfreezeAccountViaApi(harness, staff, accountId, {
        ifMatch: null,
      })
      const unfreezeStale = await unfreezeAccountViaApi(harness, staff, accountId, {
        ifMatch: `"v${before}"`,
      })
      expectProblem(unfreezeNoMatch, 428, ErrorCode.ERR_PRECONDITION_REQUIRED)
      expectProblem(unfreezeStale, 412, ErrorCode.ERR_PRECONDITION_FAILED)
    })

    it('S15 SR-4.4 refuses to freeze an already FROZEN account with 409 ERR_ACCOUNT_STATE_INVALID', async () => {
      const { accountId } = await ownerWithAccount('s15_twice')
      await freezeOk(harness, staff, accountId)

      const again = await freezeAccountViaApi(harness, staff, accountId)

      expectProblem(again, 409, ErrorCode.ERR_ACCOUNT_STATE_INVALID)
      const frozenEvents = await outboxEventsFor(harness.pool, {
        eventType: 'account.frozen',
        aggregateId: accountId,
      })
      expect(frozenEvents).toHaveLength(1)
      expect(stringField(responseBody(again), 'errorCode')).toBe(
        ErrorCode.ERR_ACCOUNT_STATE_INVALID,
      )
    })
  })
})
