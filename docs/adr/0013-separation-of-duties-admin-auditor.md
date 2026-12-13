# 0013 — Separation of Duties for `ADMIN_AUDITOR`

- **Status:** Accepted _(Sprint 3 decision; Product Owner sign-off tracked for post-MVP role split in SRS v3.0)_
- **Date:** 2026-12-11
- **Deciders:** Team SIGMA (Product Owner alignment pending for post-MVP v3.0; System Architects & ScrumMaster accepted for Sprint 3)
- **Requirements:** UR-9, SR-1.4, SR-1.5, SR-4.1, SR-4.2, SR-4.3, SR-4.4, DR-4, UC-08, UC-09, UC-10 (Figure 7.1)

## Context

SRS v2.1 (`SR-4.1`) defines exactly three RBAC roles across the system: `CUSTOMER`, `BANK_STAFF`, and `ADMIN_AUDITOR`. Under `UR-9`, "Authorized Bank Staff and Administrators" generate financial, security, and risk-exposure reports (`SR-4.2`, `SR-4.3`, `UC-09`) and intervene on high-risk accounts (`SR-4.4`, `UC-10` in Figure 7.1).

The frozen API contract ([`docs/ui-ux/api_contract.md`](../ui-ux/api_contract.md) §7.2, §7.5) and OpenAPI specification ([`docs/ui-ux/openapi.yaml`](../ui-ux/openapi.yaml)) accordingly permit `ADMIN_AUDITOR` to perform two operational administrative actions alongside read-only reporting:

- `POST /api/v1/accounts/:accountId/freeze` (`SR-4.4`, `UC-10` — emergency fraud/risk containment);
- `POST /api/v1/auth/recover/unlock` (`SR-1.5`, `UC-08` — lockout recovery).

Meanwhile, account unfreeze (`POST /api/v1/accounts/:accountId/unfreeze`, `SR-1.5` / `SR-4.4`) is restricted exclusively to `BANK_STAFF` with documented compliance clearance and dual-logged audit approval.

In production banking governance (for example OWASP ASVS / SOX / PCI-DSS separation-of-duties principles), an auditor role should normally be strictly read-only so that the same role cannot both execute operational mutations and inspect compliance records. Review finding F19 (`#92`) flagged this tension between the three-role SRS v2.1 contract and strict auditor read-only separation.

## Options Considered

1. **Split `ADMIN_AUDITOR` into `SYSTEM_ADMIN` and `COMPLIANCE_AUDITOR` immediately in Sprint 3** — enforces strict role-level separation of duties now, but modifies the SRS v2.1 `SR-4.1` role set (`UR-9`, `UC-08`, `UC-09`, `UC-10`), breaks the frozen database enum (`auth_schema.role_enum`), frozen API contract, OpenAPI schema, seed personas, and RTM test expectations without a formal SRS v3.0 revision. Rejected for Sprint 3 MVP.
2. **Strip freeze/unlock from `ADMIN_AUDITOR` without introducing a fourth role** — leaves `ADMIN_AUDITOR` read-only, but removes administrative containment capability explicitly allocated to "Administrators" in `UR-9` and `docs/ui-ux/api_contract.md` §7.2/§7.5, breaking contract and seed-persona parity (`Admin Auditor` in `docs/database/seed.sql` and `contributing.md`). Rejected for Sprint 3 MVP.
3. **Retain the three SRS v2.1 roles for SCMP 401 with mandatory technical compensating controls, and record a post-MVP role-split path for SRS v3.0** — preserves 100% traceability to SRS v2.1 and frozen Sprint 3 contracts while preventing unilateral tampering or abuse via database-enforced append-only auditability, isolated reporting connections, step-up MFA, and `BANK_STAFF`-only unfreeze. Accepted.

## Decision

Option 3.

### 1. Retained SRS v2.1 Role Model (SCMP 401 / Sprint 3)

