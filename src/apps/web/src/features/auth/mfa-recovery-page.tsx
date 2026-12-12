import { zodResolver } from '@hookform/resolvers/zod'
import { mfaRecoveryRequestSchema } from '@workspace/contracts/auth'
import {
  AlertBanner,
  Button,
  CheckIcon,
  CopyIcon,
  Input,
  Label,
  QrCode,
  SigmaLogo,
  SlidingTabs,
} from '@workspace/ui'
import { useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { formatUsdAmount } from '@/lib/format-money.js'

import { AuthShell } from './auth-shell.js'
import { useMfaRecoveryMutation } from './hooks/use-auth-mutations.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type {
  MfaRecoveryMethod,
  MfaRecoveryRequest,
  MfaRecoveryResponse,
} from '@workspace/contracts/auth'

const MFA_RECOVERY_FIELD_POINTERS: Record<string, keyof MfaRecoveryRequest> = {
  '/email': 'email',
  '/backupCode': 'backupCode',
  '/staffVerificationReference': 'staffVerificationReference',
}

function extractManualSecret(provisioningUri: string): string | null {
  try {
    const parsed = new URL(provisioningUri)
    const secret = parsed.searchParams.get('secret')?.trim()
    return secret && secret.length > 0 ? secret : null
  } catch {
    return null
  }
}

function formatBase32Groups(secret: string): string {
  return secret.replaceAll(/(.{4})(?=.)/gu, '$1 ')
}

function formatUtcTimestamp(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp)
  if (Number.isNaN(parsed.getTime())) {
    return isoTimestamp
  }
  const formatted = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(parsed)
  return `${formatted} UTC`
}

