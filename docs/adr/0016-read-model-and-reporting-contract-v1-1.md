# 0016 — Read-Model and Reporting Contract v1.1

- **Status:** Proposed
- **Date:** 2026-12-14
- **Deciders:** Ahmed Emad (System Architect & Security Lead); ScrumMaster review on the PR for #158
- **Requirements:** UR-3, UR-9, SR-2.4, SR-3.3, SR-4.1, SR-4.2, SR-4.3, DR-1, DR-4, UC-04, UC-09, NFR Usability

## Context

The read side of the v1 contract ([`api_contract.md`](../ui-ux/api_contract.md) §5, §7.3, §7.5) was frozen to make Milestone 3 shippable. That freeze now limits what the SPA can show:

- **History.** `GET /api/v1/transactions/history` is cursor-only, fixed `created_at DESC`, with no `total`, so the SPA can offer only a Next button. Items carry `fromAccountId` / `toAccountId` UUIDs and no direction, counterparty account number, merchant name or merchant category, so a customer cannot tell from a row who they paid.
- **Unscoped staff reads.** A `BANK_STAFF` or `ADMIN_AUDITOR` call without `accountId` returns every ledger transaction and is not audited, unlike the three reports.
- **Audit.** `GET /api/v1/admin/reports/security-audit` cannot filter by actor, account or subject user, and cannot sort. An auditor cannot answer "what happened to this person" (UR-9, DR-4) without scrolling the whole chain.
- **Financial summary.** `financial-summary` collapses the per-day × type × status grain of `v_financial_summary` into one totals object.
- **Risk exposure.** `risk-exposure` returns only flagged profiles in JSON and never selects `account_count`, `total_balance` or `total_overdraft_limit` from `v_risk_exposure`.
- **View flags.** The `v_security_audit` flags match action names the code no longer emits (`auth.lockout` versus `auth.account_locked`). The repository works around this with `OR` clauses.
- **Staff lookup.** Staff lookup accepts an exact account number or user UUID, but not the email address customers actually quote to support staff.

## Options Considered

1. **Keep v1 and aggregate in the browser.** Page through every cursor page client-side to compute totals, sort and chart. This breaks at real volumes, moves money arithmetic into the browser (Rule 04 forbids it), and leaves the audit question unanswered.
2. **Replace cursor pagination with offset pagination everywhere.** This is simple, but breaks exports, the RTM suites and the `S3-13` OpenAPI consumers, and loses the stable keyset paging that append-only tables need while new rows arrive.
3. **Additive contract v1.1.** Add an offset mode, whitelisted sort, filters and fields beside the existing cursor mode, and add read-only analytics endpoints backed by reporting views. Every existing request and response stays valid. Accepted.

## Decision

Option 3. Every change is additive: a v1 client sends the same requests and gets the same fields.

### Pagination modes

- History, the cross-account ledger and security audit MUST accept **either** `cursor` **or** `page`, never both. Both present → `422 ERR_VALIDATION_FAILED`.
- **Cursor mode** (no `page`) is unchanged, including the response envelope and the default order. Exports and the RTM suites keep using it.
- **Offset mode** (`page >= 1`) returns the offset envelope from §5 (`page`, `pageSize`, `total`, `hasMore`). `pageSize` stays `1..100`, default `20`.
- `sort` and `order` (`asc` | `desc`, default `desc`) are accepted in offset mode only. Sort keys MUST be a per-endpoint whitelist enforced by the Zod contract. An unknown key → `422 ERR_VALIDATION_FAILED`. The primary key (`transaction_id` / `audit_id`) MUST be the final tie-breaker, so pages never overlap.
- `total` MUST be computed with the same predicate as the page, in the same statement or snapshot.

### Transaction history v1.1

- **New query parameters:**
  - `sort` ∈ {`createdAt`, `amount`}
  - `minAmount` and `maxAmount`, as ADR 0006 money strings with inclusive bounds; `minAmount > maxAmount` → `422 ERR_VALIDATION_FAILED`
  - `q`, a case-insensitive substring of `referenceNote` or `invoiceReference`, at most 64 characters, matched only within rows the caller may already see
  - `counterpartyAccountNumber`, exact `SIGMA-…` only
  - `userId`, staff and auditor only, which scopes the query to every account that user owns
- **New item fields:**
  - `direction`: `DEBIT` | `CREDIT`, relative to the scoped account, or `null` when no scoped account is a party
  - `counterpartyAccountNumber`
  - `counterpartyMaskedName`: customers get the ADR 0017 mask; staff get `null`, because they use the subject profile
  - `merchantName`
  - `merchantCategory`
