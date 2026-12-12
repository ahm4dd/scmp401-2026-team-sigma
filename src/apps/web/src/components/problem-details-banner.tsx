import { AlertBanner, AnimatedCollapse } from '@workspace/ui'
import { useEffect, useState } from 'react'

import type { ApiProblem } from '@/lib/api-client.js'
import type { ReactNode } from 'react'

export interface ProblemDetailsBannerProps {
  readonly problem: ApiProblem | null
  readonly onDismiss?: () => void
  readonly action?: ReactNode
  readonly className?: string
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds)
  const minutes = String(Math.floor(clamped / 60)).padStart(2, '0')
  const seconds = String(clamped % 60).padStart(2, '0')
  return `${minutes}:${seconds}`
}

function RetryCountdown({ initialSeconds }: { readonly initialSeconds: number }) {
  const [remainingSeconds, setRemainingSeconds] = useState(initialSeconds)

  useEffect(() => {
    if (remainingSeconds <= 0) {
      return
    }
    const intervalId = window.setInterval(() => {
      setRemainingSeconds((current) => (current > 0 ? current - 1 : 0))
    }, 1000)
    return () => {
      window.clearInterval(intervalId)
    }
  }, [remainingSeconds])

  return (
    <p className="text-body-sm text-error">
      {remainingSeconds > 0 ? (
        <>
          Try again in{' '}
          <span className="font-mono font-mono-tabular font-medium">
            {formatCountdown(remainingSeconds)}
          </span>
          .
        </>
      ) : (
        'Cooldown window elapsed. You may retry now.'
      )}
    </p>
  )
}

export function ProblemDetailsBanner({
  problem,
  onDismiss,
  action,
  className,
}: ProblemDetailsBannerProps) {
  const hasCountdownStatus = problem?.status === 423 || problem?.status === 429
  const retryAfterSeconds =
    hasCountdownStatus && problem.retryAfterSeconds !== undefined
      ? problem.retryAfterSeconds
      : undefined

  return (
    <AnimatedCollapse open={problem !== null} className={className}>
      {problem ? (
        <AlertBanner
          variant="danger"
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
              />
            )}

            {problem.errors && problem.errors.length > 0 ? (
              <ul className="list-disc space-y-0.5 pl-4 text-body-sm text-error">
                {problem.errors.map((issue) => (
                  <li key={`${issue.pointer}-${issue.detail}`}>{issue.detail}</li>
                ))}
              </ul>
            ) : null}

            <p className="font-mono font-mono-tabular text-mono-sm text-error/85">
              {problem.errorCode} · {problem.requestId}
            </p>

            {action ? <div className="pt-1">{action}</div> : null}
          </div>
        </AlertBanner>
      ) : null}
    </AnimatedCollapse>
  )
}
