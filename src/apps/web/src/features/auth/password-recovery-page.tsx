import { zodResolver } from '@hookform/resolvers/zod'
import {
  MAX_PASSWORD_UTF8_BYTES,
  passwordRecoveryConfirmRequestSchema,
  passwordRecoveryRequestSchema,
} from '@workspace/contracts/auth'
import {
  AlertBanner,
  Button,
  CheckCircleIcon,
  Input,
  Label,
  OtpInputGrid,
  SigmaLogo,
  SlidingTabs,
} from '@workspace/ui'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useLocation } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { APP_PATHS } from '@/config/app-paths.js'

import { AuthShell } from './auth-shell.js'
import {
  usePasswordRecoveryConfirmMutation,
  usePasswordRecoveryRequestMutation,
} from './hooks/use-auth-mutations.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type {
  PasswordRecoveryConfirmRequest,
  PasswordRecoveryRequest,
  PasswordRecoveryRequestedResponse,
} from '@workspace/contracts/auth'

type RecoveryStep = 'request' | 'set'
type SecondaryFactorMethod = 'totp' | 'backup'

const utf8Encoder = new TextEncoder()

const CONFIRM_FIELD_POINTERS: Record<string, keyof PasswordRecoveryConfirmRequest> = {
  '/resetToken': 'resetToken',
  '/newPassword': 'newPassword',
  '/totpCode': 'totpCode',
  '/backupCode': 'backupCode',
}

