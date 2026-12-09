# 0004 — Idempotency Processing for Financial Mutations

- **Status:** Proposed
- **Date:** 2026-12-09
- **Deciders:** System Architects, Database & Back-End Lead
- **Requirements:** SR-3 preamble (`X-Idempotency-Key`, 24 h window), SR-3.1 duplicate-key clause, NFR Safety (0 double-debits)

## Context

Earlier standards described idempotency twice, inconsistently:

- the request-lifecycle diagram placed an `IdempotencyInterceptor` **before** the controller, outside any transaction;
- the API rules required the idempotency row to be inserted **inside** the financial transaction.

The payload hash was defined as `SHA-256(JSON.stringify(body))`. `JSON.stringify` output depends on key order, so two semantically identical requests can hash differently.

The SRS fixes the header name (`X-Idempotency-Key`), the UUID format, and the 24 h window. It does not fix the status code for a reused key with a different payload. The IETF draft `draft-ietf-httpapi-idempotency-key-header` recommends `422` for that case and `409` for a request still in flight. Team SIGMA chose `409` for the mismatch in the `AGENTS.md` override table.

## Options Considered

1. Interceptor-only, Redis-backed (the boilerplate) — fast, but Redis is not durable and a crash between debit and cache write allows a double-debit. Rejected.
2. Service-only — every use case re-implements header parsing and replay. Duplicated and error-prone. Rejected.
3. Split responsibilities: the HTTP layer parses and replays; the use case inserts the record in its transaction; the database unique constraint is the arbiter. Accepted.

## Decision

**HTTP layer** (`@Idempotent()` decorator + `IdempotencyInterceptor` in `app/`):

1. Require `X-Idempotency-Key` on routes marked `@Idempotent()`. Missing or not a UUID v4 → `400 ERR_IDEMPOTENCY_KEY_INVALID`.
2. Compute `requestHash = SHA-256(method + "\n" + routePath + "\n" + canonicalJson(body))`, where `canonicalJson` follows RFC 8785 (JSON Canonicalization Scheme). Use a maintained library (for example `canonicalize`); do not hand-roll it.
3. Look up a **committed** record for `(userId, method, routePath, key)` that has not expired:
   - same hash → replay the stored status and body, add `Idempotent-Replayed: true`, and do not call the controller;
   - different hash → `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`.
4. Otherwise put `{ key, requestHash }` in the request context (CLS) and continue.

**Use case** (inside `UnitOfWork`, owned by `accounts`):

5. Insert the idempotency row through the `IdempotencyStore` port **in the same transaction** as the balance, journal, and outbox writes, storing `response_status`, `response_body`, and `expires_at = now() + 24h`.
6. The unique constraint on `(user_id, method, path, idempotency_key)` is the source of truth. A concurrent duplicate blocks on the uncommitted row; when the first transaction commits, the duplicate fails with SQLSTATE `23505`. The interceptor then re-reads the committed row and applies step 3.

**Cache**: Redis MAY cache committed responses for fast replay. It MUST NOT be the only record.

**Cleanup**: a scheduled job deletes expired rows. Expired keys behave as new keys.

**Status for payload mismatch**: keep `409` as the working default (per `AGENTS.md`). S3-02 (`#20`) confirms or switches to the IETF-recommended `422`. The concurrency suite must not depend on this choice.

## Consequences

- Positive: zero double-debits even if Redis or the process fails; the hash is stable; the transaction boundary is unambiguous.
- Negative: one extra indexed read per financial request; requires the `canonicalize` dependency in `src/apps/api` (added in S3-19, per the dependency rule).
- Follow-up: S3-11 creates the table and unique constraint; S3-21 implements the interceptor; S3-22 wires the store into `UnitOfWork`; S3-24 tests replay, mismatch, and concurrent duplicates.
