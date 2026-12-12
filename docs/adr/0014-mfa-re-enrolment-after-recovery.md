# 0014 — MFA Re-enrolment After Recovery

- **Status:** Proposed
- **Date:** 2026-12-12
- **Deciders:** Ahmed Emad (System Architect & Security Lead); acceptance by the ScrumMaster or a System Architect on the PR for #124
- **Requirements:** SR-1.1, SR-1.4, UR-8, UC-08, DR-4

## Context

SR-1.4 lets a customer who lost their MFA device recover with a single-use backup code or a staff KYC re-verification reference, after which outbound transfers and payments are capped at `$200.00/day` for 24 hours.

`POST /api/v1/auth/recover/mfa` already replaces the active TOTP factor with a newly generated secret, revokes every session and starts the cooldown. But the new secret was never given to the user: it was not in the response, and the recovery notice carries only the cooldown. Because login (SR-1.1) requires a TOTP code, a customer who completed recovery could never sign in again (#124). None of the 25 `/api/v1` routes enrols an authenticator.

The new secret has to reach the user once, over the same channel that proved the recovery factor, without being stored or logged anywhere else.

## Options Considered

1. **Return a one-time provisioning URI in the recovery response, active immediately.** `recover/mfa` returns an `otpauth://totp/...` URI (Key Uri Format) for the new secret. The response is `Cache-Control: no-store`, the route is not `@Idempotent()` so no response is stored, and the field is redacted from logs. Contract change: one response field. No schema change.
2. **Return the URI, but keep the secret pending until the first successful TOTP at login.** Stronger, because the factor only activates once the user proves they hold it. Needs a pending-factor column, a migration, `schema.sql` changes and new login logic.
3. **Deliver the secret through the notification channel (email).** Moves a second factor into the email inbox, which also receives password-reset links, so one compromised inbox would yield both. Rejected.

## Decision

Option 1.

- `POST /api/v1/auth/recover/mfa` MUST return `totpProvisioningUri`: `otpauth://totp/Team%20SIGMA:<url-encoded email>?secret=<base32>&issuer=Team%20SIGMA&algorithm=SHA1&digits=6&period=30`, built from the same secret that is encrypted (AES-256-GCM) and stored.
- The URI MUST appear only in that response. It MUST NOT be written to logs, audit rows, outbox events, notifications, error `detail`, the idempotency store or any cache. The response keeps `Cache-Control: no-store`.
- The logger MUST redact `totpProvisioningUri` (and any key containing `provisioninguri`) at any depth.
- The SPA MUST show the URI as a QR code (and the secret for manual entry) on the recovery screen only. It MUST NOT keep it in browser storage, and it MUST drop it when the user leaves that screen.
- The 24-hour `$200/day` outbound cooldown is unchanged and still starts at recovery.

## Consequences

- Positive: recovery works end to end. Proven by an e2e test that recovers, then signs in with a TOTP code from the returned secret, and shows the old secret is rejected.
- Negative / accepted cost: the factor is active before the user proves they scanned it. If the response is lost, the user repeats recovery with another backup code or a new staff KYC reference. Whoever completes recovery receives the new secret, so recovery's protections (single-use backup codes, staff verification, rate limits, failure caps, the owner notification and the outbound cooldown) are what guard it. A password is still required to sign in.
- Follow-up work: #125 (route for the staff KYC reference); #130 (IA document shows the QR step); Option 2 can supersede this ADR if a later sprint adds pending factors.
