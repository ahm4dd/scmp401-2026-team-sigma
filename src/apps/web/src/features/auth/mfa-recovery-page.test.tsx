import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import { createProblemDetails } from '@/testing/fixtures/auth.fixtures.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { MfaRecoveryPage } from './mfa-recovery-page.js'

import type { components } from '@workspace/api-types'

const MFA_RECOVERY_SUCCESS: components['schemas']['MfaRecoveryResponse'] = {
  status: 'MFA_RECOVERY_COMPLETED',
  sessionsRevoked: true,
  recoveryCooldownUntil: '2026-12-11T18:32:00.000Z',
  dailyOutboundCap: '200.0000',
  currency: 'USD',
  completedAt: '2026-12-10T18:32:00.000Z',
  totpProvisioningUri:
    'otpauth://totp/Team%20SIGMA:alice%40sigma.local?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Team%20SIGMA&algorithm=SHA1&digits=6&period=30',
}

function renderMfaRecovery() {
  return renderWithProviders(
    <Routes>
      <Route path={APP_PATHS.recoverMfa} element={<MfaRecoveryPage />} />
      <Route
        path={APP_PATHS.login}
        element={
          <main>
            <h1>Sign In Route</h1>
          </main>
        }
      />
    </Routes>,
    { initialEntries: [APP_PATHS.recoverMfa] },
  )
}

describe('mfa recovery page (SR-1.4, UC-08, ADR 0014)', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('completes BACKUP_CODE recovery, renders ADR 0014 QR code & Base32 key, focuses step 2 heading, and exits to /login', async () => {
    const user = userEvent.setup()

    server.use(
      http.post('*/api/v1/auth/recover/mfa', async ({ request }) => {
        const body = (await request.json()) as components['schemas']['MfaRecoveryRequest']
        expect(body).toEqual({
          email: 'alice@sigma.local',
          recoveryMethod: 'BACKUP_CODE',
          backupCode: 'A7K9M2P4Q8',
        })
        return HttpResponse.json<components['schemas']['MfaRecoveryResponse']>(
          MFA_RECOVERY_SUCCESS,
          { status: 200 },
        )
      }),
    )

    const { container } = renderMfaRecovery()

    expect(screen.getByText(/24-hour security cooldown applies/iu)).toBeInTheDocument()

    await user.type(screen.getByLabelText(/email address/iu), 'alice@sigma.local')
    await user.type(screen.getByLabelText(/backup code/iu), 'a7k9m2p4q8')

    const formAxe = await axe.run(container)
    expect(formAxe).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: /complete mfa recovery/iu }))

    const step2Heading = await screen.findByRole('heading', {
      name: /scan your new authenticator factor/iu,
    })
    expect(step2Heading).toHaveFocus()
    expect(screen.getByText(/mfa recovery complete/iu)).toBeInTheDocument()
    expect(screen.getByText('$200.00')).toBeInTheDocument()
    expect(screen.getByText(/UTC/u)).toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: /new authenticator totp qr code/iu }),
    ).toBeInTheDocument()
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeInTheDocument()

    const completeAxe = await axe.run(container)
    expect(completeAxe).toHaveNoViolations()

    await user.click(screen.getByRole('link', { name: /return to sign in/iu }))
    expect(await screen.findByRole('heading', { name: 'Sign In Route' })).toBeInTheDocument()
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })

  it('supports STAFF_KYC_VERIFICATION method and surfaces ERR_RECOVERY_TOKEN_INVALID cleanly', async () => {
    const user = userEvent.setup()
    const kycRef = 'KYC-CLR-0123456789ABCDEF0123456789ABCDEF'

    server.use(
      http.post('*/api/v1/auth/recover/mfa', async ({ request }) => {
        const body = (await request.json()) as components['schemas']['MfaRecoveryRequest']
        expect(body).toEqual({
          email: 'bob@sigma.local',
          recoveryMethod: 'STAFF_KYC_VERIFICATION',
          staffVerificationReference: kycRef,
        })
        return HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 400,
            title: 'Bad Request',
            errorCode: 'ERR_RECOVERY_TOKEN_INVALID',
            detail: 'Recovery token or backup code is invalid, expired, or exceeded retry limit.',
            instance: '/api/v1/auth/recover/mfa',
            requestId: 'req_mfa_rec_400',
          }),
          { status: 400, headers: { 'Content-Type': 'application/problem+json' } },
        )
      }),
    )

    const { container } = renderMfaRecovery()

    await user.type(screen.getByLabelText(/email address/iu), 'bob@sigma.local')
    await user.type(screen.getByLabelText(/backup code/iu), 'TEMP123456')
    await user.click(screen.getByRole('tab', { name: /staff kyc reference/iu }))
    await user.type(screen.getByLabelText(/staff kyc reference/iu), kycRef)
    await user.click(screen.getByRole('button', { name: /complete mfa recovery/iu }))

    const alerts = await screen.findAllByRole('alert')
    const problemAlert = alerts.find((element) =>
      element.textContent?.includes('ERR_RECOVERY_TOKEN_INVALID · req_mfa_rec_400'),
    )
    expect(problemAlert).toBeDefined()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
