import { AlertBanner, AnimatedCollapse } from '@workspace/ui'
import { useEffect, useState } from 'react'

import type { ApiProblem } from '@/lib/api-client.js'
import type { ReactNode } from 'react'

export interface ProblemDetailsBannerProps {
  readonly problem: ApiProblem | null
  readonly variant?: 'danger' | 'caution'
  readonly onDismiss?: () => void
  readonly onRetryCountdownChange?: (remainingSeconds: number) => void
  readonly action?: ReactNode
  readonly className?: string
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds)
  const minutes = String(Math.floor(clamped / 60)).padStart(2, '0')
  const seconds = String(clamped % 60).padStart(2, '0')
  return `${minutes}:${seconds}`
}

function RetryCountdown({
  initialSeconds,
  onChange,
}: {
  readonly initialSeconds: number
  readonly onChange?: (remainingSeconds: number) => void
}) {
  const [remainingSeconds, setRemainingSeconds] = useState(() => Math.max(0, initialSeconds))

  useEffect(() => {
    onChange?.(remainingSeconds)
  }, [onChange, remainingSeconds])

  useEffect(() => {
    if (initialSeconds <= 0) {
      return
    }
    const deadlineMs = Date.now() + Math.max(0, initialSeconds) * 1000
    const intervalId = window.setInterval(() => {
      const next = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000))
      setRemainingSeconds(next)
      if (next === 0) {
        window.clearInterval(intervalId)
      }
    }, 1000)
    return () => {
      window.clearInterval(intervalId)
    }
  }, [initialSeconds])

  if (remainingSeconds === 0) {
    return (
      <p role="status" aria-live="polite" className="text-body-sm text-error">
        Cooldown window elapsed. You may retry now.
      </p>
    )
  }

  return (
    <p aria-live="off" className="text-body-sm text-error">
      Try again in{' '}
      <span className="font-mono font-mono-tabular font-medium">
        {formatCountdown(remainingSeconds)}
      </span>
      .
    </p>
  )
}

export function ProblemDetailsBanner({
  problem,
  variant = 'danger',
  onDismiss,
  onRetryCountdownChange,
  action,
  className,
}: ProblemDetailsBannerProps) {
  const hasCountdownStatus = problem?.status === 423 || problem?.status === 429
  const retryAfterSeconds =
    hasCountdownStatus && problem.retryAfterSeconds !== undefined
      ? problem.retryAfterSeconds
      : undefined
  const detailTextColor = variant === 'caution' ? 'text-caution' : 'text-error'
  const metaTextColor = variant === 'caution' ? 'text-caution/85' : 'text-error/85'

  useEffect(() => {
    if (retryAfterSeconds === undefined) {
      onRetryCountdownChange?.(0)
    }
  }, [onRetryCountdownChange, retryAfterSeconds])

  return (
    <AnimatedCollapse open={problem !== null} className={className}>
      {problem ? (
        <AlertBanner
          variant={variant}
          role="alert"
          title={problem.detail}
          onDismiss={onDismiss}
          dismissLabel="Dismiss error notice"
        >
          <div className="flex flex-col gap-1.5">
            {retryAfterSeconds === undefined ? null : (
              <RetryCountdown
                key={`${problem.requestId}-${retryAfterSeconds}`}
                initialSeconds={retryAfterSeconds}
                onChange={onRetryCountdownChange}
              />
            )}

            {problem.errors && problem.errors.length > 0 ? (
              <ul className={`list-disc space-y-0.5 pl-4 text-body-sm ${detailTextColor}`}>
                {problem.errors.map((issue) => (
                  <li key={`${issue.pointer}-${issue.detail}`}>{issue.detail}</li>
                ))}
              </ul>
            ) : null}

            <p className={`font-mono font-mono-tabular text-mono-sm ${metaTextColor}`}>
              {problem.errorCode} · {problem.requestId}
            </p>

            {action ? <div className="pt-1">{action}</div> : null}
          </div>
        </AlertBanner>
      ) : null}
    </AnimatedCollapse>
  )
}