- **Customer scoping** is unchanged. A customer still sees only rows that touch their own accounts, and another user's `accountId` still returns `403 ERR_FORBIDDEN_RESOURCE` plus a security audit event (SR-3.3).
- **Staff and auditor reads with neither `accountId` nor `userId`** remain allowed: this is the cross-account ledger of UC-09. Such reads MUST write a fail-closed `admin.ledger_viewed` outbox event carrying the filters, exactly as report views do. If the audit write fails, the read fails.

### Security audit v1.1

- **New filters:**
  - `actorId`
  - `accountId`
  - `subjectUserId`
  - `role`
  - `resourceType`
  - `actionPrefix`, a dot-segment prefix such as `auth.` or `account.`
  - `outcome`, already present
- **Sort** keys: `occurredAt`, `action`, `amount`, `outcome`.
- **`subjectUserId`** selects rows where `actor_id = :userId` **or** `account_id` is one of that user's accounts. The `admin` service resolves the owned account IDs through `AccountGovernancePort` on the `sigma_app` pool. The reporting query receives them as parameters, so `sigma_reporting` keeps its current grants and gains no `accounts_schema` usage (ADR 0003).
- **New read-only fields:**
  - `actorDisplayName`, staff and auditor only, resolved through an `auth` port
  - `accountNumber`, derived from `account_id`
- The hash fields are unchanged. Customers can never reach this route (`403 ERR_FORBIDDEN_ROLE` plus audit).
- A migration MUST correct the `v_security_audit` flag predicates to the emitted action names. The repository `OR` workaround MUST then be removed.

### Analytics read models

- **New reporting views**, readable only by `sigma_reporting`, created by a committed migration, and exported to `schema.sql`:
  - `ledger_schema.v_transaction_facts`: one row per ledger transaction with type, status, amount, fee, `created_at`, merchant category and AML flag. **No PII and no user identifiers.**
  - `risk_schema.v_risk_cycle_trend`: EL, GP, NRP and EAD totals per billing cycle × tier, from `el_nrp_snapshots`.
- **New endpoint `GET /api/v1/admin/analytics/transactions`**, for `BANK_STAFF` and `ADMIN_AUDITOR`. Parameters: `from` and `to` (required) and `granularity` ∈ {`day`, `week`, `month`}, with UTC buckets and ISO weeks. It returns:
  - a time series by type × status;
  - the failure rate;
  - fee income;
  - the AML-flag count;
  - a log-scale amount histogram computed in SQL with `width_bucket`.
- **Changes to the existing reports:**
  - `financial-summary` adds `series[]`, the per-day × type × status rows it already reads.
  - `risk-exposure` adds:
    - an offset-paginated, sortable `profiles` list of every profile, not only the flagged ones;
    - a trust-score histogram in 10-point buckets;
    - exposure by tier;
    - the per-cycle trend;
    - the view columns the repository does not select today.
- **New endpoint `GET /api/v1/accounts/me/analytics`**, for `CUSTOMER` only. Parameters: `from`, `to` and `granularity`. It covers the caller's own accounts only and returns:
  - a balance trend from `account_daily_balances`;
  - inflow and outflow per period;
  - spend by merchant category;
  - top counterparties, masked per ADR 0017.
- **Rules for every analytics endpoint:**
  - Aggregation runs in SQL or with `Money`. Every amount crosses the wire as a `toFixed(4)` decimal string (ADR 0006). Counts are integers, and rates are decimal strings.
  - Every staff analytics read writes the same fail-closed audit row as the existing reports.

### Staff lookup

- `GET /api/v1/admin/accounts` MUST accept exactly one of `accountNumber`, `userId` or `email`.
- `email` is an exact, case-insensitive match. Partial, wildcard and name search stay forbidden.
- Every lookup, including a zero-match one, stays audited as `admin.account_lookup`. For an email lookup the audit row records `filterType: "email"` and the **matched `userId`**, never the email address itself (Rule 02 redaction).

## Consequences

- Positive:
  - The SPA can offer page numbers, sorting, totals, real search, per-person audit history and charts without client-side money arithmetic.
  - Unscoped staff ledger reads become auditable.
  - The audit view flags become truthful.
  - All changes are additive, so existing clients and RTM suites keep passing.
- Negative / accepted cost:
  - Offset pages over append-only tables can shift while new rows arrive. Cursor mode remains for stable traversal and exports.
  - `COUNT(*)` adds query cost, bounded by the existing indexes and the 100-row page cap.
  - Two contract shapes per list endpoint must both stay tested.
- Follow-up work: S4-03 (#160), S4-05 (#162), S4-08 (#165) implement this ADR. `api_contract.md` §5, §7.3, §7.5 and §9 and `openapi.yaml` are updated by those PRs as each endpoint lands.
