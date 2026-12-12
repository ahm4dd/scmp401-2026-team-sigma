import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { HttpResponse, http } from 'msw'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { APP_PATHS } from '@/config/app-paths.js'
import { createProblemDetails } from '@/testing/fixtures/auth.fixtures.js'
import { server } from '@/testing/msw/server.js'
import { renderWithProviders } from '@/testing/render.js'

import { PasswordRecoveryPage } from './password-recovery-page.js'

import type { components } from '@workspace/api-types'

const VALID_RESET_TOKEN = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'

function renderPasswordRecovery(initialUrl: string = APP_PATHS.recoverPassword) {
  return renderWithProviders(
    <Routes>
      <Route path={APP_PATHS.recoverPassword} element={<PasswordRecoveryPage />} />
      <Route
        path={APP_PATHS.login}
        element={
          <main>
            <h1>Sign In Route</h1>
          </main>
        }
      />
    </Routes>,
    { initialEntries: [initialUrl] },
  )
}

describe('password recovery page (SR-1.3, UC-08)', () => {
  it('extracts #token=<hex> fragment into step 2 and immediately strips it via history.replaceState', () => {
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState')

    renderPasswordRecovery(`${APP_PATHS.recoverPassword}#token=${VALID_RESET_TOKEN}`)

    const tokenInput = screen.getByLabelText(/reset token/iu)
    expect(tokenInput).toHaveValue(VALID_RESET_TOKEN)
    expect(replaceStateSpy).toHaveBeenCalledWith(null, '', window.location.pathname)

    replaceStateSpy.mockRestore()
  })

  it('submits step 1 (202) and step 2 (200) cleanly with zero axe violations', async () => {
    const user = userEvent.setup()

    server.use(
      http.post('*/api/v1/auth/recover/password/request', async ({ request }) => {
        const body = (await request.json()) as components['schemas']['PasswordRecoveryRequest']
        expect(body).toEqual({ email: 'alice@sigma.local' })
        return HttpResponse.json<components['schemas']['PasswordRecoveryRequestedResponse']>(
          {
            accepted: true,
            message:
              'If an eligible account exists, a single-use recovery token has been dispatched.',
            tokenTtlMinutes: 15,
          },
          { status: 202 },
        )
      }),
      http.post('*/api/v1/auth/recover/password/confirm', async ({ request }) => {
        const body =
          (await request.json()) as components['schemas']['PasswordRecoveryConfirmRequest']
        expect(body).toEqual({
          resetToken: VALID_RESET_TOKEN,
          newPassword: 'NewSecureBankingPass!2026',
          backupCode: 'A7K9M2P4Q8',
        })
        return HttpResponse.json<components['schemas']['PasswordRecoveryConfirmResponse']>(
          {
            status: 'PASSWORD_RESET_COMPLETED',
            sessionsRevoked: true,
            completedAt: '2026-12-10T18:32:00.000Z',
          },
          { status: 200 },
        )
      }),
    )

    const { container } = renderPasswordRecovery()

    await user.type(screen.getByLabelText(/email address/iu), 'alice@sigma.local')
    await user.click(screen.getByRole('button', { name: /send recovery token/iu }))

    expect(
      await screen.findByText(/if an eligible account exists, a single-use recovery token/iu),
    ).toBeInTheDocument()

    const step1Axe = await axe.run(container)
    expect(step1Axe).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: /continue to step 2/iu }))

    await user.type(screen.getByLabelText(/reset token/iu), VALID_RESET_TOKEN)
    await user.type(screen.getByLabelText(/^new password$/iu), 'NewSecureBankingPass!2026')
    await user.click(screen.getByRole('tab', { name: /one-time backup code/iu }))
    await user.type(screen.getByLabelText(/one-time backup code/iu), 'a7k9m2p4q8')

    const step2Axe = await axe.run(container)
    expect(step2Axe).toHaveNoViolations()

    await user.click(
      screen.getByRole('button', { name: /update password & sign out other devices/iu }),
    )

    expect(
      await screen.findByText(/password updated & prior sessions revoked/iu),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /return to sign in/iu })).toBeInTheDocument()
  })

  it('surfaces ERR_PASSWORD_REUSE_NOT_ALLOWED (422) and ERR_RECOVERY_TOKEN_INVALID (400)', async () => {
    const user = userEvent.setup()

    const { container } = renderPasswordRecovery()

    await user.click(screen.getByRole('tab', { name: /2\. set new password/iu }))
    await user.type(screen.getByLabelText(/reset token/iu), VALID_RESET_TOKEN)
    await user.type(screen.getByLabelText(/^new password$/iu), 'OldPasswordReuse!2026')

    const digit1 = screen.getByRole('textbox', { name: 'Digit 1' })
    await user.click(digit1)
    await user.paste('482910')

    server.use(
      http.post('*/api/v1/auth/recover/password/confirm', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 422,
            title: 'Unprocessable Entity',
            errorCode: 'ERR_PASSWORD_REUSE_NOT_ALLOWED',
            detail: 'New password cannot match any of your last 5 passwords.',
            instance: '/api/v1/auth/recover/password/confirm',
            requestId: 'req_pw_reuse_422',
          }),
          { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    await user.click(
      screen.getByRole('button', { name: /update password & sign out other devices/iu }),
    )

    const reuseAlert = await screen.findByRole('alert')
    expect(reuseAlert).toHaveTextContent('ERR_PASSWORD_REUSE_NOT_ALLOWED · req_pw_reuse_422')
    // Non-TOTP errors must not shake the OTP grid
    expect(screen.getByRole('group', { name: '6-digit authenticator code' })).toHaveAttribute(
      'data-shaking',
      'false',
    )

    server.use(
      http.post('*/api/v1/auth/recover/password/confirm', () =>
        HttpResponse.json<components['schemas']['ProblemDetails']>(
          createProblemDetails({
            status: 400,
            title: 'Bad Request',
            errorCode: 'ERR_RECOVERY_TOKEN_INVALID',
            detail: 'Recovery token or backup code is invalid, expired, or exceeded retry limit.',
            instance: '/api/v1/auth/recover/password/confirm',
            requestId: 'req_pw_token_400',
          }),
          { status: 400, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    )

    await user.click(
      screen.getByRole('button', { name: /update password & sign out other devices/iu }),
    )

    const invalidTokenAlert = await screen.findByRole('alert')
    expect(invalidTokenAlert).toHaveTextContent('ERR_RECOVERY_TOKEN_INVALID · req_pw_token_400')

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
