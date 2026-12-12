import {
  AlertBanner,
  Badge,
  CheckIcon,
  CopyIcon,
  Label,
  OtpInputGrid,
  ShieldCheckIcon,
  SigmaLogo,
  UserIcon,
} from '@workspace/ui'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { APP_PATHS } from '@/config/app-paths.js'

import { AuthShell } from './auth-shell.js'

const SAMPLE_SETUP_KEY = 'JBSWY3DPEHPK3PXP'

const SAMPLE_BACKUP_CODES = ['A7K9M2P4Q8', 'SIGMA84K2P', 'M9Q4T7V2N8', 'R5W3X1C6B9'] as const

export function OnboardingGuidePage() {
  const [step, setStep] = useState<1 | 2>(1)
  const [previewDigits, setPreviewDigits] = useState<string[]>(['', '', '', '', '', ''])
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    },
    [],
  )

  const handleCopyKey = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(SAMPLE_SETUP_KEY).catch(() => {})
    }
    setCopied(true)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false)
      copyTimerRef.current = null
    }, 1800)
  }

  return (
    <AuthShell maxWidth="480px">
      <header className="flex flex-col gap-gutter-md">
        <div className="flex items-center justify-between gap-2">
          <SigmaLogo />
          <Link
            to={APP_PATHS.login}
            className="rounded-sm font-label text-label-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Sign in instead
          </Link>
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Badge variant="accent">Pre-Provisioned KYC &amp; MFA</Badge>
          </div>
          <h1 className="font-headline text-headline-lg text-on-surface">
            Pre-Provisioned KYC &amp; MFA Onboarding Guide
          </h1>
          <p className="text-body-md text-on-surface-muted text-pretty">
            In Milestone 3, identity enrollment, BCrypt-12 credentials, and RFC 6238 TOTP secrets
            are provisioned by bank onboarding staff before first sign-in.
          </p>
        </div>

        <nav aria-label="Onboarding guide steps" className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => setStep(1)}
            aria-current={step === 1 ? 'step' : undefined}
            className="flex cursor-pointer items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span
              className={`inline-flex h-5 w-5 items-center justify-center rounded-full font-mono font-mono-tabular text-mono-sm transition-colors ${
                step === 1 ? 'bg-primary text-on-primary' : 'bg-primary-tint text-on-primary-tint'
              }`}
              aria-hidden="true"
            >
              {step === 2 ? <CheckIcon size={12} /> : '1'}
            </span>
            <span
              className={`font-label text-label-sm transition-colors ${
                step === 1 ? 'text-on-surface' : 'text-on-surface-muted'
              }`}
            >
              1. Identity &amp; KYC
            </span>
          </button>

          <span className="h-px flex-1 bg-outline" aria-hidden="true" />

          <button
            type="button"
            onClick={() => setStep(2)}
            aria-current={step === 2 ? 'step' : undefined}
            className="flex cursor-pointer items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span
              className={`inline-flex h-5 w-5 items-center justify-center rounded-full font-mono font-mono-tabular text-mono-sm transition-colors ${
                step === 2
                  ? 'bg-primary text-on-primary'
                  : 'border border-outline bg-surface-recessed text-on-surface-muted'
              }`}
              aria-hidden="true"
            >
              2
            </span>
            <span
              className={`font-label text-label-sm transition-colors ${
                step === 2 ? 'text-on-surface' : 'text-on-surface-muted'
              }`}
            >
              2. Authenticator &amp; Backup Codes
            </span>
          </button>
        </nav>
      </header>

      {step === 1 ? (
        <section className="flex flex-col gap-gutter-md">
          <AlertBanner variant="info" title="No self-service registration endpoint">
            SIGMA Bank provisions customer credentials and KYC Trust Profiles prior to login. Once
            signed in, eligible customers can open Current or Savings accounts via{' '}
            <code className="font-mono font-mono-tabular text-mono-sm">POST /api/v1/accounts</code>.
          </AlertBanner>

          <div className="flex flex-col gap-3 rounded-md border border-outline bg-surface-recessed p-4">
            <div className="flex items-start gap-2.5">
              <UserIcon size={18} className="mt-0.5 shrink-0 text-primary" />
              <div className="flex flex-col gap-1">
                <h2 className="font-label text-label-lg text-on-surface">
                  Provisioned Account Controls
                </h2>
                <ul className="list-disc space-y-1 pl-4 text-body-sm text-on-surface-muted">
                  <li>
                    BCrypt cost-12 password hashing (max 72 UTF-8 bytes) with 5-password history.
                  </li>
                  <li>
                    Mandatory 6-digit RFC 6238 TOTP MFA (30-second window) encrypted with
                    AES-256-GCM.
                  </li>
                  <li>
                    KYC verification required before Current Account overdraft activation (DR-3).
                  </li>
                </ul>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex h-11 flex-1 cursor-pointer items-center justify-center rounded-md bg-primary px-5 font-label text-label-lg text-on-primary transition-colors duration-tactile ease-tactile hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card"
            >
              Review Authenticator Setup
            </button>
            <Link
              to={APP_PATHS.login}
              className="inline-flex h-11 items-center justify-center rounded-md border border-outline bg-surface-card px-5 font-label text-label-lg text-on-surface transition-colors duration-tactile ease-tactile hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Go to Sign In
            </Link>
          </div>
        </section>
      ) : (
        <section className="flex flex-col gap-gutter-md">
          <div className="flex flex-col items-center gap-gutter-md rounded-md border border-outline bg-surface-recessed p-gutter-md sm:flex-row">
            <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-md border border-outline bg-surface-card p-2.5">
              <svg
                viewBox="0 0 21 21"
                className="h-full w-full"
                shapeRendering="crispEdges"
                role="img"
                aria-label="Illustrative QR Code"
              >
                <rect width="21" height="21" fill="#FFFFFF" />
                <path d="M0 0h7v7H0V0zm1 1v5h5V1H1zm1 1h3v3H2V2z" fill="#1C1917" />
                <path d="M14 0h7v7h-7V0zm1 1v5h5V1h-5zm1 1h3v3h-3V2z" fill="#1C1917" />
                <path d="M0 14h7v7H0v-7zm1 1v5h5v-5H1zm1 1h3v3H2v-3z" fill="#1C1917" />
                <path
                  d="M8 1h1v1H8V1zm2 0h2v1h-2V1zm-1 2h1v2H9V3zm2 1h2v1h-2V4zM8 6h1v1H8V6zm2 0h1v1h-1V6zm2 0h1v1h-1V6z"
                  fill="#1C1917"
                />
                <path
                  d="M1 8h1v1H1V8zm2 0h2v1H3V8zm3 0h1v2H6V8zm2 1h3v1H8V9zm4-1h2v2h-2V8zm3 0h2v1h-2V8zm3 1h2v1h-2V9z"
                  fill="#1C1917"
                />
                <path
                  d="M0 10h2v1H0v-1zm3 1h2v1H3v-1zm4-1h1v2H7v-2zm2 1h2v1H9v-1zm3 0h1v2h-1v-2zm2-1h2v1h-2v-1zm4 1h2v1h-2v-1z"
                  fill="#1C1917"
                />
                <path
                  d="M8 14h1v2H8v-2zm2 1h2v1h-2v-1zm3-1h2v2h-2v-2zm3 0h1v1h-1v-1zm2 1h2v2h-2v-2z"
                  fill="#1C1917"
                />
                <path
                  d="M9 17h1v2H9v-2zm2 0h1v1h-1v-1zm2 1h2v2h-2v-2zm3-1h1v3h-1v-3zm2 2h2v1h-2v-1z"
                  fill="#1C1917"
                />
              </svg>
            </div>

            <div className="flex w-full min-w-0 flex-1 flex-col gap-2.5">
              <div className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-on-surface-muted">
                  Example RFC 6238 Base32 key format
                </span>
                <code className="block w-fit rounded-sm border border-outline bg-surface-card px-2.5 py-1.5 font-mono font-mono-tabular text-mono-md text-on-surface select-all">
                  {SAMPLE_SETUP_KEY}
                </code>
              </div>

              <div>
                <button
                  type="button"
                  onClick={handleCopyKey}
                  className={`inline-flex min-h-[32px] min-w-[96px] cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-input-border px-3 py-1 font-label text-label-sm transition-colors duration-tactile ease-tactile focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                    copied
                      ? 'bg-primary-tint text-primary'
                      : 'bg-surface-card text-on-surface hover:bg-primary-tint hover:text-primary'
                  }`}
                >
                  {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                  <span>{copied ? 'Copied' : 'Copy key'}</span>
                </button>
                <span role="status" aria-live="polite" className="sr-only">
                  {copied ? 'Example setup key copied to clipboard' : ''}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="onboarding-otp-1">6-digit authenticator format preview</Label>
            <OtpInputGrid
              digits={previewDigits}
              onChange={setPreviewDigits}
              idPrefix="onboarding-otp"
              ariaLabel="Sample 6-digit authenticator code preview"
            />
          </div>

          <div className="flex flex-col gap-2 rounded-md border border-outline bg-surface-recessed p-3.5">
            <span className="font-label text-label-sm text-on-surface">
              Single-use backup code format (10 uppercase alphanumeric characters)
            </span>
            <div className="grid grid-cols-2 gap-2">
              {SAMPLE_BACKUP_CODES.map((code) => (
                <code
                  key={code}
                  className="rounded-sm border border-outline bg-surface-card px-2.5 py-1 text-center font-mono font-mono-tabular text-mono-sm text-on-surface"
                >
                  {code}
                </code>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 text-on-surface-muted">
            <ShieldCheckIcon size={18} className="shrink-0 text-primary" />
            <span className="text-body-sm">
              BCrypt-12 credentials, AES-256-GCM MFA secrets, and single-use HMAC backup codes.
            </span>
          </div>

          <Link
            to={APP_PATHS.login}
            className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-5 font-label text-label-lg text-on-primary transition-colors duration-tactile ease-tactile hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card"
          >
            Proceed to Sign In
          </Link>
        </section>
      )}
    </AuthShell>
  )
}
