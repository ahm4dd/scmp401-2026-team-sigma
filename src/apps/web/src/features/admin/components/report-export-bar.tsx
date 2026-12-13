import {
  AnimatedCollapse,
  Button,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ShieldCheckIcon,
} from '@workspace/ui'
import { useEffect, useRef, useState } from 'react'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { useReportExport } from '@/features/admin/hooks/use-report-export.js'

import type {
  ExportFileFormat,
  ExportableReportKind,
} from '@/features/admin/hooks/use-report-export.js'

export interface ReportExportBarProps {
  readonly kind: ExportableReportKind
  readonly params?: Readonly<Record<string, string | boolean | number | undefined>>
  readonly disabled?: boolean
}

export function ReportExportBar({ kind, params, disabled = false }: ReportExportBarProps) {
  const exportMutation = useReportExport()
  const [activeFormat, setActiveFormat] = useState<ExportFileFormat | null>(null)
  const [copiedSha, setCopiedSha] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    }
  }, [])

  const handleExport = (format: ExportFileFormat) => {
    setActiveFormat(format)
    setCopiedSha(false)
    exportMutation.mutate(
      { kind, format, params },
      {
        onSettled: () => {
          setActiveFormat(null)
        },
      },
    )
  }

  const handleCopyDigest = (digest: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(digest).catch(() => {})
    }
    setCopiedSha(true)
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
    }
    timerRef.current = window.setTimeout(() => {
      setCopiedSha(false)
      timerRef.current = null
    }, 1500)
  }

  const receipt = exportMutation.data ?? null

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={disabled || exportMutation.isPending}
          loading={exportMutation.isPending && activeFormat === 'csv'}
          loadingLabel="Exporting CSV"
          onClick={() => handleExport('csv')}
        >
          <DownloadIcon size={15} />
          <span>Export CSV</span>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={disabled || exportMutation.isPending}
          loading={exportMutation.isPending && activeFormat === 'pdf'}
          loadingLabel="Exporting PDF"
          onClick={() => handleExport('pdf')}
        >
          <DownloadIcon size={15} />
          <span>Export PDF</span>
        </Button>
      </div>

      <ProblemDetailsBanner
        problem={exportMutation.error}
        onDismiss={() => exportMutation.reset()}
      />

      <AnimatedCollapse open={receipt !== null}>
        {receipt ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-success-border bg-success-bg px-4 py-3 text-success"
          >
            <div className="flex min-w-0 items-start gap-2.5">
              <ShieldCheckIcon size={18} className="mt-0.5 shrink-0" />
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="font-label text-label-sm text-success">
                  Signed {receipt.format.toUpperCase()} export verified ·{' '}
                  <span className="font-mono font-mono-tabular">{receipt.filename}</span>
                </p>
                {receipt.sha256 ? (
                  <p className="break-all font-mono font-mono-tabular text-mono-sm text-success/90">
                    X-Content-SHA256: {receipt.sha256}
                  </p>
                ) : (
                  <p className="text-body-sm text-success/90">
                    Download completed (no SHA-256 header supplied by server).
                  </p>
                )}
              </div>
            </div>

            {receipt.sha256 ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => handleCopyDigest(receipt.sha256 ?? '')}
                aria-label={copiedSha ? 'Copied SHA-256 digest' : 'Copy SHA-256 digest'}
              >
                {copiedSha ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                <span>{copiedSha ? 'Copied SHA-256' : 'Copy SHA-256'}</span>
              </Button>
            ) : null}
          </div>
        ) : null}
      </AnimatedCollapse>
    </div>
  )
}
