import { accountNumberSchema, uuidV4Schema } from '@workspace/contracts/common'
import {
  AlertCircleIcon,
  AnimatedCollapse,
  Badge,
  Button,
  CheckCircleIcon,
  Input,
  Label,
  LockIcon,
  RefreshIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SlidingTabs,
  SpotlightSurface,
  UnlockIcon,
  cn,
} from '@workspace/ui'
import { useState } from 'react'
import { useSearchParams } from 'react-router'

import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { RoleGate } from '@/components/role-gate.js'
import {
  useAdminAccountsSearchQuery,
  useLookupAccountQuery,
} from '@/features/admin/hooks/use-admin-governance.js'
import { ROLES } from '@/lib/rbac.js'

import { EarlyUnlockPanel } from './early-unlock-panel.js'
import { FreezeAccountDialog } from './freeze-account-dialog.js'
import { StaffKycReferencePanel } from './staff-kyc-reference-panel.js'
import { StaffOpenAccountPanel } from './staff-open-account-panel.js'
import { UnfreezeAccountDialog } from './unfreeze-account-dialog.js'

import type {
  AccountResponse,
  AccountTransitionResult,
} from '@/features/admin/hooks/use-admin-governance.js'
import type { FormEvent } from 'react'

type LookupMode = 'ACCOUNT_UUID' | 'ACCOUNT_NUMBER' | 'USER_UUID'

const LOOKUP_MODE_OPTIONS: readonly { readonly value: LookupMode; readonly label: string }[] = [
  { value: 'ACCOUNT_UUID', label: 'Account UUID' },
  { value: 'ACCOUNT_NUMBER', label: 'Account Number' },
  { value: 'USER_UUID', label: 'Owner User UUID' },
]

const DEMO_ACCOUNT_CHIPS = [
  {
    label: 'Alice · SIGMA-000001',
    accountId: '550e8400-e29b-41d4-a716-446655440000',
  },
  {
    label: 'Bob · SIGMA-000002',
    accountId: '660e8400-e29b-41d4-a716-446655440001',
  },
] as const

function renderAccountStatusBadge(status: AccountResponse['accountStatus']) {
  if (status === 'ACTIVE') {
    return (
      <Badge variant="positive" icon={<CheckCircleIcon size={13} />}>
        ACTIVE
      </Badge>
    )
  }
  if (status === 'FROZEN') {
    return (
      <Badge variant="danger" icon={<LockIcon size={13} />}>
        FROZEN
      </Badge>
    )
  }
  return (
    <Badge variant="neutral" icon={<AlertCircleIcon size={13} />}>
      CLOSED
    </Badge>
  )
}

