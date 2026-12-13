import type { SVGProps } from 'react'

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  readonly size?: number
}

function createIconProps(size: number, props: IconProps) {
  return {
    'width': size,
    'height': size,
    'viewBox': '0 0 24 24',
    'fill': 'none',
    'stroke': 'currentColor',
    'strokeWidth': 1.75,
    'strokeLinecap': 'round' as const,
    'strokeLinejoin': 'round' as const,
    'aria-hidden': true as const,
    ...props,
  }
}

export function AlertCircleIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 7.5v5" />
      <circle cx="12" cy="16" r="0.75" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function AlertTriangleIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
      <path d="M12 9v4" />
      <circle cx="12" cy="17" r="0.75" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function CheckCircleIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <circle cx="12" cy="12" r="9.5" />
      <path d="m8.5 12.25 2.4 2.4 4.8-5.1" />
    </svg>
  )
}

export function ShieldCheckIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M12 2.5 4.5 5.5v6c0 4.8 3.2 8.9 7.5 10 4.3-1.1 7.5-5.2 7.5-10v-6L12 2.5Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  )
}

export function ShieldAlertIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M12 2.5 4.5 5.5v6c0 4.8 3.2 8.9 7.5 10 4.3-1.1 7.5-5.2 7.5-10v-6L12 2.5Z" />
      <path d="M12 8.5v4" />
      <circle cx="12" cy="15.75" r="0.75" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function LockIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <rect x="4.5" y="11" width="15" height="10" rx="2" />
      <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
    </svg>
  )
}

export function UnlockIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <rect x="4.5" y="11" width="15" height="10" rx="2" />
      <path d="M8 11V7.5a4 4 0 0 1 7.4-2.1" />
    </svg>
  )
}

export function ChevronDownIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

export function CopyIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  )
}

export function CheckIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  )
}

export function MenuIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M4 7h16" />
      <path d="M4 12h16" />
      <path d="M4 17h16" />
    </svg>
  )
}

export function CloseIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  )
}

export function HomeIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5.5 9.5V20h13V9.5" />
    </svg>
  )
}

export function WalletIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="M16 12.5h5" />
      <path d="M5 6V4.5A1.5 1.5 0 0 1 6.5 3H18" />
    </svg>
  )
}

export function SwapHorizIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="m16 4 4 4-4 4" />
      <path d="M4 8h16" />
      <path d="m8 20-4-4 4-4" />
      <path d="M20 16H4" />
    </svg>
  )
}

export function ReceiptIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M5 3h14v18l-2.5-1.5L14 21l-2-1.5L10 21l-2.5-1.5L5 21V3Z" />
      <path d="M9 8h6" />
      <path d="M9 12h6" />
      <path d="M9 16h4" />
    </svg>
  )
}

export function HistoryIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 2" />
    </svg>
  )
}

export function SlidersIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M4 6h16" />
      <path d="M4 12h16" />
      <path d="M4 18h16" />
      <circle cx="9" cy="6" r="2" fill="currentColor" />
      <circle cx="15" cy="12" r="2" fill="currentColor" />
      <circle cx="10" cy="18" r="2" fill="currentColor" />
    </svg>
  )
}

export function ClockIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 7v5l3.5 2" />
    </svg>
  )
}

export function ArrowBackIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="m11 6-6 6 6 6" />
      <path d="M5 12h14" />
    </svg>
  )
}

export function PrinterIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M6 9V4h12v5" />
      <rect x="4" y="9" width="16" height="8" rx="2" />
      <path d="M7 14h10v6H7v-6Z" />
    </svg>
  )
}

export function LogoutIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5" />
      <path d="M21 12H9" />
    </svg>
  )
}

export function SearchIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

export function UserIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <circle cx="12" cy="8" r="4" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </svg>
  )
}

export function PlusIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  )
}

export function FileTextIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6" />
      <path d="M9 17h4" />
    </svg>
  )
}

export function DownloadIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 20h14" />
    </svg>
  )
}

export function RefreshIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...createIconProps(size, props)}>
      <path d="M21 12a9 9 0 0 1-15.4 6.3L3 16" />
      <path d="M3 20v-4h4" />
      <path d="M3 12a9 9 0 0 1 15.4-6.3L21 8" />
      <path d="M21 4v4h-4" />
    </svg>
  )
}
