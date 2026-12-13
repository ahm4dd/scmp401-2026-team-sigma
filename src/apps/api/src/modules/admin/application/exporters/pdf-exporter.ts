import { createHash } from 'node:crypto'

import type { ExportedDocument } from '@/modules/admin/application/exporters/csv-exporter.js'

export interface PdfReportInput {
  readonly title: string
  readonly metadataLines: readonly string[]
  readonly bodyLines: readonly string[]
}

const LINES_PER_PAGE = 52
const MAX_LINE_CHARS = 95

function toSafePdfAscii(value: string): string {
  return value
    .replaceAll('\r\n', ' ')
    .replaceAll(/[\r\n\t]/gu, ' ')
    .replaceAll(/[^\u0020-\u007E]/gu, '?')
}

function escapePdfLiteralString(value: string): string {
  return toSafePdfAscii(value)
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)')
}

function wrapLine(rawLine: string, maxChars: number): string[] {
  const safe = toSafePdfAscii(rawLine)
  if (safe.length <= maxChars) {
    return [safe]
  }
  const chunks: string[] = []
  for (let offset = 0; offset < safe.length; offset += maxChars) {
    chunks.push(safe.slice(offset, offset + maxChars))
  }
  return chunks
}

function paginateLines(lines: readonly string[]): string[][] {
  if (lines.length === 0) {
    return [['(no records matched the requested criteria)']]
  }
  const pages: string[][] = []
  for (let i = 0; i < lines.length; i += LINES_PER_PAGE) {
    pages.push(lines.slice(i, i + LINES_PER_PAGE))
  }
  return pages
}

function buildPageStream(
  title: string,
  pageNumber: number,
  totalPages: number,
  lines: readonly string[],
): string {
  const ops: string[] = [
    'BT',
    '/F2 13 Tf',
    '48 748 Td',
    `(${escapePdfLiteralString(title)}) Tj`,
    '/F1 9 Tf',
    '0 -16 Td',
    `(Page ${pageNumber} of ${totalPages}) Tj`,
    '0 -20 Td',
    '/F1 9 Tf',
  ]

  for (const line of lines) {
    ops.push(`(${escapePdfLiteralString(line)}) Tj`, '0 -13 Td')
  }
  ops.push('ET')
  return ops.join('\n')
}

/**
 * Pure dependency-free deterministic PDF 1.4 generator using standard Helvetica Type1 fonts
 * and exact byte-offset cross-reference tables (SR-4.2, SR-4.3).
 */
export function exportToPdf(input: PdfReportInput): ExportedDocument {
  const normalizedLines = [
    ...input.metadataLines.flatMap((line) => wrapLine(line, MAX_LINE_CHARS)),
    '',
    ...input.bodyLines.flatMap((line) => wrapLine(line, MAX_LINE_CHARS)),
  ]
  const pageChunks = paginateLines(normalizedLines)
  const pageCount = pageChunks.length
  const pageObjectIds = pageChunks.map((_, idx) => 5 + idx * 2)

  // Object allocation:
  // 1: Catalog
  // 2: Pages
  // 3: /F1 Helvetica
  // 4: /F2 Helvetica-Bold
  // For each page i in 0..pageCount-1:
  //   pageObj = 5 + i * 2
  //   contentObj = 6 + i * 2
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>\nendobj\n`,
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n',
  ]

  for (let i = 0; i < pageChunks.length; i++) {
    const pageId = 5 + i * 2
    const contentId = 6 + i * 2
    const streamContent = buildPageStream(input.title, i + 1, pageCount, pageChunks[i] ?? [])
    const streamLength = Buffer.byteLength(streamContent, 'latin1')

    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
      `${contentId} 0 obj\n<< /Length ${streamLength} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    )
  }

  const header = '%PDF-1.4\n'
  const parts: string[] = [header]
  const offsets: number[] = []
  let currentOffset = Buffer.byteLength(header, 'latin1')

  for (const obj of objects) {
    offsets.push(currentOffset)
    parts.push(obj)
    currentOffset += Buffer.byteLength(obj, 'latin1')
  }

  const xrefOffset = currentOffset
  const objectCount = objects.length + 1
  const xrefRows = [
    '0000000000 65535 f \n',
    ...offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`),
  ]
  const xrefSection = `xref\n0 ${objectCount}\n${xrefRows.join('')}`
  const trailer = `trailer\n<< /Size ${objectCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`

  parts.push(xrefSection, trailer)
  const buffer = Buffer.from(parts.join(''), 'latin1')
  const sha256Hex = createHash('sha256').update(buffer).digest('hex')
  return { buffer, sha256Hex }
}
