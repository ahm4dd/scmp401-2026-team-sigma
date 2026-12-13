/**
 * Seeded local-dev personas and fixtures (`docs/ui-ux/personas.md` §2.6/§2.7, `seed.mjs`).
 * The passwords and TOTP secrets are public, local-only seed values; they exist only in a
 * database seeded from `docs/database/seed.sql` and are never valid anywhere else.
 */
export interface Persona {
  readonly label: string
  readonly email: string
  readonly password: string
  readonly totpSecret: string
  readonly homePath: string
}

export const ALICE: Persona = {
  label: 'Low-Risk Alice',
  email: 'alice@sigma.local',
  password: 'SigmaDev!Alice2026',
  totpSecret: 'SIGMADEVALICETOTPSECRET234567234',
  homePath: '/dashboard',
}

export const BOB: Persona = {
  label: 'High-Risk Bob',
  email: 'bob@sigma.local',
  password: 'SigmaDev!Bob2026',
  totpSecret: 'SIGMADEVBOBTOTPSECRET23456723456',
  homePath: '/dashboard',
}

export const AUDITOR: Persona = {
  label: 'Admin Auditor Elena',
  email: 'auditor@sigma.local',
  password: 'SigmaDev!Auditor2026',
  totpSecret: 'SIGMADEVAUDITORTOTPSECRET2345672',
  homePath: '/admin/reports/risk',
}

export const STAFF: Persona = {
  label: 'Bank Staff Marcus',
  email: 'staff@sigma.local',
  password: 'SigmaDev!Staff2026',
  totpSecret: 'SIGMADEVSTAFFTOTPSECRET234567234',
  homePath: '/admin/reports/risk',
}

export interface SeededAccount {
  readonly accountId: string
  readonly accountNumber: string
  readonly cardName: string
}

export const ALICE_CURRENT: SeededAccount = {
  accountId: '550e8400-e29b-41d4-a716-446655440000',
  accountNumber: 'SIGMA-000001',
  cardName: 'Current Account SIGMA-000001',
}

export const BOB_SAVINGS: SeededAccount = {
  accountId: '660e8400-e29b-41d4-a716-446655440001',
  accountNumber: 'SIGMA-000002',
  cardName: 'Savings Account SIGMA-000002',
}

/** Fee-bearing biller: a `"10.00"` payment debits `"11.5000"` (SR-3.5, P + Fee). */
export const TELECOM_MERCHANT = {
  merchantId: '990e8400-e29b-41d4-a716-446655440005',
  merchantCode: 'TELECOM-FIBER-01',
  name: 'Sigma Fiber Telecom',
  feeAmount: '1.5000',
} as const
