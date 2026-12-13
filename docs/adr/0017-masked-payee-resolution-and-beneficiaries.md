# 0017 — Masked Payee Resolution and Saved Beneficiaries

- **Status:** Proposed
- **Date:** 2026-12-14
- **Deciders:** Ahmed Emad (System Architect & Security Lead); **Product Owner sign-off required on the PR for #158** (security-sensitive trade-off, AGENTS.md §9)
- **Requirements:** UR-6, SR-3.3, SR-3.4, UC-06, DR-4; OWASP ASVS 4.0 V2.2 / V11 (anti-automation), OWASP API Security Top 10 API3 and API4

## Context

The v1 contract decided "Zero Counterparty PII Leaks" ([`api_contract.md`](../ui-ux/api_contract.md) §9, [`annotations.md`](../ui-ux/wireframes/annotations.md) §7.2, `#138`).

- A transfer accepts `toAccountNumber` and resolves it inside the transaction.
- An unknown, `FROZEN` or `CLOSED` destination returns one uniform `422 ERR_INVALID_DESTINATION_ACCOUNT`.
- No response carries a recipient name.

This stops an attacker learning who owns an account number. It also means a customer confirms a transfer, possibly above $2,500 with step-up MFA, against nothing but a string they typed. A single mistyped character sends money to a stranger, and the SPA cannot warn them.

UR-6 says the system **should** let customers save beneficiaries. That is not implemented.

Retail banks address misdirected payments with _confirmation of payee_: before the payment, the payer sees a partial name for the account. The risk is that this becomes an oracle: valid account number in, name out. That would enable enumeration and social engineering.

`auth_schema.users.full_name` is plaintext `varchar(120)`. The `accounts` context has no port that reads it.

## Options Considered

1. **Keep names hidden. Add beneficiaries with customer-chosen nicknames only.** No new disclosure, but there is still no protection against a typo on the first payment to a new payee.
2. **Show the masked name only after the transfer is submitted (receipt).** Too late to prevent the error the feature exists to stop.
3. **A dedicated, throttled, audited resolve step returning a length-hiding mask (initials only), plus beneficiaries.** Accepted.
4. **Return the full name.** Rejected: it turns every guessed account number into disclosed PII.

## Decision

Option 3.

### Resolve endpoint

- `POST /api/v1/transfers/payees/resolve` (`CUSTOMER`, CSRF) takes `{ accountNumber }` (strict object, exact `SIGMA-…`) and returns `{ accountNumber, maskedName }`.
- The result MUST NOT include the account UUID, owner user ID, email, account type, status or balance.
- A `POST` keeps the account number out of URLs, logs and caches.
- It MUST return `maskedName` only for an `ACTIVE` account owned by a `CUSTOMER` whose `auth_status` is not `FROZEN`.
- Every other case MUST return a **byte-identical** `422 ERR_INVALID_DESTINATION_ACCOUNT` problem body: unknown number, `FROZEN`, `CLOSED`, the caller's own account, or a staff-owned account. Only `requestId`, `timestamp` and `instance` may differ.
- The response time of the failure path SHOULD NOT depend on which case caused it. Do one indexed lookup and no early return before the audit write.

### Mask

- The mask is computed in the domain from `full_name`. Normalise whitespace, split on spaces and hyphens, and keep at most the first three tokens.
- Each token becomes **its first letter, upper-cased, followed by exactly four `*`**: `"Bob Alice"` → `"B**** A****"`.
- The fixed asterisk run MUST NOT vary with name length. The mask never reveals more than one letter per token.
- A name that yields no letter becomes `"****"`.

### Anti-automation

- A new throttle profile `payee` allows **10 requests per minute per user**. It is added to `ThrottleProfileKind` and backed by the existing Redis throttler.
- There is also a **daily cap of 50 resolutions per user per UTC day**, kept as a Redis counter. Redis is a limiter here, not a guarantee (ADR 0004 still holds for money).
- Exceeding either limit → `429 ERR_RATE_LIMITED` with `Retry-After`. No new error code.
- More than 10 failed resolutions in a UTC day SHOULD raise a `security.payee_enumeration_suspected` audit event for staff review. It MUST NOT lock the account; locking stays tied to authentication (SR-1.2).

### Audit (DR-4)

Every attempt, successful or not, MUST write a `transfer.payee_resolved` outbox event with:

- `outcome` (`SUCCESS` or `FAILURE`);
- the caller as actor;
- the resolved `account_id` on success only.

The event MUST NOT include the masked name or the submitted number on failure. Record a SHA-256 of the number instead, so repeated probing of one number stays correlatable.

### Ports and boundaries (ADR 0003, Rule 01)

- `auth` exposes a read-only `UserDirectoryPort` (`getDisplayNames(userIds)`). Its only implementation lives in `auth/infrastructure/`.
- `transfers` reaches the destination only through the existing `accounts` ports.
- Masking is a pure function in `transfers/domain/`.
- The same port and mask feed `counterpartyMaskedName` in history (ADR 0016).

### Saved beneficiaries (UR-6)

- New table `accounts_schema.beneficiaries`:
  - `beneficiary_id uuid` primary key;
  - `user_id uuid` (the owner);
  - `account_id uuid`, referencing `accounts`;
  - `nickname varchar(40)`;
  - `created_at timestamptz`;
  - `UNIQUE (user_id, account_id)`.
- `sigma_app` gets `SELECT, INSERT, DELETE`. There is no `UPDATE` grant: renaming is delete then insert.
- `GET`, `POST` and `DELETE` on `/api/v1/beneficiaries` are customer-only and owner-scoped. Another user's beneficiary → `403 ERR_FORBIDDEN_RESOURCE` plus a security audit event.
- Creating a beneficiary MUST run the same resolve check, throttle, cap and audit.
- A listed beneficiary returns `{ beneficiaryId, nickname, accountNumber, maskedName, createdAt }`. The mask is recomputed at read time, so a later name change is reflected.
- A beneficiary whose account is no longer `ACTIVE` is listed as `unavailable: true` and cannot be selected.
- **A transfer still resolves and validates its destination inside the transaction.** Resolution and beneficiaries are UX only: a stale or forged resolve result never authorises anything.

## Consequences

- Positive:
  - Customers can see whose account they are paying before step-up and confirmation, which reduces misdirected payments.
  - UR-6 is delivered.
  - Enumeration needs a valid session, is capped at 50 per day, is fully audited, and yields initials only.
- Negative / accepted cost:
  - The owner's initials are disclosed to any authenticated customer who knows a valid number. This is a deliberate reduction of the v1 "zero PII" guarantee, and needs the Product Owner's sign-off.
  - There is a new table, a new throttle profile and a new cross-context port.
- Follow-up work: S4-11 (#168) implements the endpoint, mask, table and UI. S4-03 (#160) uses the port for history. If the Product Owner rejects this ADR, Option 1 applies and only the beneficiaries part ships.

This ADR supersedes `api_contract.md` §9 "Non-enumerating payee resolution" and `annotations.md` §7.2 "Zero Counterparty PII Leaks" for the resolve step and masked history only. Full names, emails and user IDs of counterparties remain undisclosed everywhere.
