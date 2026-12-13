import {
  AlertCircleIcon,
  AlertTriangleIcon,
  Badge,
  Button,
  CheckIcon,
  CopyIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SlidingTabs,
  SpotlightSurface,
} from '@workspace/ui'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { RollingMoney } from '@/components/rolling-money.js'
import { buildAdminAccountsPath } from '@/config/app-paths.js'
import { useRiskExposureReportQuery } from '@/features/admin/hooks/use-admin-reports.js'
import { formatUtcTimestamp } from '@/features/admin/lib/admin-format.js'
import { compareUsdAmounts, formatInterestRatePercent } from '@/lib/format-money.js'

import { ReportExportBar } from './report-export-bar.js'

import type { RiskTier } from '@/features/admin/hooks/use-admin-reports.js'

type TierFilterValue = 'ALL' | RiskTier

const TIER_FILTER_OPTIONS: readonly { readonly value: TierFilterValue; readonly label: string }[] =
  [
    { value: 'ALL', label: 'ALL' },
    { value: 'LOW', label: 'LOW' },
    { value: 'MEDIUM', label: 'MEDIUM' },
    { value: 'HIGH', label: 'HIGH' },
    { value: 'CRITICAL', label: 'CRITICAL' },
  ]

function renderTierBadge(tier: RiskTier) {
  if (tier === 'LOW') {
    return (
      <Badge variant="positive" icon={<ShieldCheckIcon size={13} />}>
        LOW
      </Badge>
    )
  }
  if (tier === 'MEDIUM') {
    return (
      <Badge variant="neutral" icon={<ShieldCheckIcon size={13} />}>
        MEDIUM
      </Badge>
    )
  }
  if (tier === 'HIGH') {
    return (
      <Badge variant="caution" icon={<AlertTriangleIcon size={13} />}>
        HIGH
      </Badge>
    )
  }
  return (
    <Badge variant="danger" icon={<AlertCircleIcon size={13} />}>
      CRITICAL
    </Badge>
  )
}

