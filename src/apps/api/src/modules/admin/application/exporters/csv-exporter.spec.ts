import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { exportToCsv } from '@/modules/admin/application/exporters/csv-exporter.js'

describe('csv exporter (OWASP CSV injection, RFC 4180, SHA-256)', () => {
  it('neutralizes spreadsheet formula prefixes in text cells while preserving negative decimal money values', () => {
    const rows = [
      {
        label: '=CMD|"/C calc"!A0',
        plusCell: '+1+1',
        minusCell: '-2+3',
        atCell: '@SUM(A1:A2)',
        tabCell: '\t=1+1',
        quotedCell: 'Alice, "VIP"',
        amount: '-35.0000',
        count: 3,
        flagged: true,
      },
    ]

    const { buffer, sha256Hex } = exportToCsv(
      [
        { header: 'label', kind: 'text', value: (r) => r.label },
        { header: 'plusCell', kind: 'text', value: (r) => r.plusCell },
        { header: 'minusCell', kind: 'text', value: (r) => r.minusCell },
        { header: 'atCell', kind: 'text', value: (r) => r.atCell },
        { header: 'tabCell', kind: 'text', value: (r) => r.tabCell },
        { header: 'quotedCell', kind: 'text', value: (r) => r.quotedCell },
        { header: 'amount', kind: 'money', value: (r) => r.amount },
        { header: 'count', kind: 'number', value: (r) => r.count },
        { header: 'flagged', kind: 'boolean', value: (r) => r.flagged },
      ],
      rows,
    )

    const text = buffer.toString('utf8')
    const lines = text.split('\r\n')
    expect(lines[0]).toBe('label,plusCell,minusCell,atCell,tabCell,quotedCell,amount,count,flagged')
    expect(lines[1]).toContain(`"'=CMD|""/C calc""!A0"`)
    expect(lines[1]).toContain(`'+1+1`)
    expect(lines[1]).toContain(`'-2+3`)
    expect(lines[1]).toContain(`'@SUM(A1:A2)`)
    expect(lines[1]).toContain(`'\t=1+1`)
    expect(lines[1]).toContain(`"Alice, ""VIP"""`)
    expect(lines[1]).toContain(`,-35.0000,3,true`)
    expect(sha256Hex).toBe(createHash('sha256').update(buffer).digest('hex'))
  })

  it('handles nullish fields, false booleans, whitespace-prefixed formulas, and non-decimal money/number cells safely', () => {
    const { buffer } = exportToCsv(
      [
        { header: 'nullable', kind: 'text', value: (r: { a: string | null }) => r.a },
        { header: 'flag', kind: 'boolean', value: (r: { b: boolean }) => r.b },
        { header: 'wsFormula', kind: 'text', value: (r: { ws: string }) => r.ws },
        { header: 'numFormula', kind: 'number', value: (r: { nf: string }) => r.nf },
        { header: 'moneyFormula', kind: 'money', value: (r: { mf: string }) => r.mf },
      ],
      [{ a: null, b: false, ws: '  =1+1', nf: '=2+2', mf: '+3+3' }],
    )

    const text = buffer.toString('utf8')
    const dataLine = text.split('\r\n')[1]
    expect(dataLine).toBe(`,false,'  =1+1,'=2+2,'+3+3`)
  })
})