- Team SIGMA MUST retain the three SRS v2.1 roles (`CUSTOMER`, `BANK_STAFF`, `ADMIN_AUDITOR`) in `auth_schema.role_enum`, `@workspace/contracts`, and `docs/ui-ux/openapi.yaml` so `UR-9`, `SR-1.4`, `SR-1.5`, `SR-4.1`–`SR-4.4`, `UC-08`, `UC-09`, and `UC-10` remain unbroken.
- `ADMIN_AUDITOR` retains operational authority for emergency containment (`POST /api/v1/accounts/:accountId/freeze`) and lockout recovery (`POST /api/v1/auth/recover/unlock`) alongside read-only reporting (`GET /api/v1/admin/reports/*`), while `POST /api/v1/accounts/:accountId/unfreeze` MUST remain restricted to `BANK_STAFF` only.
- **Amendment (2026-12-12, #125):** `POST /api/v1/auth/recover/mfa/staff-reference` (`SR-1.4`, `UC-08` — staff KYC MFA recovery reference) is a third operational action open to `BANK_STAFF` and `ADMIN_AUDITOR`, under the same §2 controls: a step-up proof bound to `MFA_RECOVERY_REFERENCE`, a mandatory `reasonCode`, a hash-chained audit event (`auth.staff_kyc_reference_issued`), and no issuance for the actor's own login.

### 2. Mandatory Compensating Controls

Every administrative capability exercised by `ADMIN_AUDITOR` MUST be constrained by the following technical controls already architected into the system:

1. **Step-up MFA, mandatory reason, and tamper-evident append-only audit chain (`DR-4`, [ADR 0003](./0003-database-roles-and-schema-isolation.md), [ADR 0005](./0005-outbox-worker-and-audit-hash-chain.md)):**
   - Every `ADMIN_AUDITOR` operational mutation (account freeze, user unlock) MUST require step-up MFA verification and a mandatory `reason` / `reasonCode` (plus strong `If-Match` optimistic locking and immediate session revocation on freeze).
   - Every mutation MUST emit an outbox event committed in the same database transaction and appended to the SHA-256 hash-chained `audit_schema.audit_logs` table (`DR-4`, ADR 0005).
   - The runtime database role `sigma_app` holds `SELECT, INSERT` only on `audit_schema.audit_logs` — `UPDATE`, `DELETE`, and `TRUNCATE` are revoked by PostgreSQL grants and backed by immutable-column triggers (ADR 0003). Consequently, an `ADMIN_AUDITOR` can never alter, suppress, or conceal records of their own operational actions.
2. **Isolated read-only reporting pool ([ADR 0003](./0003-database-roles-and-schema-isolation.md)):**
   - All administrative reporting queries (`financial-summary`, `security-audit`, `risk-exposure`) MUST execute on the dedicated `sigma_reporting_login` (`REPORTING_DATABASE_URL`) pool inheriting `sigma_reporting`, which holds `SELECT`-only grants on reporting views (`ledger_schema.v_financial_summary`, `audit_schema.v_security_audit`, `risk_schema.v_risk_exposure`) and never joins a write transaction.
3. **Asymmetric freeze/unfreeze boundary (`SR-1.5`, `SR-4.4`):**
   - `ADMIN_AUDITOR` MUST NOT be permitted to unfreeze a `FROZEN` account (`POST /api/v1/accounts/:accountId/unfreeze` allows `BANK_STAFF` only with compliance clearance and dual-logged audit approval), preventing any single `ADMIN_AUDITOR` from unilaterally freezing and restoring funds.

### 3. Post-MVP / Production Governance Recommendation (SRS v3.0)

- Prior to any production deployment beyond the SCMP 401 academic scope, Team SIGMA recommends submitting an SRS v3.0 change request to the **Product Owner** to split `ADMIN_AUDITOR` into two disjoint roles:
  - **`SYSTEM_ADMIN`** — break-glass operational freeze and account unlock, governed by dual-control / four-eyes approval (`maker` + independent `checker`) and step-up MFA;
  - **`COMPLIANCE_AUDITOR`** — strictly read-only access to financial, security audit, and risk-exposure reports via `sigma_reporting_login`, with zero state-mutating endpoints.

## Consequences

- Positive: all SRS v2.1 requirements (`UR-9`, `SR-1.4`, `SR-1.5`, `SR-4.1`–`SR-4.4`, `UC-08`, `UC-09`, `UC-10`), `auth_schema.role_enum`, `docs/ui-ux/api_contract.md`, `docs/ui-ux/openapi.yaml`, and seeded demo personas remain intact and fully traceable; compensating controls prevent audit tampering, enforce read-only reporting isolation, and block unilateral unfreeze.
- Negative / accepted cost: during the SCMP 401 academic milestone, a single `ADMIN_AUDITOR` identity can both trigger freeze/unlock actions and view audit reports; this residual risk is explicitly accepted for the course scope because `audit_schema.audit_logs` is DB-enforced append-only and hash-chained.
- Follow-up work:
  - Backend implementation of `admin` and `auth` recovery controllers (`S3-23`, `S3-20`) MUST enforce step-up MFA, mandatory `reason`/`reasonCode`, and transactional outbox audit emission on freeze and unlock.
  - Obtain formal Product Owner sign-off if promoting the `SYSTEM_ADMIN` / `COMPLIANCE_AUDITOR` split into a post-MVP SRS v3.0 milestone.