export function RiskExposurePage() {
  const [tierFilter, setTierFilter] = useState<TierFilterValue>('ALL')
  const [negativeNrpOnly, setNegativeNrpOnly] = useState(false)
  const [copiedUserId, setCopiedUserId] = useState<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const activeTier: RiskTier | undefined = tierFilter === 'ALL' ? undefined : tierFilter
  const reportQuery = useRiskExposureReportQuery({
    tier: activeTier,
    negativeNrpOnly,
  })

  const report = reportQuery.data ?? null
  const portfolio = report?.portfolio
  const cohorts = report?.cohorts ?? []
  const flaggedProfiles = report?.flaggedProfiles ?? []

  const isPortfolioNrpNegative =
    portfolio !== undefined && compareUsdAmounts(portfolio.totalNetRiskAdjustedProfit, '0.0000') < 0

  const handleResetFilters = () => {
    setTierFilter('ALL')
    setNegativeNrpOnly(false)
  }

  const handleCopyUserId = (userId: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(userId).catch(() => {})
    }
    setCopiedUserId(userId)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedUserId((current) => (current === userId ? null : current))
      copyTimerRef.current = null
    }, 1500)
  }

  return (
    <div className="mx-auto grid w-full max-w-screen-xl grid-cols-12 content-start gap-gutter-lg px-4 py-7 md:px-8">
      <div role="status" aria-live="polite" className="sr-only">
        {copiedUserId ? `Copied customer UUID ${copiedUserId}` : ''}
      </div>

      {/* Page Heading & Signed Export Controls */}
      <header className="col-span-12 flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="font-headline text-headline-lg text-on-surface">
                Risk &amp; EL / NRP Exposure
              </h1>
              {report ? (
                <Badge variant="accent" icon={<ShieldAlertIcon size={13} />}>
                  Billing Cycle · {report.billingCycle}
                </Badge>
              ) : null}
            </div>
            <p className="text-body-sm text-on-surface-muted">
              Server-computed Expected Loss (EL = PD × EAD × LGD) and Net Risk-Adjusted Profit (NRP
              = GP − EL) across Trust Tiers (SR-2.4, SR-4.3).
              {report ? ` Snapshot: ${formatUtcTimestamp(report.generatedAt)}.` : ''}
            </p>
          </div>
        </div>

        <ReportExportBar
          kind="risk-exposure"
          params={{
            tier: activeTier,
            negativeNrpOnly,
          }}
        />
      </header>

      {reportQuery.error ? (
        <div className="col-span-12">
          <ProblemDetailsBanner
            problem={reportQuery.error}
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={reportQuery.isFetching}
                loadingLabel="Retrying"
                onClick={() => {
                  void reportQuery.refetch()
                }}
              >
                Retry Report
              </Button>
            }
          />
        </div>
      ) : null}

      {/* Top 3 Quiet KPI Summary Cards with SpotlightSurface + RollingMoney */}
      <section
        aria-label="Portfolio exposure metrics"
        className="col-span-12 grid grid-cols-12 gap-gutter-lg"
      >
        {reportQuery.isPending ? (
          <>
            <div
              role="status"
              aria-live="polite"
              className="col-span-12 h-32 animate-pulse rounded-lg border border-outline bg-surface-card md:col-span-4"
            >
              <span className="sr-only">Loading risk exposure metrics</span>
            </div>
            <div className="col-span-12 h-32 animate-pulse rounded-lg border border-outline bg-surface-card md:col-span-4" />
            <div className="col-span-12 h-32 animate-pulse rounded-lg border border-outline bg-surface-card md:col-span-4" />
          </>
        ) : portfolio ? (
          <>
            <SpotlightSurface
              as="article"
              className="col-span-12 flex flex-col gap-1.5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow md:col-span-4"
            >
              <span className="font-label text-label-sm text-on-surface-muted">
                Total Exposure at Default (EAD)
              </span>
              <span className="font-headline text-headline-lg text-on-surface font-mono-tabular">
                <RollingMoney amount={portfolio.totalExposureAtDefault} />
              </span>
              <span className="text-body-sm text-on-surface-muted tabular-nums">
                Across {portfolio.totalCustomers.toLocaleString('en-US')} evaluated retail customers
              </span>
            </SpotlightSurface>

            <SpotlightSurface
              as="article"
              className="col-span-12 flex flex-col gap-1.5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow md:col-span-4"
            >
              <span className="font-label text-label-sm text-on-surface-muted">
                Total Expected Loss (EL)
              </span>
              <span className="font-headline text-headline-lg text-on-surface font-mono-tabular">
                <RollingMoney amount={portfolio.totalExpectedLoss} />
              </span>
              <span className="text-body-sm text-on-surface-muted">
                Gross Profit (GP):{' '}
                <MoneyText
                  amount={portfolio.totalGrossProfit}
                  className="font-medium text-on-surface"
                />
              </span>
            </SpotlightSurface>

            <SpotlightSurface
              as="article"
              className="col-span-12 flex flex-col gap-1.5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow md:col-span-4"
            >
              <span className="font-label text-label-sm text-on-surface-muted">
                Net Risk-Adjusted Profit (NRP)
              </span>
              <span
                className={
                  isPortfolioNrpNegative
                    ? 'font-headline text-headline-lg text-error font-mono-tabular'
                    : 'font-headline text-headline-lg text-success font-mono-tabular'
                }
              >
                <RollingMoney amount={portfolio.totalNetRiskAdjustedProfit} />
              </span>
              <span className="text-body-sm text-on-surface-muted tabular-nums">
                {portfolio.overdraftSuspendedCount.toLocaleString('en-US')} overdraft-suspended{' '}
                {portfolio.overdraftSuspendedCount === 1 ? 'profile' : 'profiles'} (L_max → $0.00)
              </span>
            </SpotlightSurface>
          </>
        ) : null}
      </section>

      {/* Filter Bar + Trust Tier Cohort Table */}
      <SpotlightSurface
        as="section"
        aria-label="Trust tier cohort exposure"
        className="col-span-12 flex flex-col gap-5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 className="font-headline text-headline-md text-on-surface">
              Trust Tier Cohort Summary
            </h2>
            <p className="text-body-sm text-on-surface-muted">
              Unsecured overdraft LGD fixed at 75.00%; PD(T) scales by Trust Tier.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <SlidingTabs<TierFilterValue>
              ariaLabel="Filter by risk tier"
              variant="pills"
              value={tierFilter}
              onChange={setTierFilter}
              options={TIER_FILTER_OPTIONS}
            />

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-outline bg-surface-recessed/60 px-3 py-1.5 font-label text-label-sm text-on-surface">
              <input
                type="checkbox"
                checked={negativeNrpOnly}
                onChange={(event) => setNegativeNrpOnly(event.target.checked)}
                className="h-4 w-4 rounded-sm border-input-border accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
              <span>Negative NRP only</span>
            </label>

            {tierFilter !== 'ALL' || negativeNrpOnly ? (
              <Button type="button" variant="ghost" size="sm" onClick={handleResetFilters}>
                Reset Filters
              </Button>
            ) : null}
          </div>
        </div>

        {cohorts.length === 0 && !reportQuery.isPending ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p className="text-body-md text-on-surface-muted">
              No Trust Tier cohorts match the active exposure filters.
            </p>
            <Button type="button" variant="secondary" size="sm" onClick={handleResetFilters}>
              Reset Filters
            </Button>
          </div>
        ) : (
          <div
            role="region"
            tabIndex={0}
            aria-label="Trust tier cohort summary table"
            className="overflow-x-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-surface-recessed text-on-surface-muted">
                  <th scope="col" className="pr-4 pb-2.5 font-label text-label-sm font-medium">
                    Trust Tier
                  </th>
                  <th
                    scope="col"
                    className="px-3 pb-2.5 text-right font-label text-label-sm font-medium"
                  >
                    Customers
                  </th>
                  <th
                    scope="col"
                    className="px-3 pb-2.5 text-right font-label text-label-sm font-medium"
                  >
                    PD(T) / LGD
                  </th>
                  <th
                    scope="col"
                    className="px-3 pb-2.5 text-right font-label text-label-sm font-medium"
                  >
                    Total EAD
                  </th>
                  <th
                    scope="col"
                    className="px-3 pb-2.5 text-right font-label text-label-sm font-medium"
                  >
                    Total EL
                  </th>
                  <th
                    scope="col"
                    className="px-3 pb-2.5 text-right font-label text-label-sm font-medium"
                  >
                    Gross Profit
                  </th>
                  <th
                    scope="col"
                    className="px-3 pb-2.5 text-right font-label text-label-sm font-medium"
                  >
                    Net NRP
                  </th>
                  <th
                    scope="col"
                    className="pb-2.5 pl-3 text-right font-label text-label-sm font-medium"
                  >
                    Negative NRP
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-recessed">
                {cohorts.map((cohort) => {
                  const cohortNrpNegative =
                    compareUsdAmounts(cohort.totalNetRiskAdjustedProfit, '0.0000') < 0
                  return (
                    <tr
                      key={cohort.riskTier}
                      className="transition-colors hover:bg-surface-recessed/50"
                    >
                      <td className="py-3.5 pr-4 whitespace-nowrap">
                        {renderTierBadge(cohort.riskTier)}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                        {cohort.customerCount.toLocaleString('en-US')}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono font-mono-tabular text-mono-sm whitespace-nowrap text-on-surface-muted">
                        {formatInterestRatePercent(cohort.probabilityOfDefault)} /{' '}
                        {formatInterestRatePercent(cohort.lossGivenDefault)}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-mono-md whitespace-nowrap text-on-surface">
                        <MoneyText amount={cohort.totalExposureAtDefault} />
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-mono-md whitespace-nowrap text-on-surface">
                        <MoneyText amount={cohort.totalExpectedLoss} />
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-mono-md whitespace-nowrap text-on-surface">
                        <MoneyText amount={cohort.totalGrossProfit} />
                      </td>
                      <td
                        className={
                          cohortNrpNegative
                            ? 'px-3 py-3.5 text-right font-mono text-mono-md font-semibold whitespace-nowrap text-error'
                            : 'px-3 py-3.5 text-right font-mono text-mono-md font-semibold whitespace-nowrap text-success'
                        }
                      >
                        <MoneyText amount={cohort.totalNetRiskAdjustedProfit} />
                      </td>
                      <td className="py-3.5 pl-3 text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                        {cohort.negativeNrpAccountCount.toLocaleString('en-US')}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </SpotlightSurface>

      {/* Flagged Profiles Table */}
      <SpotlightSurface
        as="section"
        aria-label="Flagged risk profiles"
        className="col-span-12 flex flex-col gap-5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h2 className="font-headline text-headline-md text-on-surface">
              Flagged Customer Risk Profiles
            </h2>
            <p className="text-body-sm text-on-surface-muted">
              Profiles with negative NRP or automatic overdraft suspension (2 consecutive negative
              billing cycles, SR-2.4).
            </p>
          </div>
          <Badge variant="neutral">
            {flaggedProfiles.length.toLocaleString('en-US')} flagged{' '}
            {flaggedProfiles.length === 1 ? 'profile' : 'profiles'}
          </Badge>
        </div>

        {flaggedProfiles.length === 0 && !reportQuery.isPending ? (
          <div className="py-8 text-center">
            <p className="text-body-md text-on-surface-muted">
              No flagged customer risk profiles match the selected filters.
            </p>
          </div>
        ) : (
          <div
            role="region"
            tabIndex={0}
            aria-label="Flagged customer risk profiles table"
            className="overflow-x-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-surface-recessed text-on-surface-muted">
                  <th scope="col" className="pr-4 pb-2.5 font-label text-label-sm font-medium">
                    Customer UUID
                  </th>
                  <th scope="col" className="px-3 pb-2.5 font-label text-label-sm font-medium">
                    Trust Tier &amp; Score Breakdown
                  </th>
                  <th
                    scope="col"
                    className="px-3 pb-2.5 text-right font-label text-label-sm font-medium"
                  >
                    EAD / Expected Loss
                  </th>
                  <th
                    scope="col"
                    className="px-3 pb-2.5 text-right font-label text-label-sm font-medium"
                  >
                    GP / Net NRP
                  </th>
                  <th scope="col" className="px-3 pb-2.5 font-label text-label-sm font-medium">
                    Overdraft Policy
                  </th>
                  <th
                    scope="col"
                    className="pb-2.5 pl-3 text-right font-label text-label-sm font-medium"
                  >
                    Governance
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-recessed">
                {flaggedProfiles.map((profile) => {
                  const isNrpNegative =
                    compareUsdAmounts(profile.netRiskAdjustedProfit, '0.0000') < 0
                  const isCopied = copiedUserId === profile.userId
                  return (
                    <tr
                      key={profile.riskProfileId}
                      className="transition-colors hover:bg-surface-recessed/50"
                    >
                      <td className="py-3.5 pr-4">
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-mono-tabular text-mono-sm text-on-surface">
                              {profile.userId}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopyUserId(profile.userId)}
                              aria-label={
                                isCopied
                                  ? `Copied customer UUID ${profile.userId}`
                                  : `Copy customer UUID ${profile.userId}`
                              }
                              className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                            >
                              {isCopied ? (
                                <CheckIcon size={13} className="text-success" />
                              ) : (
                                <CopyIcon size={13} />
                              )}
                            </button>
                          </div>
                          <span className="text-body-sm text-on-surface-muted">
                            Evaluated {formatUtcTimestamp(profile.evaluatedAt)}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-3.5">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-2">
                            {renderTierBadge(profile.riskTier)}
                            <span className="font-mono font-mono-tabular text-mono-sm font-medium text-on-surface">
                              T = {profile.trustScore} / 100
                            </span>
                          </div>
                          <span className="font-mono font-mono-tabular text-mono-sm text-on-surface-muted">
                            KYC {profile.kycScore} · Credit {profile.creditScore} · Tenure{' '}
                            {profile.tenureScore} · Flags −{profile.penaltyFlags}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-mono-sm whitespace-nowrap">
                        <div className="flex flex-col items-end gap-0.5">
                          <MoneyText
                            amount={profile.exposureAtDefault}
                            className="font-medium text-on-surface"
                          />
                          <span className="text-on-surface-muted">
                            EL <MoneyText amount={profile.expectedLoss} />
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-mono-sm whitespace-nowrap">
                        <div className="flex flex-col items-end gap-0.5">
                          <span className="text-on-surface-muted">
                            GP <MoneyText amount={profile.grossProfit} />
                          </span>
                          <MoneyText
                            amount={profile.netRiskAdjustedProfit}
                            className={
                              isNrpNegative
                                ? 'font-semibold text-error'
                                : 'font-semibold text-success'
                            }
                          />
                        </div>
                      </td>
                      <td className="px-3 py-3.5">
                        <div className="flex flex-col gap-1">
                          {profile.overdraftSuspended ? (
                            <Badge variant="danger" icon={<AlertCircleIcon size={13} />}>
                              Suspended · L_max $0.00
                            </Badge>
                          ) : (
                            <Badge variant="caution" icon={<AlertTriangleIcon size={13} />}>
                              Monitoring
                            </Badge>
                          )}
                          <span className="text-body-sm text-on-surface-muted tabular-nums">
                            {profile.consecutiveNegativeCycles} consecutive negative{' '}
                            {profile.consecutiveNegativeCycles === 1 ? 'cycle' : 'cycles'}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 pl-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <Link
                            to={buildAdminAccountsPath({ userId: profile.userId })}
                            className="inline-flex h-8 items-center rounded-sm border border-outline bg-surface-card px-2.5 font-label text-label-sm text-on-surface transition-colors duration-tactile ease-tactile hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          >
                            Inspect / Unlock
                          </Link>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </SpotlightSurface>
    </div>
  )
}
