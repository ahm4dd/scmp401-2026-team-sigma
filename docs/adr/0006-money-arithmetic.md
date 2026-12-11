# 0006 — Money Arithmetic and the `Money` Value Object

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** System Architects, Database & Back-End Lead
- **Requirements:** DR-1, SR-2.2, SR-2.3, SR-2.4, SR-3.1–SR-3.5

## Context

DR-1 requires exact fixed-point arithmetic with banker's rounding. The earlier `Money` example had three defects:

1. It called `Decimal.set(...)`, which changes decimal.js settings for **every** module in the process, including libraries.
2. It used `precision: 20`. Portfolio-level sums and `PD × EAD × LGD` products for the risk report can need more significant digits than one `numeric(19,4)` value.
3. It always threw `ERR_INVALID_AMOUNT`, but the SRS requires `ERR_INVALID_DEPOSIT_AMOUNT` for deposits (SR-3.2) — and it threw an HTTP-layer exception from domain code (see ADR 0002).

The boilerplate's own `Money` value object parses with `Number.parseFloat` and defaults to `CNY`. It must never be copied.

## Options Considered

1. Integer minor units (`bigint` cents) — exact, but SR-2.3 interest and SR-2.4 risk values need sub-cent precision, and storage is `numeric(19,4)`.
2. `decimal.js` with a private configured clone and an immutable `Money` value object.

## Decision

Option 2.

- `Money` MUST live in `src/apps/api/src/shared-kernel/domain/value-objects/money.vo.ts` and is the only way business code touches amounts.
- It MUST use a private clone: `const D = Decimal.clone({ precision: 34, rounding: Decimal.ROUND_HALF_EVEN })`. 34 digits matches IEEE 754 decimal128. Code MUST NOT call `Decimal.set`.
- `Money` is immutable. It wraps a private `#value` and exposes business operations (`plus`, `minus`, `times(rate: string)`, comparisons, `isNegative`). No setters, no `valueOf()` that returns a `number`.
- Construction:
  - `Money.fromDb(value: string)` — trusts a `numeric(19,4)` string from PostgreSQL.
  - `Money.parsePositiveAmount(value: string, invalidCode: ErrorCode)` — client input. Accepts only `/^(0|[1-9]\d{0,14})(\.\d{1,2})?$/` (no sign, no exponent, at most 15 integer digits and 2 decimals) and value `> 0`. Otherwise throws `DomainError(invalidCode)`. Callers pass `ERR_INVALID_AMOUNT` or `ERR_INVALID_DEPOSIT_AMOUNT` as the SRS requires.
- Output: `toDb()` and the API representation both return `toFixed(4)` strings (for example `"1250.0000"`).
- Rates (`0.025`, PD, LGD) are decimal **strings** defined as named constants in the owning domain, never `number` literals used in arithmetic.
- Intermediate results keep full precision. Rounding to 4 decimal places with `ROUND_HALF_EVEN` happens once, at the documented boundary (persisting, or the final value of a formula).

## Consequences

- Positive: no global side effects; exact risk math; the right SRS error code per use case.
- Negative: callers must pass an error code. This is deliberate: it keeps the SRS mapping visible at the call site.
- Open question for S3-02: whether credited interest (SR-2.3) is rounded to cents (2 dp) before posting or stored at 4 dp. Until decided, store at 4 dp and flag it in the PR.
