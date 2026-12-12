# 0015 — Account Freeze Blocks the Owner's Login

- **Status:** Proposed
- **Date:** 2026-12-12
- **Deciders:** Ahmed Emad (System Architect & Security Lead); Product Owner confirmation requested on the PR for #126
- **Requirements:** SR-1.5, SR-4.4, UC-01 (1a), UC-10, DR-4

## Context

Contract decision #3 ([`api_contract.md`](../ui-ux/api_contract.md), Rule 06) splits state ownership: `users.auth_status ∈ {ACTIVE, LOCKED, FROZEN}` gates login, and `accounts.status ∈ {ACTIVE, FROZEN, CLOSED}` gates money movement. It does not say which one an SR-4.4 freeze sets.

`POST /api/v1/accounts/:accountId/freeze` set only `accounts.status` and revoked sessions. Nothing in production code ever wrote `users.auth_status = 'FROZEN'`, so the customer could sign straight back in. The `403 ERR_ACCOUNT_FROZEN` login path (UC-01 1a, SR-1.5) could not happen, and the SPA's login-time frozen banner and persona S3 described behaviour that did not exist (#126).

A freeze is fraud or default-risk containment. Letting the subject keep an authenticated session (profile, history and payee data, step-up attempts) works against that.

## Options Considered

1. **The freeze applies to the account only.** Correct the UC-01 1a text and persona S3, and design a "frozen account" customer state. Leaves login open during a fraud freeze.
2. **The freeze also freezes the owner's login, in the same transaction.** `accounts` calls auth's `SessionRevocationPort` to set `auth_status = FROZEN`. Unfreeze restores `ACTIVE` only when none of the owner's accounts is still frozen. Accepted.
3. **A separate user-freeze route.** Staff would have to remember two actions, and the two states could drift apart.

## Decision

Option 2.

- An account freeze MUST set the owner's `users.auth_status = 'FROZEN'` in the same transaction as the `accounts.status` change, the session revocation and the `account.frozen` outbox event (ADR 0007). The call goes through `SessionRevocationPort.freezeUserInTx`; `accounts` never touches `auth_schema` directly (ADR 0003).
- An account unfreeze (`BANK_STAFF` only, SR-1.5, ADR 0013) MUST set the owner back to `ACTIVE` only if they are `FROZEN` and none of their accounts is still `FROZEN`. Otherwise the user stays `FROZEN`.
- The "still frozen" check MUST run **after** auth locks the user row (`SessionRevocationPort.releaseUserFreezeInTx` takes it as a callback). Every freeze writes the user row in its own transaction, so under `READ COMMITTED` the check then sees any concurrent freeze that committed. Without this, an unfreeze of account A racing a freeze of account B could leave B frozen with the user `ACTIVE`.
- Lock order is account row, then user row, for both freeze and unfreeze, so the two cannot deadlock each other.
- `account.frozen` / `account.unfrozen` audit data MUST record `ownerAuthStatus`.
- The release only changes `auth_status`. Lockout counters are untouched, and `POST /auth/recover/unlock` keeps rejecting `FROZEN` users, so `ADMIN_AUDITOR` cannot lift a freeze through it.

## Consequences

- Positive: UC-01 1a works (`403 ERR_ACCOUNT_FROZEN`, proven by e2e). The SPA's frozen banner and persona S3 are now true. No schema or grant change (`sigma_app` already updates `auth_status` for lockouts).
- Negative / accepted cost: a customer with one frozen account loses access to their other, active accounts until staff unfreeze. Staff need to know this when they freeze. A user frozen by other means (seed data) and owning no frozen account is released by no unfreeze; staff handle that case manually.
- Follow-up work: the Product Owner confirms the policy on the #126 PR. If the answer is Option 1, this ADR is superseded and the port methods are removed.
