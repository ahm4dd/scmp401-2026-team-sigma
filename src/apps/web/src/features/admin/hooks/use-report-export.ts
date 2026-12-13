import { useMutation } from '@tanstack/react-query'
import { sha256HexSchema } from '@workspace/contracts/admin'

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
  readonly computedSha256: string | null
  readonly verified: boolean
  readonly byteSize: number
  readonly downloadedAt: string
}

const OBJECT_URL_REVOKE_DELAY_MS = 1000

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

const FORBIDDEN_FILENAME_CHARS = new Set(['<', '>', ':', '"', '|', '?', '*'])

function stripUnsafeFilenameChars(value: string): string {
  let result = ''
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 32 && code !== 127 && !FORBIDDEN_FILENAME_CHARS.has(ch)) {
      result += ch
    }
  }
  return result
}

function sanitizeFilename(
  rawFilename: string,
  kind: ExportableReportKind,
  format: ExportFileFormat,
): string {
  const fallback = `sigma-${kind}.${format}`
  const rawBasename = rawFilename.replaceAll('\\', '/').split('/').pop() ?? ''
  const basename = stripUnsafeFilenameChars(rawBasename).trim()

  if (!basename || basename === '.' || basename === '..') {
    return fallback
  }

  return basename.slice(0, 128)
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
        return sanitizeFilename(decodeURIComponent(utf8Match[1]), kind, format)
      } catch {
        // Fall through to quoted/plain filename extraction
      }
    }
    const quotedMatch = /filename="([^"]+)"/iu.exec(contentDisposition)
    if (quotedMatch?.[1]) {
      return sanitizeFilename(quotedMatch[1], kind, format)
    }
    const plainMatch = /filename=([^;\s]+)/iu.exec(contentDisposition)
    if (plainMatch?.[1]) {
      return sanitizeFilename(plainMatch[1], kind, format)
    }
  }
  return `sigma-${kind}.${format}`
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    return null
  }
  const normalizedBuffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(normalizedBuffer).set(bytes)
  const digestBuffer = await globalThis.crypto.subtle.digest('SHA-256', normalizedBuffer)
  const digestBytes = new Uint8Array(digestBuffer)
  let hex = ''
  for (const byte of digestBytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

function createIntegrityProblem(
  kind: ExportableReportKind,
  response: Response,
  detail: string,
): ApiProblem {
  const requestId = response.headers.get('X-Request-Id')?.trim() || 'req_integrity_check'
  return {
    type: 'https://bank.sigma.local/problems/ERR_INTERNAL',
    title: 'Report Integrity Verification Failed',
    status: 500,
    detail,
    instance: `/api/v1/admin/reports/${kind}`,
    errorCode: 'ERR_INTERNAL',
    requestId,
    timestamp: new Date().toISOString(),
  }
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
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()

  if (typeof URL.revokeObjectURL === 'function') {
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      window.setTimeout(() => {
        URL.revokeObjectURL(objectUrl)
      }, OBJECT_URL_REVOKE_DELAY_MS)
    } else {
      URL.revokeObjectURL(objectUrl)
    }
  }
}

/**
 * Downloads signed CSV or PDF administrative reports (`SR-4.2`, `SR-4.3`, `annotations.md` §8)
 * using cookie-backed auth (`credentials: 'include'`), verifies the payload bytes against the
 * server `X-Content-SHA256` header via Web Crypto `crypto.subtle.digest('SHA-256', bytes)`
 * before saving to disk, sanitizes the `Content-Disposition` filename, and parses RFC 9457
 * Problem Details errors on non-2xx responses (`401`/`403`/`422`).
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

      const arrayBuffer = await response.arrayBuffer()
      const bytes = new Uint8Array(arrayBuffer)
      const contentType =
        response.headers.get('Content-Type') ??
        (format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf')
      const blob = new Blob([bytes], { type: contentType })

      const filename = extractFilename(response.headers.get('Content-Disposition'), kind, format)
      const rawSha256 = response.headers.get('X-Content-SHA256')?.trim().toLowerCase() ?? ''
      const computedSha256 = await computeSha256Hex(bytes)

      let verified = false
      let sha256: string | null = null

      if (rawSha256.length > 0) {
        const parsedHeader = sha256HexSchema.safeParse(rawSha256)
        if (!parsedHeader.success) {
          throw createIntegrityProblem(
            kind,
            response,
            'Export blocked: server returned a malformed X-Content-SHA256 integrity header.',
          )
        }
        sha256 = parsedHeader.data

        if (computedSha256 === null) {
          throw createIntegrityProblem(
            kind,
            response,
            'Export blocked: browser Web Crypto SHA-256 verification is unavailable.',
          )
        }

        if (computedSha256 !== sha256) {
          throw createIntegrityProblem(
            kind,
            response,
            'Export blocked: downloaded file SHA-256 digest does not match X-Content-SHA256.',
          )
        }
        verified = true
      }

      triggerBlobDownload(blob, filename)

      return {
        kind,
        format,
        filename,
        sha256,
        computedSha256,
        verified,
        byteSize: blob.size,
        downloadedAt: new Date().toISOString(),
      }
    },
  })
}
