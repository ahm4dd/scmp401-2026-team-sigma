import { useEffect, useRef, useState } from 'react'

import { cn } from '@/lib/cn.js'

import type { ClipboardEvent, KeyboardEvent } from 'react'

const OTP_LENGTH = 6
const OTP_SLOTS = [
  { id: 'slot-1', position: 0 },
  { id: 'slot-2', position: 1 },
  { id: 'slot-3', position: 2 },
  { id: 'slot-4', position: 3 },
  { id: 'slot-5', position: 4 },
  { id: 'slot-6', position: 5 },
] as const

export interface OtpInputGridProps {
  readonly digits: readonly string[]
  readonly onChange: (digits: string[]) => void
  readonly idPrefix: string
  readonly ariaLabel?: string
  readonly shakeTrigger?: number
  readonly disabled?: boolean
  readonly className?: string
}

function normalizeDigits(digits: readonly string[]): string[] {
  return Array.from({ length: OTP_LENGTH }, (_, index) => {
    const raw = digits[index] ?? ''
    const clean = raw.replaceAll(/\D/gu, '')
    return clean.slice(0, 1)
  })
}

export function OtpInputGrid({
  digits,
  onChange,
  idPrefix,
  ariaLabel = '6-digit authenticator code',
  shakeTrigger = 0,
  disabled = false,
  className,
}: OtpInputGridProps) {
  const normalized = normalizeDigits(digits)
  const groupRef = useRef<HTMLDivElement | null>(null)
  const inputRefs = useRef<(HTMLInputElement | null)[]>([])
  const previousShakeRef = useRef(shakeTrigger)
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null)
  const [isShaking, setIsShaking] = useState(false)

  useEffect(() => {
    if (shakeTrigger > 0 && shakeTrigger !== previousShakeRef.current) {
      previousShakeRef.current = shakeTrigger
      setIsShaking(true)
    } else if (shakeTrigger === 0) {
      previousShakeRef.current = 0
    }
  }, [shakeTrigger])

  useEffect(() => {
    if (!isShaking) {
      return
    }
    const element = groupRef.current
    if (!element) {
      return
    }
    const handleNativeAnimationEnd = (event: Event) => {
      if (event.target === element) {
        setIsShaking(false)
      }
    }
    element.addEventListener('animationend', handleNativeAnimationEnd)
    return () => {
      element.removeEventListener('animationend', handleNativeAnimationEnd)
    }
  }, [isShaking])

  const handleInput = (index: number, raw: string) => {
    const clean = raw.replaceAll(/\D/gu, '')
    const next = [...normalized]

    if (clean.length > 1) {
      for (let i = 0; i < OTP_LENGTH; i += 1) {
        next[i] = clean[i] ?? next[i] ?? ''
      }
      onChange(next)
      const focusIndex = Math.min(clean.length, OTP_LENGTH - 1)
      inputRefs.current[focusIndex]?.focus()
      return
    }

    next[index] = clean.slice(0, 1)
    onChange(next)
    if (next[index] && index < OTP_LENGTH - 1) {
      inputRefs.current[index + 1]?.focus()
    }
  }

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' && !normalized[index] && index > 0) {
      event.preventDefault()
      const next = [...normalized]
      next[index - 1] = ''
      onChange(next)
      inputRefs.current[index - 1]?.focus()
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault()
      inputRefs.current[index - 1]?.focus()
    } else if (event.key === 'ArrowRight' && index < OTP_LENGTH - 1) {
      event.preventDefault()
      inputRefs.current[index + 1]?.focus()
    }
  }

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text').replaceAll(/\D/gu, '')
    if (pasted.length === 0) {
      return
    }
    event.preventDefault()
    const next = [...normalized]
    for (let i = 0; i < OTP_LENGTH; i += 1) {
      const char = pasted[i]
      if (char !== undefined) {
        next[i] = char
      }
    }
    onChange(next)
    inputRefs.current[Math.min(pasted.length, OTP_LENGTH - 1)]?.focus()
  }

  const firstEmpty = normalized.indexOf('')
  const activeRingIndex =
    focusedIndex === null ? (firstEmpty >= 0 ? firstEmpty : OTP_LENGTH - 1) : focusedIndex

  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={ariaLabel}
      data-shaking={isShaking ? 'true' : 'false'}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && isShaking) {
          setIsShaking(false)
        }
      }}
      className={cn(
        'relative grid grid-cols-6 gap-2.5',
        isShaking && 'animate-otp-shake',
        className,
      )}
    >
      {/* Single gliding active focus ring across all 6 cells (gap = 10px, 5 gaps = 50px) */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 z-10 h-12 rounded-md border-2 border-primary ring-2 ring-primary/15 transition-transform duration-[260ms] ease-tactile"
        style={{
          width: 'calc((100% - 50px) / 6)',
          transform: `translateX(calc(${activeRingIndex} * (100% + 10px)))`,
        }}
      />

      {OTP_SLOTS.map(({ id: slotId, position }) => {
        const digit = normalized[position] ?? ''
        return (
          <div key={slotId} className="relative h-12 w-full">
            <input
              ref={(element) => {
                inputRefs.current[position] = element
              }}
              id={`${idPrefix}-${position + 1}`}
              type="text"
              inputMode="numeric"
              maxLength={1}
              disabled={disabled}
              autoComplete={position === 0 ? 'one-time-code' : undefined}
              aria-label={`Digit ${position + 1}`}
              value={digit}
              onFocus={() => setFocusedIndex(position)}
              onBlur={() => setFocusedIndex((current) => (current === position ? null : current))}
              onChange={(event) => handleInput(position, event.target.value)}
              onKeyDown={(event) => handleKeyDown(position, event)}
              onPaste={handlePaste}
              className="relative z-20 h-12 w-full rounded-md border border-outline bg-transparent text-center font-mono font-mono-tabular text-mono-otp text-transparent caret-primary selection:bg-primary/15 transition-colors duration-tactile ease-tactile focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            />

            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center rounded-md bg-surface-card font-mono font-mono-tabular text-mono-otp text-on-surface"
            >
              {digit ? (
                <span key={`${slotId}-${digit}`} className="animate-otp-digit-pop">
                  {digit}
                </span>
              ) : (
                <span className="text-on-surface-muted opacity-35">·</span>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
