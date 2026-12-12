import { zodResolver } from '@hookform/resolvers/zod'
import { mfaRecoveryRequestSchema } from '@workspace/contracts/auth'
import {
  AlertBanner,
  Button,
  CheckIcon,
  CopyIcon,
  Input,
  Label,
  SigmaLogo,
  SlidingTabs,
} from '@workspace/ui'
import { useState } from 'react'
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

export function MfaRecoveryPage() {
  const mfaRecoveryMutation = useMfaRecoveryMutation()

  const [recoveryMethod, setRecoveryMethod] = useState<MfaRecoveryMethod>('BACKUP_CODE')
  const [backupCodeValue, setBackupCodeValue] = useState('')
  const [staffRefValue, setStaffRefValue] = useState('')
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [result, setResult] = useState<MfaRecoveryResponse | null>(null)
  const [copiedUri, setCopiedUri] = useState(false)

  const {
    register,
    handleSubmit,
    setValue,
    setError,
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

  const handleCopyUri = (uri: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(uri).catch(() => {})
    }
    setCopiedUri(true)
    window.setTimeout(() => setCopiedUri(false), 1800)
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
        for (const issue of problem.errors) {
          const fieldName = MFA_RECOVERY_FIELD_POINTERS[issue.pointer]
          if (fieldName) {
            setError(fieldName, { type: 'server', message: issue.detail })
          }
        }
      }
    }
  })

  return (
    <AuthShell maxWidth="440px">
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <SigmaLogo />
          <Link
            to={APP_PATHS.login}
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
        <section className="flex flex-col gap-4">
          <AlertBanner variant="positive" title="MFA Recovery Complete">
            <div className="flex flex-col gap-1.5">
              <p>
                All prior sessions were revoked. A 24-hour outbound cap of{' '}
                <span className="font-mono font-mono-tabular font-medium">
                  {formatUsdAmount(result.dailyOutboundCap)}
                </span>{' '}
                applies until{' '}
                <span className="font-mono font-mono-tabular font-medium">
                  {result.recoveryCooldownUntil}
                </span>
                .
              </p>
            </div>
          </AlertBanner>

          <div className="flex flex-col gap-2 rounded-md border border-outline bg-surface-recessed p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-label text-label-sm text-on-surface">
                One-time authenticator provisioning URI
              </span>
              <button
                type="button"
                onClick={() => handleCopyUri(result.totpProvisioningUri)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-sm border border-outline bg-surface-card px-2.5 py-1 font-label text-label-sm text-on-surface transition-colors hover:bg-primary-tint hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {copiedUri ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                <span>{copiedUri ? 'Copied' : 'Copy URI'}</span>
              </button>
            </div>
            <code className="break-all rounded-sm border border-outline bg-surface-card p-2 font-mono font-mono-tabular text-mono-sm text-on-surface">
              {result.totpProvisioningUri}
            </code>
            <p className="text-body-sm text-on-surface-muted">
              Add this factor to your authenticator app now. For your security, it is shown once and
              never stored in your browser.
            </p>
          </div>

          <Link
            to={APP_PATHS.login}
            className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-5 font-label text-label-lg text-on-primary transition-colors duration-tactile ease-tactile hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card"
          >
            Return to Sign In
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
              {...register('email')}
            />
            {errors.email?.message ? (
              <p role="alert" className="text-body-sm text-error">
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
                placeholder="ALICE2026A"
                className="uppercase tracking-widest"
                aria-invalid={Boolean(errors.backupCode || errors.recoveryMethod)}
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
                <p role="alert" className="text-body-sm text-error">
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
                <p role="alert" className="text-body-sm text-error">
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
