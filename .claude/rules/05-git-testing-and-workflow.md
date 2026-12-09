# Rule 05: Linting, Testing & Git Workflow

## Branching

- `main` — production-ready milestone releases only. No direct pushes.
- `develop` — integration branch. No direct pushes.
- `feature/<scope>-<topic>`, `fix/<scope>-<topic>`, `docs/<scope>-<topic>`, `test/<scope>-<topic>`, `chore/<scope>-<topic>`.
- Rebase or merge `develop` before opening a PR; resolve conflicts locally.

## Conventional Commits

```text
<type>(<scope>): <imperative lowercase summary>

[optional body: why, formulas, constraints]

[optional footer: Closes #<issue>, Co-authored-by: Name <email>]
```

- Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`, `perf`, `style`.
- Summary max 72 characters, no trailing period.
- Scopes: `auth`, `accounts`, `risk`, `transfers`, `payments`, `admin`, `outbox`, `database`, `api-types`, `ui`, `web`, `standards`, `srs`, `arch`, `tests`, `release`.
- Every PR into `develop` includes `Closes #<issue>` and passes CI.

## Quality Gates

```bash
pnpm lint          # oxlint
pnpm format:check  # oxfmt
pnpm typecheck     # tsc --noEmit, strict, zero any
pnpm test          # Vitest
pnpm deps          # dependency-cruiser (after S3-19)
```

No PR merges with lint, type, or test failures. Minimum coverage is **85%** across `*/domain/` and `*/application/`.

## Test Strategy

| Layer                                                       | Test type                                    | Tool                                 |
| :---------------------------------------------------------- | :------------------------------------------- | :----------------------------------- |
| `domain/`, `application/services/`                          | Unit (`.spec.ts`)                            | Vitest + `@golevelup/ts-vitest`      |
| `presentation/controllers/`, `infrastructure/repositories/` | E2E (`.e2e-spec.ts`)                         | Vitest + Supertest + real PostgreSQL |
| Cross-cutting RTM suites                                    | Integration/concurrency (`/tests/*.spec.ts`) | Vitest + real PostgreSQL             |

- Domain objects are instantiated directly, never mocked.
- Mock ports with `createMock<T>()`.
- E2E data is namespaced with `globalThis.e2ePrefix` to avoid cross-suite contamination.
- No `test.skip`, no hard-coded sleeps. Poll deterministically or call the worker method directly.
- Tests follow Arrange → Act → Assert.
- `src/apps/api/vitest.e2e.config.ts` must include `../../tests/**/*.spec.ts`, so `pnpm --filter api test:e2e` executes the RTM suites against real PostgreSQL/Redis. Keep the unit config (`vitest.config.ts`) database-free.

## Mandatory SRS RTM Suites

Keep these names and map them 1:1 to SRS Section 8:

1. `AuthenticationLogic.spec.ts`
2. `AccountCreationAndRisk.spec.ts`
3. `BalanceInquiry.spec.ts`
4. `DepositAtomic.spec.ts`
5. `WithdrawalAtomic.spec.ts`
6. `TransferAtomic.spec.ts`
7. `PaymentGatewayAtomic.spec.ts`
8. `CredentialRecovery.spec.ts`
9. `AdminRiskReporting.spec.ts`
10. `SecurityAndResilience.spec.ts`

The concurrency suite must prove: two simultaneous `$400` withdrawals against a `$200` balance with a `$500` overdraft produce exactly one `200`, one `422`, and a final balance of `-$200.0000`.

## Definition of Done

- Implementation matches the SRS and the relevant standard.
- Tests cover happy path, boundaries, error codes, and concurrency where relevant.
- No secrets/PII in logs or errors.
- OpenAPI and generated types updated if the API changed.
- Database migration committed and `@workspace/database` rebuilt if the schema changed.
- `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, and `pnpm test` pass.
