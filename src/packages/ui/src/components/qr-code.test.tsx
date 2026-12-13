import { render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { describe, expect, it } from 'vitest'

import { QrCode, encodeQrMatrix } from './qr-code.js'

const SAMPLE_OTPAUTH_URI =
  'otpauth://totp/Team%20SIGMA:alice%40sigma.local?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Team%20SIGMA&algorithm=SHA1&digits=6&period=30'

describe('qr code primitive (ADR 0014)', () => {
  it('encodes an otpauth provisioning URI into a valid ISO 18004 matrix with finder patterns and dark module', () => {
    const matrix = encodeQrMatrix(SAMPLE_OTPAUTH_URI)

    // ~141 bytes at Level M -> Version 8 (49x49)
    expect(matrix.size).toBeGreaterThanOrEqual(45)
    expect(matrix.modules).toHaveLength(matrix.size * matrix.size)

    const at = (r: number, c: number) => matrix.modules[r * matrix.size + c]

    // Top-left 7x7 finder border & 3x3 center
    expect(at(0, 0)).toBe(1)
    expect(at(0, 6)).toBe(1)
    expect(at(6, 0)).toBe(1)
    expect(at(3, 3)).toBe(1)
    expect(at(1, 1)).toBe(0)

    // Top-right & bottom-left finder centers
    expect(at(3, matrix.size - 4)).toBe(1)
    expect(at(matrix.size - 4, 3)).toBe(1)

    // ISO 18004 dark module at (size - 8, 8)
    expect(at(matrix.size - 8, 8)).toBe(1)
  })

  it('renders an accessible inline SVG QR code with zero axe violations', async () => {
    const { container } = render(
      <QrCode value={SAMPLE_OTPAUTH_URI} label="New authenticator TOTP QR code" />,
    )

    const qrImage = screen.getByRole('img', { name: 'New authenticator TOTP QR code' })
    expect(qrImage).toBeInTheDocument()
    expect(qrImage.tagName.toLowerCase()).toBe('svg')

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
