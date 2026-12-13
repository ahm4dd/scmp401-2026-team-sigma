import {
  AlertTriangleIcon,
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
  const displayDigest = receipt?.sha256 ?? receipt?.computedSha256 ?? null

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
            className={
              receipt.verified
                ? 'flex flex-wrap items-center justify-between gap-3 rounded-md border border-success-border bg-success-bg px-4 py-3 text-success'
                : 'flex flex-wrap items-center justify-between gap-3 rounded-md border border-caution-border bg-caution-bg px-4 py-3 text-caution'
            }
          >
            <div className="flex min-w-0 items-start gap-2.5">
              {receipt.verified ? (
                <ShieldCheckIcon size={18} className="mt-0.5 shrink-0" />
              ) : (
                <AlertTriangleIcon size={18} className="mt-0.5 shrink-0" />
              )}
              <div className="flex min-w-0 flex-col gap-0.5">
                <p
                  className={
                    receipt.verified
                      ? 'font-label text-label-sm text-success'
                      : 'font-label text-label-sm text-caution'
                  }
                >
                  {receipt.verified
                    ? `Signed ${receipt.format.toUpperCase()} export verified · `
                    : `${receipt.format.toUpperCase()} downloaded (server X-Content-SHA256 absent) · `}
                  <span className="font-mono font-mono-tabular">{receipt.filename}</span>
                </p>
                {displayDigest ? (
                  <p
                    className={
                      receipt.verified
                        ? 'break-all font-mono font-mono-tabular text-mono-sm text-success/90'
                        : 'break-all font-mono font-mono-tabular text-mono-sm text-caution/90'
                    }
                  >
                    {receipt.verified ? 'X-Content-SHA256' : 'Local SHA-256'}: {displayDigest}
                  </p>
                ) : (
                  <p className="text-body-sm text-caution/90">
                    Download completed without SHA-256 digest verification.
                  </p>
                )}
              </div>
            </div>

            {displayDigest ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => handleCopyDigest(displayDigest)}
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