export function AccountGovernancePage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const urlAccountId = searchParams.get('accountId')?.trim() ?? ''
  const urlAccountNumber = searchParams.get('accountNumber')?.trim() ?? ''
  const urlUserId = searchParams.get('userId')?.trim() ?? ''
  const urlSignature = `${urlAccountId}|${urlAccountNumber}|${urlUserId}`

  const [syncedUrlSignature, setSyncedUrlSignature] = useState(urlSignature)
  const [lookupMode, setLookupMode] = useState<LookupMode>(() =>
    urlAccountId
      ? 'ACCOUNT_UUID'
      : urlAccountNumber
        ? 'ACCOUNT_NUMBER'
        : urlUserId
          ? 'USER_UUID'
          : 'ACCOUNT_UUID',
  )
  const [queryInput, setQueryInput] = useState(() => urlAccountId || urlAccountNumber || urlUserId)
  const [lookupValidationError, setLookupValidationError] = useState<string | null>(null)
  const [selectedAccountId, setSelectedAccountId] = useState(urlAccountId)
  const [exactSearch, setExactSearch] = useState<{
    readonly accountNumber?: string
    readonly userId?: string
  }>(() =>
    urlAccountId
      ? {}
      : urlAccountNumber
        ? { accountNumber: urlAccountNumber }
        : urlUserId
          ? { userId: urlUserId }
          : {},
  )

  const [freezeDialogOpen, setFreezeDialogOpen] = useState(false)
  const [unfreezeDialogOpen, setUnfreezeDialogOpen] = useState(false)
  const [lastTransition, setLastTransition] = useState<AccountTransitionResult | null>(null)

  // Keep lookup state synchronized when navigating via URL query params or Back/Forward.
  if (syncedUrlSignature !== urlSignature) {
    setSyncedUrlSignature(urlSignature)
    setLookupValidationError(null)
    if (urlAccountId) {
      setLookupMode('ACCOUNT_UUID')
      setQueryInput(urlAccountId)
      setSelectedAccountId(urlAccountId)
      setExactSearch({})
    } else if (urlAccountNumber) {
      setLookupMode('ACCOUNT_NUMBER')
      setQueryInput(urlAccountNumber)
      setSelectedAccountId('')
      setExactSearch({ accountNumber: urlAccountNumber })
    } else if (urlUserId) {
      setLookupMode('USER_UUID')
      setQueryInput(urlUserId)
      setSelectedAccountId('')
      setExactSearch({ userId: urlUserId })
    }
  }

  const exactSearchQuery = useAdminAccountsSearchQuery(exactSearch)
  const matchedAccounts = exactSearchQuery.data?.data ?? []
  const effectiveAccountId =
    selectedAccountId || (matchedAccounts.length === 1 ? (matchedAccounts[0]?.accountId ?? '') : '')
  const accountLookupQuery = useLookupAccountQuery(effectiveAccountId)

  const handleLookupSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = queryInput.trim()
    if (!trimmed) {
      setLookupValidationError('Enter an exact identifier before searching.')
      return
    }

    if (lookupMode === 'ACCOUNT_UUID') {
      if (!uuidV4Schema.safeParse(trimmed).success) {
        setLookupValidationError('Enter a valid Account UUID v4.')
        return
      }
      setLookupValidationError(null)
      setLastTransition(null)
      setExactSearch({})
      setSelectedAccountId(trimmed)
      setSearchParams({ accountId: trimmed }, { replace: true })
      return
    }

    if (lookupMode === 'ACCOUNT_NUMBER') {
      const normalizedNumber = trimmed.toUpperCase()
      if (!accountNumberSchema.safeParse(normalizedNumber).success) {
        setLookupValidationError('Enter a valid account number (e.g., SIGMA-000001).')
        return
      }
      setLookupValidationError(null)
      setLastTransition(null)
      setQueryInput(normalizedNumber)
      setSelectedAccountId('')
      setExactSearch({ accountNumber: normalizedNumber })
      setSearchParams({ accountNumber: normalizedNumber }, { replace: true })
      return
    }

    if (!uuidV4Schema.safeParse(trimmed).success) {
      setLookupValidationError('Enter a valid Owner User UUID v4.')
      return
    }
    setLookupValidationError(null)
    setLastTransition(null)
    setSelectedAccountId('')
    setExactSearch({ userId: trimmed })
    setSearchParams({ userId: trimmed }, { replace: true })
  }

  const handleSelectQuickAccount = (accountId: string) => {
    setLookupMode('ACCOUNT_UUID')
    setQueryInput(accountId)
    setLookupValidationError(null)
    setExactSearch({})
    setLastTransition(null)
    setSelectedAccountId(accountId)
    setSearchParams({ accountId }, { replace: true })
  }

  const handleReloadAccount = async () => {
    const result = await accountLookupQuery.refetch({ throwOnError: true })
    if (result.error) {
      throw result.error
    }
  }

  const inspected = accountLookupQuery.data ?? null
  const inspectedAccount = inspected?.account ?? null
  const currentEtag = inspected?.etag ?? ''

  return (
    <div className="mx-auto flex w-full max-w-screen-xl flex-col gap-6 px-4 py-7 md:px-8">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-headline text-headline-lg text-on-surface">
            Account Governance &amp; Containment
          </h1>
          <Badge variant="accent" icon={<ShieldCheckIcon size={13} />}>
            ETag Optimistic Locking · ADR 0013
          </Badge>
        </div>
        <p className="text-body-sm text-on-surface-muted">
          Inspect live account state with strong ETag verification, execute step-up MFA freezes,
          early lockout unlocks, or KYC MFA recovery references, and enforce BANK_STAFF-only
          unfreeze and staff-assisted account opening.
        </p>

        {/* Page-level ADR 0013 Separation of Duties Boundary Banner for ADMIN_AUDITOR (IA §5.3, §6) */}
        <RoleGate
          allowed={[ROLES.BANK_STAFF]}
          fallback={
            <div
              role="status"
              className="mt-1 inline-flex w-fit items-center gap-2 rounded-md border border-caution-border bg-caution-bg px-3.5 py-2 text-body-sm text-caution"
            >
              <ShieldAlertIcon size={16} className="shrink-0" />
              <span>
                <strong className="font-medium">ADR 0013 separation of duties:</strong> As{' '}
                <code className="font-mono">ADMIN_AUDITOR</code>, you may inspect accounts, freeze
                active accounts, unlock locked users, and issue KYC recovery references. Account
                Unfreeze and Staff-Assisted Account Opening require{' '}
                <code className="font-mono">BANK_STAFF</code> compliance clearance.
              </span>
            </div>
          }
        >
          {null}
        </RoleGate>
      </header>

      {/* Account Lookup Card */}
      <SpotlightSurface
        as="section"
        aria-label="Account lookup"
        className="flex flex-col gap-4 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SlidingTabs<LookupMode>
            ariaLabel="Account lookup method"
            variant="compact-segmented"
            value={lookupMode}
            onChange={(nextMode) => {
              setLookupMode(nextMode)
              setQueryInput('')
              setLookupValidationError(null)
            }}
            options={LOOKUP_MODE_OPTIONS}
          />

          <div className="flex flex-wrap items-center gap-2">
            <span className="font-label text-label-sm text-on-surface-muted">Quick select:</span>
            {DEMO_ACCOUNT_CHIPS.map((chip) => (
              <button
                key={chip.accountId}
                type="button"
                onClick={() => handleSelectQuickAccount(chip.accountId)}
                className="cursor-pointer rounded-full border border-outline bg-surface-recessed px-3 py-1 font-mono font-mono-tabular text-mono-sm text-on-surface transition-colors hover:border-primary/40 hover:bg-primary-tint hover:text-on-primary-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleLookupSubmit} className="flex flex-wrap items-end gap-3" noValidate>
          <div className="flex min-w-[260px] flex-1 flex-col gap-1.5">
            <Label htmlFor="governance-lookup-input">
              {lookupMode === 'ACCOUNT_UUID'
                ? 'Account UUID'
                : lookupMode === 'ACCOUNT_NUMBER'
                  ? 'Exact Account Number'
                  : 'Owner User UUID'}
            </Label>
            <Input
              id="governance-lookup-input"
              type="text"
              value={queryInput}
              aria-invalid={Boolean(lookupValidationError)}
              aria-describedby={lookupValidationError ? 'governance-lookup-error' : undefined}
              onChange={(event) => {
                setQueryInput(event.target.value)
                setLookupValidationError(null)
              }}
              placeholder={
                lookupMode === 'ACCOUNT_UUID'
                  ? '550e8400-e29b-41d4-a716-446655440000'
                  : lookupMode === 'ACCOUNT_NUMBER'
                    ? 'SIGMA-000001'
                    : '11111111-1111-4111-8111-111111111111'
              }
              className="font-mono font-mono-tabular text-mono-md"
            />
          </div>
          <Button
            type="submit"
            variant="primary"
            loading={accountLookupQuery.isFetching || exactSearchQuery.isFetching}
            loadingLabel="Searching"
          >
            <SearchIcon size={16} />
            <span>Lookup Account</span>
          </Button>
        </form>

        {lookupValidationError ? (
          <p id="governance-lookup-error" role="alert" className="text-body-sm text-error">
            {lookupValidationError}
          </p>
        ) : null}

        {exactSearchQuery.error ? <ProblemDetailsBanner problem={exactSearchQuery.error} /> : null}
        {accountLookupQuery.error ? (
          <ProblemDetailsBanner problem={accountLookupQuery.error} />
        ) : null}

        {/* Exact-Match Search Results List (when searching by Account Number or User UUID) */}
        {exactSearchQuery.data ? (
          matchedAccounts.length === 0 ? (
            <p className="text-body-sm text-on-surface-muted">
              No customer accounts matched that exact identifier.
            </p>
          ) : (
            <div className="flex flex-col gap-2 border-t border-outline pt-3">
              <span className="font-label text-label-sm text-on-surface-muted">
                Matched Accounts ({matchedAccounts.length})
              </span>
              <div className="flex flex-wrap gap-2">
                {matchedAccounts.map((match) => {
                  const isActiveMatch = match.accountId === effectiveAccountId
                  return (
                    <button
                      key={match.accountId}
                      type="button"
                      aria-pressed={isActiveMatch}
                      onClick={() => {
                        setSelectedAccountId(match.accountId)
                        setSearchParams({ accountId: match.accountId }, { replace: true })
                      }}
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 font-mono font-mono-tabular text-mono-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                        isActiveMatch
                          ? 'border-primary bg-primary-tint text-on-primary-tint'
                          : 'border-outline bg-surface-recessed text-on-surface hover:border-primary/40 hover:bg-primary-tint',
                      )}
                    >
                      <span>{match.accountNumber}</span>
                      <span className="text-on-surface-muted">· {match.accountType}</span>
                      <span className="text-on-surface-muted">· {match.accountStatus}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )
        ) : null}
      </SpotlightSurface>

      {/* Last State Transition Confirmation */}
      <AnimatedCollapse open={lastTransition !== null}>
        {lastTransition ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-success-border bg-success-bg px-4 py-3 text-success"
          >
            <div className="flex items-start gap-2.5">
              <CheckCircleIcon size={18} className="mt-0.5 shrink-0" />
              <div className="flex flex-col gap-0.5">
                <p className="font-label text-label-sm text-success">
                  Account {lastTransition.transition.accountNumber} transitioned{' '}
                  {lastTransition.transition.previousStatus} →{' '}
                  {lastTransition.transition.accountStatus}{' '}
                  {lastTransition.transition.accountStatus === 'FROZEN'
                    ? '(Owner sessions revoked · login frozen per ADR 0015)'
                    : '(Owner sessions revoked · login restored when zero accounts remain frozen)'}
                </p>
                <p className="font-mono font-mono-tabular text-mono-sm text-success/90">
                  ETag: {lastTransition.etag} · Reason: {lastTransition.transition.reasonCode}
                </p>
              </div>
            </div>
          </div>
        ) : null}
      </AnimatedCollapse>

      {/* Inspected Account Details & Freeze/Unfreeze Governance Controls */}
      {inspectedAccount ? (
        <SpotlightSurface
          as="section"
          aria-label="Inspected account details"
          className="flex flex-col gap-5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-outline pb-4">
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="font-headline text-headline-md text-on-surface font-mono-tabular">
                  {inspectedAccount.accountNumber}
                </h2>
                <Badge variant="neutral">{inspectedAccount.accountType}</Badge>
                {renderAccountStatusBadge(inspectedAccount.accountStatus)}
                <Badge variant="accent">Tier · {inspectedAccount.trustTier}</Badge>
              </div>
              <p className="font-mono font-mono-tabular text-mono-sm text-on-surface-muted">
                Account ID: {inspectedAccount.accountId} · Owner: {inspectedAccount.userId}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-sm border border-outline bg-surface-recessed px-2.5 py-1 font-mono font-mono-tabular text-mono-sm text-on-surface">
                ETag: {currentEtag}
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={accountLookupQuery.isFetching}
                loadingLabel="Refreshing"
                onClick={() => {
                  void accountLookupQuery.refetch()
                }}
              >
                <RefreshIcon size={14} />
                <span>Refresh ETag</span>
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1 rounded-md border border-outline bg-surface-recessed/50 p-4">
              <span className="font-label text-label-sm text-on-surface-muted">Posted Balance</span>
              <MoneyText
                amount={inspectedAccount.balance}
                className="font-headline text-headline-md text-on-surface"
              />
            </div>
            <div className="flex flex-col gap-1 rounded-md border border-outline bg-surface-recessed/50 p-4">
              <span className="font-label text-label-sm text-on-surface-muted">
                Available Balance
              </span>
              <MoneyText
                amount={inspectedAccount.availableBalance}
                className="font-headline text-headline-md text-on-surface"
              />
            </div>
            <div className="flex flex-col gap-1 rounded-md border border-outline bg-surface-recessed/50 p-4">
              <span className="font-label text-label-sm text-on-surface-muted">
                Overdraft Limit (L_max)
              </span>
              <MoneyText
                amount={inspectedAccount.overdraftLimit}
                className="font-headline text-headline-md text-on-surface"
              />
            </div>
          </div>

          {/* ADR 0013 Governance Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-outline pt-4">
            <span className="text-body-sm text-on-surface-muted">
              Optimistic concurrency enforced via <code className="font-mono">If-Match</code>.
            </span>

            <div className="flex flex-wrap items-center gap-3">
              {inspectedAccount.accountStatus === 'ACTIVE' ? (
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  onClick={() => setFreezeDialogOpen(true)}
                >
                  <LockIcon size={15} />
                  <span>Freeze Account</span>
                </Button>
              ) : null}

              {inspectedAccount.accountStatus === 'FROZEN' ? (
                <RoleGate
                  allowed={[ROLES.BANK_STAFF]}
                  fallback={
                    <div
                      role="status"
                      className="inline-flex items-center gap-2 rounded-full border border-caution-border bg-caution-bg px-3.5 py-1.5 font-label text-label-sm text-caution"
                    >
                      <ShieldAlertIcon size={15} />
                      <span>ADR 0013: Unfreeze requires BANK_STAFF compliance clearance</span>
                    </div>
                  }
                >
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => setUnfreezeDialogOpen(true)}
                  >
                    <UnlockIcon size={15} />
                    <span>Unfreeze Account</span>
                  </Button>
                </RoleGate>
              ) : null}

              {inspectedAccount.accountStatus === 'CLOSED' ? (
                <Badge variant="neutral">Closed account — no state transitions permitted</Badge>
              ) : null}
            </div>
          </div>
        </SpotlightSurface>
      ) : null}

      {/* Early User Unlock Panel (BANK_STAFF & ADMIN_AUDITOR) */}
      <EarlyUnlockPanel initialUserId={urlUserId || inspectedAccount?.userId} />

      {/* Staff KYC MFA Recovery Reference Panel (BANK_STAFF & ADMIN_AUDITOR, ADR 0013 #125) */}
      <StaffKycReferencePanel initialUserId={urlUserId || inspectedAccount?.userId} />

      {/* Staff-Assisted Account Opening Panel (BANK_STAFF ONLY via RoleGate, IA §6 / ADR 0013) */}
      <RoleGate allowed={[ROLES.BANK_STAFF]}>
        <StaffOpenAccountPanel
          initialUserId={urlUserId || inspectedAccount?.userId}
          onAccountCreated={(created) => handleSelectQuickAccount(created.accountId)}
        />
      </RoleGate>

      {/* Freeze Dialog (BANK_STAFF & ADMIN_AUDITOR) */}
      <FreezeAccountDialog
        open={freezeDialogOpen}
        account={inspectedAccount}
        etag={currentEtag}
        isReloading={accountLookupQuery.isFetching}
        onReloadAccount={handleReloadAccount}
        onClose={() => setFreezeDialogOpen(false)}
        onSuccess={(result) => setLastTransition(result)}
      />

      {/* Unfreeze Dialog (BANK_STAFF ONLY via RoleGate) */}
      <RoleGate allowed={[ROLES.BANK_STAFF]}>
        <UnfreezeAccountDialog
          open={unfreezeDialogOpen}
          account={inspectedAccount}
          etag={currentEtag}
          isReloading={accountLookupQuery.isFetching}
          onReloadAccount={handleReloadAccount}
          onClose={() => setUnfreezeDialogOpen(false)}
          onSuccess={(result) => setLastTransition(result)}
        />
      </RoleGate>
    </div>
  )
}