function extractFragmentToken(hash: string): string | null {
  const trimmed = hash.replace(/^#/u, '').trim()
  if (!trimmed) {
    return null
  }
  const params = new URLSearchParams(trimmed)
  const token = params.get('token')?.trim()
  return token && token.length > 0 ? token : null
}

export function PasswordRecoveryPage() {
  const location = useLocation()
  const requestMutation = usePasswordRecoveryRequestMutation()
  const confirmMutation = usePasswordRecoveryConfirmMutation()

  const initialFragmentToken = extractFragmentToken(
    location.hash || (typeof window === 'undefined' ? '' : window.location.hash),
  )

  const [step, setStep] = useState<RecoveryStep>(() => (initialFragmentToken ? 'set' : 'request'))
  const [requestResult, setRequestResult] = useState<PasswordRecoveryRequestedResponse | null>(null)
  const [completed, setCompleted] = useState(false)
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)

  const [showNewPassword, setShowNewPassword] = useState(false)
  const [newPasswordInput, setNewPasswordInput] = useState('')
  const [verifyMethod, setVerifyMethod] = useState<SecondaryFactorMethod>('totp')
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', ''])
  const [backupCodeInput, setBackupCodeInput] = useState('')
  const [shakeTrigger, setShakeTrigger] = useState(0)

  const requestForm = useForm<PasswordRecoveryRequest>({
    resolver: zodResolver(passwordRecoveryRequestSchema),
    defaultValues: { email: '' },
  })

  const confirmForm = useForm<PasswordRecoveryConfirmRequest>({
    resolver: zodResolver(passwordRecoveryConfirmRequestSchema),
    defaultValues: {
      resetToken: initialFragmentToken ?? '',
      newPassword: '',
      totpCode: undefined,
      backupCode: undefined,
    },
  })

  // IA §6: Strip emailed #token=<hex> fragment from address bar/history immediately after reading into memory.
  useEffect(() => {
    if (initialFragmentToken && typeof window !== 'undefined') {
      window.history.replaceState(null, '', window.location.pathname)
    }
  }, [initialFragmentToken])

  const passwordBytes = utf8Encoder.encode(newPasswordInput).length
  const hasLength = newPasswordInput.length >= 12
  const hasCase = /[a-z]/u.test(newPasswordInput) && /[A-Z]/u.test(newPasswordInput)
  const hasNumber = /\d/u.test(newPasswordInput)
  const hasSymbol = /[^A-Za-z0-9]/u.test(newPasswordInput)
  const withinByteLimit = newPasswordInput.length > 0 && passwordBytes <= MAX_PASSWORD_UTF8_BYTES

  const requiredRules = [
    { ok: hasLength, label: 'At least 12 characters' },
    {
      ok: withinByteLimit,
      label: 'Max 72 UTF-8 bytes & not one of your last 5 passwords',
    },
  ] as const

  const recommendedRules = [
    { ok: hasCase, label: 'Mixed case' },
    { ok: hasNumber, label: 'Number' },
    { ok: hasSymbol, label: 'Symbol' },
  ] as const

  const handleMethodChange = (nextMethod: SecondaryFactorMethod) => {
    setVerifyMethod(nextMethod)
    setApiProblem(null)
    if (nextMethod === 'totp') {
      setBackupCodeInput('')
      confirmForm.setValue('backupCode', undefined, { shouldValidate: false })
      confirmForm.clearErrors(['backupCode', 'totpCode'])
    } else {
      setOtpDigits(['', '', '', '', '', ''])
      confirmForm.setValue('totpCode', undefined, { shouldValidate: false })
      confirmForm.clearErrors(['totpCode', 'backupCode'])
    }
  }

  const onRequestSubmit = requestForm.handleSubmit(async (values) => {
    setApiProblem(null)
    try {
      const response = await requestMutation.mutateAsync(values)
      setRequestResult(response)
    } catch (error) {
      setApiProblem(error as ApiProblem)
    }
  })

  const onConfirmSubmit = confirmForm.handleSubmit(
    async (values) => {
      setApiProblem(null)

      const payload: PasswordRecoveryConfirmRequest =
        verifyMethod === 'totp'
          ? {
              resetToken: values.resetToken,
              newPassword: values.newPassword,
              totpCode: values.totpCode,
            }
          : {
              resetToken: values.resetToken,
              newPassword: values.newPassword,
              backupCode: values.backupCode,
            }

      try {
        await confirmMutation.mutateAsync(payload)
        setCompleted(true)
      } catch (error) {
        const problem = error as ApiProblem
        setApiProblem(problem)
        if (verifyMethod === 'totp' && problem.errorCode === 'ERR_INVALID_CREDENTIALS') {
          setShakeTrigger((count) => count + 1)
        }
        if (problem.errors) {
          let firstInvalidField: keyof PasswordRecoveryConfirmRequest | undefined
          for (const issue of problem.errors) {
            const fieldName = CONFIRM_FIELD_POINTERS[issue.pointer]
            if (fieldName) {
              confirmForm.setError(fieldName, { type: 'server', message: issue.detail })
              firstInvalidField ??= fieldName
            }
          }
          if (firstInvalidField) {
            confirmForm.setFocus(firstInvalidField)
          }
        }
      }
    },
    (fieldErrors) => {
      if (verifyMethod === 'totp' && fieldErrors.totpCode) {
        setShakeTrigger((count) => count + 1)
      }
    },
  )

  const newPasswordRegistration = confirmForm.register('newPassword')

  return (
    <AuthShell maxWidth="440px">
      <header className="flex flex-col gap-gutter-md">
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
          <h1 className="font-headline text-headline-lg text-on-surface">Recover password</h1>
          <p className="text-body-md text-on-surface-muted">
            Reset credentials and revoke prior device sessions.
          </p>
        </div>

        <SlidingTabs
          ariaLabel="Password recovery steps"
          fullWidth
          value={step}
          onChange={(nextStep) => {
            setCompleted(false)
            setApiProblem(null)
            setStep(nextStep)
          }}
          options={[
            { value: 'request', label: '1. Request Link' },
            { value: 'set', label: '2. Set New Password' },
          ]}
        />
      </header>

      <ProblemDetailsBanner problem={apiProblem} onDismiss={() => setApiProblem(null)} />

      {completed ? (
        <section className="flex flex-col gap-4">
          <AlertBanner variant="positive" title="Password updated & prior sessions revoked">
            All active sessions have been signed out immediately. Sign in using your new password
            and authenticator code.
          </AlertBanner>
          <Link
            to={APP_PATHS.login}
            className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-5 font-label text-label-lg text-on-primary transition-colors duration-tactile ease-tactile hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card"
          >
            Return to Sign In
          </Link>
        </section>
      ) : step === 'request' ? (
        <div className="flex flex-col gap-gutter-md">
          {requestResult ? (
            <AlertBanner variant="positive" title="Recovery instructions dispatched">
              <div className="flex flex-col gap-2">
                <p>{requestResult.message}</p>
                <p className="text-body-sm">
                  Reset tokens remain valid for{' '}
                  <span className="font-mono font-mono-tabular font-medium">
                    {requestResult.tokenTtlMinutes} minutes
                  </span>{' '}
                  and can only be used once.
                </p>
                <div className="pt-1">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setApiProblem(null)
                      setStep('set')
                    }}
                  >
                    Continue to Step 2
                  </Button>
                </div>
              </div>
            </AlertBanner>
          ) : null}

          <form onSubmit={onRequestSubmit} className="flex flex-col gap-gutter-md" noValidate>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="recovery-email">Email address</Label>
              <Input
                id="recovery-email"
                type="email"
                autoComplete="email"
                inputMode="email"
                placeholder="name@sigma.local"
                aria-invalid={Boolean(requestForm.formState.errors.email)}
                aria-describedby={
                  requestForm.formState.errors.email
                    ? 'recovery-email-help recovery-email-error'
                    : 'recovery-email-help'
                }
                {...requestForm.register('email')}
              />
              <span id="recovery-email-help" className="text-body-sm text-on-surface-muted">
                We will send a 15-minute single-use reset token if an eligible account exists.
              </span>
              {requestForm.formState.errors.email?.message ? (
                <p id="recovery-email-error" role="alert" className="text-body-sm text-error">
                  {requestForm.formState.errors.email.message}
                </p>
              ) : null}
            </div>

            <Button
              type="submit"
              fullWidth
              loading={requestMutation.isPending}
              loadingLabel="Sending"
            >
              Send Recovery Token
            </Button>
          </form>
        </div>
      ) : (
        <form onSubmit={onConfirmSubmit} className="flex flex-col gap-gutter-md" noValidate>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="recovery-reset-token">Reset Token</Label>
              <span className="font-label text-label-sm text-on-surface-muted">
                15-minute single-use
              </span>
            </div>
            <Input
              id="recovery-reset-token"
              type="text"
              tabular
              placeholder="Paste your 64-character reset token"
              aria-invalid={Boolean(confirmForm.formState.errors.resetToken)}
              aria-describedby={
                confirmForm.formState.errors.resetToken ? 'recovery-reset-token-error' : undefined
              }
              {...confirmForm.register('resetToken')}
            />
            {confirmForm.formState.errors.resetToken?.message ? (
              <p id="recovery-reset-token-error" role="alert" className="text-body-sm text-error">
                {confirmForm.formState.errors.resetToken.message}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="recovery-new-password">New Password</Label>
            <Input
              id="recovery-new-password"
              type={showNewPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Create a strong password"
              aria-invalid={Boolean(confirmForm.formState.errors.newPassword)}
              aria-describedby={
                confirmForm.formState.errors.newPassword ? 'recovery-new-password-error' : undefined
              }
              endAdornment={
                <button
                  type="button"
                  onClick={() => setShowNewPassword((visible) => !visible)}
                  aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                  aria-pressed={showNewPassword}
                  className="rounded-sm px-2 py-1 font-label text-label-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {showNewPassword ? 'Hide' : 'Show'}
                </button>
              }
              {...newPasswordRegistration}
              onChange={(event) => {
                setNewPasswordInput(event.target.value)
                void newPasswordRegistration.onChange(event)
              }}
            />
            {confirmForm.formState.errors.newPassword?.message ? (
              <p id="recovery-new-password-error" role="alert" className="text-body-sm text-error">
                {confirmForm.formState.errors.newPassword.message}
              </p>
            ) : null}

            <div className="flex flex-col gap-1.5 pt-1 text-body-sm text-on-surface-muted">
              <p className="font-label text-label-sm text-on-surface">Required</p>
              <ul className="flex flex-col gap-1" aria-label="Required password rules">
                {requiredRules.map((rule) => (
                  <li key={rule.label} className="flex items-center gap-1.5">
                    {rule.ok ? (
                      <CheckCircleIcon size={15} className="shrink-0 text-success" />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="inline-block h-3.5 w-3.5 shrink-0 rounded-full border border-input-border"
                      />
                    )}
                    <span className={rule.ok ? 'text-on-surface' : 'text-on-surface-muted'}>
                      {rule.label}
                    </span>
                  </li>
                ))}
              </ul>

              <p className="pt-1 font-label text-label-sm text-on-surface-muted">
                Recommended (optional)
              </p>
              <ul
                className="grid grid-cols-3 gap-x-2 gap-y-1"
                aria-label="Recommended password strength hints"
              >
                {recommendedRules.map((rule) => (
                  <li key={rule.label} className="flex items-center gap-1.5">
                    {rule.ok ? (
                      <CheckCircleIcon size={15} className="shrink-0 text-success" />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="inline-block h-3.5 w-3.5 shrink-0 rounded-full border border-input-border"
                      />
                    )}
                    <span className={rule.ok ? 'text-on-surface' : 'text-on-surface-muted'}>
                      {rule.label}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-1">
            <span className="font-label text-label-lg text-on-surface">Verify identity</span>
            <SlidingTabs
              ariaLabel="Verification method"
              fullWidth
              value={verifyMethod}
              onChange={handleMethodChange}
              options={[
                { value: 'totp', label: 'Authenticator Code (TOTP)' },
                { value: 'backup', label: 'One-Time Backup Code' },
              ]}
            />

            {verifyMethod === 'totp' ? (
              <div className="flex flex-col gap-1.5 pt-1">
                <Label htmlFor="pw-recovery-otp-1" className="text-label-sm text-on-surface-muted">
                  Authenticator code
                </Label>
                <OtpInputGrid
                  digits={otpDigits}
                  onChange={(nextDigits) => {
                    setOtpDigits(nextDigits)
                    const joined = nextDigits.join('')
                    confirmForm.setValue('totpCode', joined.length > 0 ? joined : undefined, {
                      shouldValidate: false,
                    })
                  }}
                  idPrefix="pw-recovery-otp"
                  ariaInvalid={Boolean(confirmForm.formState.errors.totpCode)}
                  ariaDescribedBy={
                    confirmForm.formState.errors.totpCode ? 'pw-recovery-totp-error' : undefined
                  }
                  shakeTrigger={shakeTrigger}
                  disabled={confirmMutation.isPending}
                />
                {confirmForm.formState.errors.totpCode?.message ? (
                  <p id="pw-recovery-totp-error" role="alert" className="text-body-sm text-error">
                    {confirmForm.formState.errors.totpCode.message}
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-col gap-1.5 pt-1">
                <Label
                  htmlFor="pw-recovery-backup-code"
                  className="text-label-sm text-on-surface-muted"
                >
                  One-time backup code
                </Label>
                <Input
                  id="pw-recovery-backup-code"
                  type="text"
                  tabular
                  maxLength={10}
                  value={backupCodeInput}
                  placeholder="A7K9M2P4Q8"
                  className="uppercase tracking-widest"
                  aria-invalid={Boolean(confirmForm.formState.errors.backupCode)}
                  aria-describedby={
                    confirmForm.formState.errors.backupCode ? 'pw-recovery-backup-error' : undefined
                  }
                  onChange={(event) => {
                    const clean = event.target.value
                      .toUpperCase()
                      .replaceAll(/[^A-Z0-9]/gu, '')
                      .slice(0, 10)
                    setBackupCodeInput(clean)
                    confirmForm.setValue('backupCode', clean.length > 0 ? clean : undefined, {
                      shouldValidate: false,
                    })
                  }}
                />
                {confirmForm.formState.errors.backupCode?.message ? (
                  <p id="pw-recovery-backup-error" role="alert" className="text-body-sm text-error">
                    {confirmForm.formState.errors.backupCode.message}
                  </p>
                ) : null}
              </div>
            )}
          </div>

          <div className="pt-1">
            <Button
              type="submit"
              fullWidth
              loading={confirmMutation.isPending}
              loadingLabel="Updating"
            >
              Update Password &amp; Sign Out Other Devices
            </Button>
          </div>
        </form>
      )}
    </AuthShell>
  )
}