export function MfaRecoveryPage() {
  const mfaRecoveryMutation = useMfaRecoveryMutation()
  const step2HeadingRef = useRef<HTMLHeadingElement | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  const [recoveryMethod, setRecoveryMethod] = useState<MfaRecoveryMethod>('BACKUP_CODE')
  const [backupCodeValue, setBackupCodeValue] = useState('')
  const [staffRefValue, setStaffRefValue] = useState('')
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [result, setResult] = useState<MfaRecoveryResponse | null>(null)
  const [copiedSecret, setCopiedSecret] = useState(false)

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    setFocus,
    clearErrors,
    formState: { errors },
  } = useForm<MfaRecoveryRequest>({
    resolver: zodResolver(mfaRecoveryRequestSchema),
    defaultValues: {
      email: '',
      recoveryMethod: 'BACKUP_CODE',
      backupCode: undefined,
      staffVerificationReference: undefined,
    },
  })

  // ADR 0014 & annotations.md §4.1: focus Step 2 heading when provisioning result mounts; clear secret on unmount.
  useEffect(() => {
    if (result) {
      step2HeadingRef.current?.focus()
    }
  }, [result])

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      setResult(null)
    },
    [],
  )

  const handleMethodChange = (nextMethod: MfaRecoveryMethod) => {
    setRecoveryMethod(nextMethod)
    setApiProblem(null)
    setValue('recoveryMethod', nextMethod, { shouldValidate: false })
    if (nextMethod === 'BACKUP_CODE') {
      setStaffRefValue('')
      setValue('staffVerificationReference', undefined, { shouldValidate: false })
    } else {
      setBackupCodeValue('')
      setValue('backupCode', undefined, { shouldValidate: false })
    }
    clearErrors(['backupCode', 'staffVerificationReference', 'recoveryMethod'])
  }

  const handleCopyText = (text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {})
    }
    setCopiedSecret(true)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedSecret(false)
      copyTimerRef.current = null
    }, 1800)
  }

  const onSubmit = handleSubmit(async (values) => {
    setApiProblem(null)

    const payload: MfaRecoveryRequest =
      values.recoveryMethod === 'BACKUP_CODE'
        ? {
            email: values.email,
            recoveryMethod: 'BACKUP_CODE',
            backupCode: values.backupCode,
          }
        : {
            email: values.email,
            recoveryMethod: 'STAFF_KYC_VERIFICATION',
            staffVerificationReference: values.staffVerificationReference,
          }

    try {
      const response = await mfaRecoveryMutation.mutateAsync(payload)
      setResult(response)
    } catch (error) {
      const problem = error as ApiProblem
      setApiProblem(problem)
      if (problem.errors) {
        let firstInvalidField: keyof MfaRecoveryRequest | undefined
        for (const issue of problem.errors) {
          const fieldName = MFA_RECOVERY_FIELD_POINTERS[issue.pointer]
          if (fieldName) {
            setError(fieldName, { type: 'server', message: issue.detail })
            firstInvalidField ??= fieldName
          }
        }
        if (firstInvalidField) {
          setFocus(firstInvalidField)
        }
      }
    }
  })

  const manualSecret = result ? extractManualSecret(result.totpProvisioningUri) : null

  return (
    <AuthShell maxWidth="480px">
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <SigmaLogo />
          <Link
            to={APP_PATHS.login}
            onClick={() => setResult(null)}
            className="rounded-sm font-label text-label-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Back to sign in
          </Link>
        </div>

        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-lg text-on-surface">MFA device recovery</h1>
          <p className="text-body-md text-on-surface-muted">
            Replace a lost or reset authenticator factor.
          </p>
        </div>
      </header>

      <AlertBanner variant="caution" title="24-Hour Security Cooldown Applies">
        Recovering your MFA factor revokes all active sessions and caps outbound transfers and
        payments at <span className="font-mono font-mono-tabular font-medium">$200.00/day</span> for
        24 hours (SR-1.4).
      </AlertBanner>

      <ProblemDetailsBanner problem={apiProblem} onDismiss={() => setApiProblem(null)} />

      {result ? (
        <section className="flex flex-col gap-4" aria-labelledby="mfa-recovery-complete-heading">
          <h2
            id="mfa-recovery-complete-heading"
            ref={step2HeadingRef}
            tabIndex={-1}
            className="font-headline text-headline-md text-on-surface focus:outline-none"
          >
            Scan your new authenticator factor
          </h2>

          <AlertBanner variant="positive" title="MFA Recovery Complete">
            <div className="flex flex-col gap-1.5">
              <p>
                All prior sessions were revoked. A 24-hour outbound cap of{' '}
                <span className="font-mono font-mono-tabular font-medium">
                  {formatUsdAmount(result.dailyOutboundCap)}
                </span>{' '}
                applies until{' '}
                <span className="font-mono font-mono-tabular font-medium">
                  {formatUtcTimestamp(result.recoveryCooldownUntil)}
                </span>
                .
              </p>
            </div>
          </AlertBanner>

          <div className="flex flex-col items-center gap-4 rounded-md border border-outline bg-surface-recessed p-4 sm:flex-row sm:items-start">
            <div className="h-36 w-36 shrink-0 rounded-md border border-outline bg-surface-card p-2">
              <QrCode value={result.totpProvisioningUri} label="New authenticator TOTP QR code" />
            </div>

            <div className="flex w-full min-w-0 flex-1 flex-col gap-2.5">
              <div className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface">
                  Manual entry setup key (Base32)
                </span>
                <code className="break-all rounded-sm border border-outline bg-surface-card p-2 font-mono font-mono-tabular text-mono-sm text-on-surface select-all">
                  {manualSecret ? formatBase32Groups(manualSecret) : result.totpProvisioningUri}
                </code>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyText(manualSecret ?? result.totpProvisioningUri)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-input-border bg-surface-card px-3 py-1.5 font-label text-label-sm text-on-surface transition-colors hover:bg-primary-tint hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {copiedSecret ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                  <span>{copiedSecret ? 'Copied' : 'Copy setup key'}</span>
                </button>
                <span role="status" aria-live="polite" className="sr-only">
                  {copiedSecret ? 'Setup key copied to clipboard' : ''}
                </span>
              </div>

              <p className="text-body-sm text-on-surface-muted">
                Scan the QR code or enter the Base32 key in your authenticator app now. For your
                security, this secret is shown once and dropped as soon as you leave this screen.
              </p>
            </div>
          </div>

          <Link
            to={APP_PATHS.login}
            onClick={() => setResult(null)}
            className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-5 font-label text-label-lg text-on-primary transition-colors duration-tactile ease-tactile hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card"
          >
            I Have Added It — Return to Sign In
          </Link>
        </section>
      ) : (
        <form onSubmit={onSubmit} className="flex flex-col gap-gutter-md" noValidate>
          <SlidingTabs
            ariaLabel="Recovery verification method"
            fullWidth
            value={recoveryMethod}
            onChange={handleMethodChange}
            options={[
              { value: 'BACKUP_CODE', label: 'Backup Code' },
              { value: 'STAFF_KYC_VERIFICATION', label: 'Staff KYC Reference' },
            ]}
          />

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mfa-recovery-email">Email address</Label>
            <Input
              id="mfa-recovery-email"
              type="email"
              autoComplete="email"
              inputMode="email"
              placeholder="name@sigma.local"
              aria-invalid={Boolean(errors.email)}
              aria-describedby={errors.email ? 'mfa-recovery-email-error' : undefined}
              {...register('email')}
            />
            {errors.email?.message ? (
              <p id="mfa-recovery-email-error" role="alert" className="text-body-sm text-error">
                {errors.email.message}
              </p>
            ) : null}
          </div>

          {recoveryMethod === 'BACKUP_CODE' ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mfa-recovery-backup">Backup Code</Label>
              <Input
                id="mfa-recovery-backup"
                type="text"
                tabular
                maxLength={10}
                value={backupCodeValue}
                placeholder="A7K9M2P4Q8"
                className="uppercase tracking-widest"
                aria-invalid={Boolean(errors.backupCode || errors.recoveryMethod)}
                aria-describedby={
                  errors.backupCode || errors.recoveryMethod
                    ? 'mfa-recovery-backup-error'
                    : undefined
                }
                onChange={(event) => {
                  const clean = event.target.value
                    .toUpperCase()
                    .replaceAll(/[^A-Z0-9]/gu, '')
                    .slice(0, 10)
                  setBackupCodeValue(clean)
                  setValue('backupCode', clean.length > 0 ? clean : undefined, {
                    shouldValidate: false,
                  })
                }}
              />
              {errors.backupCode?.message || errors.recoveryMethod?.message ? (
                <p id="mfa-recovery-backup-error" role="alert" className="text-body-sm text-error">
                  {errors.backupCode?.message ?? errors.recoveryMethod?.message}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mfa-recovery-kyc-ref">Staff KYC Reference</Label>
              <Input
                id="mfa-recovery-kyc-ref"
                type="text"
                tabular
                value={staffRefValue}
                placeholder="KYC-CLR-0123456789ABCDEF0123456789ABCDEF"
                aria-invalid={Boolean(errors.staffVerificationReference || errors.recoveryMethod)}
                aria-describedby={
                  errors.staffVerificationReference || errors.recoveryMethod
                    ? 'mfa-recovery-kyc-error'
                    : undefined
                }
                onChange={(event) => {
                  const raw = event.target.value
                  setStaffRefValue(raw)
                  const trimmed = raw.trim()
                  setValue('staffVerificationReference', trimmed.length > 0 ? trimmed : undefined, {
                    shouldValidate: false,
                  })
                }}
              />
              {errors.staffVerificationReference?.message || errors.recoveryMethod?.message ? (
                <p id="mfa-recovery-kyc-error" role="alert" className="text-body-sm text-error">
                  {errors.staffVerificationReference?.message ?? errors.recoveryMethod?.message}
                </p>
              ) : null}
            </div>
          )}

          <div className="pt-1">
            <Button
              type="submit"
              fullWidth
              loading={mfaRecoveryMutation.isPending}
              loadingLabel="Processing"
            >
              Complete MFA Recovery
            </Button>
          </div>
        </form>
      )}
    </AuthShell>
  )
}
