import { useMutation } from '@tanstack/react-query'

import { env } from '@/config/env.js'
import { normalizeApiBaseUrl, toApiProblem } from '@/lib/api-client.js'

import type { ApiProblem } from '@/lib/api-client.js'

export type ExportableReportKind = 'risk-exposure' | 'financial-summary' | 'security-audit'
export type ExportFileFormat = 'csv' | 'pdf'

export interface ReportExportRequest {
  readonly kind: ExportableReportKind
  readonly format: ExportFileFormat
  readonly params?: Readonly<Record<string, string | boolean | number | undefined>>
}

export interface ReportExportReceipt {
  readonly kind: ExportableReportKind
  readonly format: ExportFileFormat
  readonly filename: string
  readonly sha256: string | null
  readonly byteSize: number
  readonly downloadedAt: string
}

function resolveExportBaseUrl(): string {
  const normalized = normalizeApiBaseUrl(env.VITE_API_URL)
  if (normalized.length > 0) {
    return normalized
  }
  if (
    typeof window !== 'undefined' &&
    window.location.origin &&
    window.location.origin !== 'null'
  ) {
    return window.location.origin
  }
  return ''
}

function extractFilename(
  contentDisposition: string | null,
  kind: ExportableReportKind,
  format: ExportFileFormat,
): string {
  if (contentDisposition) {
    const utf8Match = /filename\*=UTF-8''([^;\s]+)/iu.exec(contentDisposition)
    if (utf8Match?.[1]) {
      try {
        return decodeURIComponent(utf8Match[1])
      } catch {
        // Fall through to quoted/plain filename extraction
      }
    }
    const quotedMatch = /filename="([^"]+)"/iu.exec(contentDisposition)
    if (quotedMatch?.[1]) {
      return quotedMatch[1]
    }
    const plainMatch = /filename=([^;\s]+)/iu.exec(contentDisposition)
    if (plainMatch?.[1]) {
      return plainMatch[1]
    }
  }
  return `sigma-${kind}.${format}`
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return
  }

  const objectUrl = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = filename
    anchor.rel = 'noopener'
    anchor.style.display = 'none'
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
  } finally {
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl)
    }
  }
}

/**
 * Downloads signed CSV or PDF administrative reports (`SR-4.2`) using cookie-backed auth
 * (`credentials: 'include'`), extracts `X-Content-SHA256` & `Content-Disposition` filename,
 * and parses RFC 9457 Problem Details errors on non-2xx responses (`401`/`403`/`422`).
 */
export function useReportExport() {
  return useMutation<ReportExportReceipt, ApiProblem, ReportExportRequest>({
    mutationFn: async ({ kind, format, params }) => {
      const search = new URLSearchParams()
      if (params) {
        for (const [key, value] of Object.entries(params)) {
          if (value !== undefined && value !== '') {
            search.set(key, String(value))
          }
        }
      }
      search.set('format', format)

      const baseUrl = resolveExportBaseUrl()
      const requestUrl = `${baseUrl}/api/v1/admin/reports/${kind}?${search.toString()}`

      const response = await globalThis.fetch(requestUrl, {
        method: 'GET',
        credentials: 'include',
        headers: {
          Accept:
            format === 'csv'
              ? 'text/csv, application/problem+json'
              : 'application/pdf, application/problem+json',
        },
      })

      if (!response.ok) {
        let errorPayload: unknown = null
        try {
          errorPayload = await response.json()
        } catch {
          errorPayload = null
        }
        throw toApiProblem(errorPayload, response)
      }

      const blob = await response.blob()
      const filename = extractFilename(response.headers.get('Content-Disposition'), kind, format)
      const rawSha256 = response.headers.get('X-Content-SHA256')?.trim()
      const sha256 = rawSha256 && rawSha256.length > 0 ? rawSha256 : null

      triggerBlobDownload(blob, filename)

      return {
        kind,
        format,
        filename,
        sha256,
        byteSize: blob.size,
        downloadedAt: new Date().toISOString(),
      }
    },
  })
}
