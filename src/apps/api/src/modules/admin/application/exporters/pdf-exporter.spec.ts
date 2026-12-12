import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { exportToPdf } from '@/modules/admin/application/exporters/pdf-exporter.js'

describe('pdf exporter (PDF 1.4 structural validity and SHA-256)', () => {
  it('generates valid multi-page PDF 1.4 output with accurate xref offsets and escaped text', () => {
    const bodyLines = Array.from({ length: 65 }, (_, i) => `Row ${i + 1}: (TEST\\ITEM) $100.0000`)

    const { buffer, sha256Hex } = exportToPdf({
      title: 'Team SIGMA Report (Confidential)',
      metadataLines: ['Generated At: 2026-12-12T10:00:00.000Z'],
      bodyLines,
    })

    const raw = buffer.toString('latin1')
    expect(raw.startsWith('%PDF-1.4\n')).toBe(true)
    expect(raw.endsWith('%%EOF\n')).toBe(true)
    expect(raw).toContain('/Type /Catalog')
    expect(raw).toContain('/Count 2')
    expect(raw).toContain('/BaseFont /Helvetica')
    expect(raw).toContain('\\(TEST\\\\ITEM\\)')

    const startxrefMatch = /startxref\n(\d+)\n%%EOF\n$/u.exec(raw)
    expect(startxrefMatch).not.toBeNull()
    const xrefOffsetDigits = startxrefMatch?.[1]
    expect(xrefOffsetDigits).toBeDefined()
    const xrefPos = Math.trunc(Number(xrefOffsetDigits))
    expect(raw.slice(xrefPos, xrefPos + 4)).toBe('xref')

    expect(sha256Hex).toBe(createHash('sha256').update(buffer).digest('hex'))
  })

  it('wraps oversized lines and sanitizes non-ASCII characters and whitespace cleanly', () => {
    const longText = `Prefix\twith\rcrlf\nbreak € ${'X'.repeat(120)}`
    const { buffer } = exportToPdf({
      title: 'Wrapped Title',
      metadataLines: [],
      bodyLines: [longText],
    })

    const raw = buffer.toString('latin1')
    expect(raw).toContain('Prefix with crlf break ?')
    expect(raw).toContain('/Count 1')
  })
})
