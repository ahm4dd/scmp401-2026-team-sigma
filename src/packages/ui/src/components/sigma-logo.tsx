import { cn } from '@/lib/cn.js'

export interface SigmaLogoProps {
  readonly className?: string
  readonly showWordmark?: boolean
}

export function SigmaLogo({ className, showWordmark = true }: SigmaLogoProps) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <div
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary"
        aria-hidden="true"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M12.5 3.25H4.25L8.75 8L4.25 12.75H12.5"
            stroke="#FFFFFF"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      {showWordmark ? (
        <span className="font-title text-title-md tracking-tight whitespace-nowrap text-on-surface">
          SIGMA Bank
        </span>
      ) : null}
    </div>
  )
}
