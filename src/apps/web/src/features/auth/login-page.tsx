import { zodResolver } from '@hookform/resolvers/zod'
import { loginRequestSchema } from '@workspace/contracts/auth'
import { AnimatedCollapse, Button, ChevronDownIcon, Input, Label, SigmaLogo } from '@workspace/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useNavigate } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { getDefaultHomePathForRole } from '@/hooks/use-auth-session.js'
import { setMfaChallenge } from '@/lib/mfa-challenge-store.js'

import { AuthShell } from './auth-shell.js'
import { useLoginMutation } from './hooks/use-auth-mutations.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { LoginRequest } from '@workspace/contracts/auth'

const LOGIN_FIELD_POINTERS: Record<string, keyof LoginRequest> = {
  '/email': 'email',
  '/password': 'password',
  '/totpCode': 'totpCode',
}

export function LoginPage() {
  const navigate = useNavigate()
  const loginMutation = useLoginMutation()

  const [showPassword, setShowPassword] = useState(false)
  const [totpOpen, setTotpOpen] = useState(false)
  const [optionalTotp, setOptionalTotp] = useState('')
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [retryRemainingSeconds, setRetryRemainingSeconds] = useState(0)

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    setFocus,
    formState: { errors },
  } = useForm<LoginRequest>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: {
      email: '',
      password: '',
      totpCode: undefined,
    },
  })

  const handleToggleTotp = () => {
    setTotpOpen((prev) => {
      const next = !prev
      if (!next) {
        setOptionalTotp('')
        setValue('totpCode', undefined, { shouldValidate: false })
      }
      return next
    })
  }

  const onSubmit = handleSubmit(async (values) => {
    setApiProblem(null)

    const payload: LoginRequest =
      values.totpCode && values.totpCode.length > 0
        ? { email: values.email, password: values.password, totpCode: values.totpCode }
        : { email: values.email, password: values.password }

    try {
      const result = await loginMutation.mutateAsync(payload)
      if (result.mfaRequired) {
        setMfaChallenge({
          challengeToken: result.challengeToken,
          challengeExpiresAt: result.challengeExpiresAt,
          emailHint: values.email,
        })
        await navigate(APP_PATHS.mfaVerify)
        return
      }
      await navigate(getDefaultHomePathForRole(result.user.role), { replace: true })
    } catch (error) {
      const problem = error as ApiProblem
      setApiProblem(problem)

      if (problem.errors) {
        let firstInvalidField: keyof LoginRequest | undefined
        for (const issue of problem.errors) {
          const fieldName = LOGIN_FIELD_POINTERS[issue.pointer]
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

  const lockoutLink =
    apiProblem?.status === 423 ? (
      <Link
        to={APP_PATHS.locked}
        state={{
          retryAfterSeconds: apiProblem.retryAfterSeconds,
          requestId: apiProblem.requestId,
          detail: apiProblem.detail,
        }}
        className="font-label text-label-sm text-error underline underline-offset-2 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error rounded-sm"
      >
        View lockout recovery options
      </Link>
    ) : undefined

  return (
    <AuthShell maxWidth="420px">
      <header className="flex flex-col gap-3">
        <SigmaLogo />
        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-lg text-on-surface">
            Sign in to your account
          </h1>
          <p className="text-body-md text-on-surface-muted">Private client portal</p>
        </div>
      </header>

      <ProblemDetailsBanner
        problem={apiProblem}
        onDismiss={() => {
          setApiProblem(null)
          setRetryRemainingSeconds(0)
        }}
        onRetryCountdownChange={setRetryRemainingSeconds}
        action={lockoutLink}
      />

      <form onSubmit={onSubmit} className="flex flex-col gap-gutter-md" noValidate>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="login-email">Email address</Label>
          <Input
            id="login-email"
            type="email"
            autoComplete="email"
            inputMode="email"
            placeholder="name@sigma.local"
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? 'login-email-error' : undefined}
            {...register('email')}
          />
          {errors.email?.message ? (
            <p id="login-email-error" role="alert" className="text-body-sm text-error">
              {errors.email.message}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="login-password">Password</Label>
          <Input
            id="login-password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder="Enter your password"
            aria-invalid={Boolean(errors.password)}
            aria-describedby={errors.password ? 'login-password-error' : undefined}
            endAdornment={
              <button
                type="button"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                className="rounded-sm px-2 py-1 font-label text-label-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            }
            {...register('password')}
          />
          {errors.password?.message ? (
            <p id="login-password-error" role="alert" className="text-body-sm text-error">
              {errors.password.message}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col">
          <button
            type="button"
            aria-expanded={totpOpen}
            aria-controls="login-optional-totp-panel"
            onClick={handleToggleTotp}
            className="flex w-full items-center justify-between rounded-sm py-1.5 text-left text-on-surface-muted transition-colors duration-tactile ease-tactile hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span className="text-body-sm">Enter 6-digit authenticator code now (optional)</span>
            <ChevronDownIcon
              size={18}
              className={`shrink-0 transition-transform duration-200 ease-tactile ${totpOpen ? 'rotate-180' : ''}`}
            />
          </button>

          <AnimatedCollapse open={totpOpen} id="login-optional-totp-panel">
            <div className="flex flex-col gap-1.5 pt-2 pb-1">
              <Label htmlFor="login-totp" className="text-label-sm text-on-surface-muted">
                Authenticator code
              </Label>
              <Input
                id="login-totp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                tabular
                disabled={!totpOpen}
                value={optionalTotp}
                placeholder="000000"
                className="tracking-widest"
                aria-invalid={Boolean(errors.totpCode)}
                aria-describedby={errors.totpCode ? 'login-totp-error' : undefined}
                onChange={(event) => {
                  const clean = event.target.value.replaceAll(/\D/gu, '').slice(0, 6)
                  setOptionalTotp(clean)
                  setValue('totpCode', clean.length > 0 ? clean : undefined, {
                    shouldValidate: true,
                  })
                }}
              />
              {errors.totpCode?.message ? (
                <p id="login-totp-error" role="alert" className="text-body-sm text-error">
                  {errors.totpCode.message}
                </p>
              ) : null}
            </div>
          </AnimatedCollapse>
        </div>

        <div className="pt-1">
          <Button
            type="submit"
            fullWidth
            loading={loginMutation.isPending}
            loadingLabel="Verifying"
            disabled={retryRemainingSeconds > 0}
          >
            Continue
          </Button>
        </div>
      </form>

      <footer className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-t border-outline pt-3 text-on-surface-muted">
        <Link
          to={APP_PATHS.recoverPassword}
          className="rounded-sm font-body text-body-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Forgot password?
        </Link>
        <span aria-hidden="true" className="text-body-sm text-on-surface-muted/50">
          ·
        </span>
        <Link
          to={APP_PATHS.recoverMfa}
          className="rounded-sm font-body text-body-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Recover MFA device
        </Link>
        <span aria-hidden="true" className="text-body-sm text-on-surface-muted/50">
          ·
        </span>
        <Link
          to={APP_PATHS.onboarding}
          className="rounded-sm font-label text-label-sm text-primary transition-colors duration-tactile ease-tactile hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Account onboarding guide
        </Link>
      </footer>
    </AuthShell>
  )
}
