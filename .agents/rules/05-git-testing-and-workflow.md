# Rule 05: Git Workflow, Testing & CI

> **Applies to:** every change (always read).

## Branching

- `main` — milestone releases only; receives PRs from `develop`. No direct pushes.
- `develop` — integration branch; receives PRs from work branches. No direct pushes.
- Work branches: `<type>/<kebab-topic>` where `<type>` is `feature`, `fix`, `docs`, `test`, `chore`, `ci`, `refactor`, or `perf`. Prefer `<type>/<scope>-<topic>` (`feature/transfers-ordered-locks`).
- One issue per branch and per PR. Cut branches from `develop`. Rebase on or merge `develop` before opening a PR.

## Conventional Commits

```text
<type>(<scope>): <imperative lowercase summary>

[optional body: why, formulas, constraints]

[optional footer: Closes #<issue>, Co-authored-by: <human teammate> <email>]
```

- Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`, `perf`, `style`, `build`, `revert`.
- Scope is required and comes from: `auth`, `accounts`, `risk`, `transfers`, `payments`, `admin`, `outbox`, `database`, `api-types`, `ui`, `web`, `standards`, `srs`, `arch`, `tests`, `release`, `repo`, `deps`.
- Subject line ≤ 72 characters, lowercase after the colon, no trailing period. `!` after the scope marks a breaking change.
- `Co-authored-by:` is for human teammates only. AI co-author trailers are forbidden (Rule 00) and fail the conventions check.
- CI checks every non-merge commit subject and the PR title with the same pattern.
- Every PR into `develop` includes `Closes #<issue>` (CI checks the PR body), passes CI, and is approved by the ScrumMaster or a System Architect (`CODEOWNERS`).
- `develop` is the GitHub default branch, so `Closes #<issue>` closes the issue when its PR merges into `develop`.

## Issue Lifecycle & Claiming Work (ADR 0011)

The project board's Status field tracks every issue:

| Status         | Meaning                                    | Moved by                                                 |
| :------------- | :----------------------------------------- | :------------------------------------------------------- |
| Backlog        | Captured, not refined                      | Board automation when the issue is added                 |
| Ready          | Refined, unblocked, can be picked up       | ScrumMaster or Product Owner                             |
| In Progress    | Someone is working on it                   | `pnpm issue:start <n>` (assigns you, creates the branch) |
| In Review (PR) | A PR with `Closes #<n>` is open            | Board automation when the PR links the issue             |
| Done           | The PR merged into `develop`; issue closed | Board automation when the issue closes                   |

- Before planning or touching any issue, every person and agent MUST run `pnpm issue:check <n>`. If the issue is assigned to someone else, or is already In Progress or In Review, MUST NOT start it: ask its owner or the ScrumMaster.
- Claim work only with `pnpm issue:start <n>`. Never work on an issue that is not assigned to you.
- Work-in-progress limit: one issue In Progress per person. Finish it, or hand it back, before claiming another.
- To hand an issue back, unassign yourself and set it to Ready with a comment saying what is done.
- CI fails a PR whose linked issue is not assigned to the PR author.

## Test Strategy

| Layer                                                       | Test type          | Location                                   | Tool                                             |
| :---------------------------------------------------------- | :----------------- | :----------------------------------------- | :----------------------------------------------- |
| `domain/`, `application/services/`                          | Unit               | Colocated `*.spec.ts`                      | Vitest + `@golevelup/ts-vitest`                  |
| `presentation/controllers/`, `infrastructure/repositories/` | E2E                | `src/apps/api/src/__tests__/*.e2e-spec.ts` | Vitest + Supertest + real PostgreSQL             |
| SRS RTM / concurrency                                       | Integration        | `/tests/<SuiteName>.spec.ts`               | Vitest + Supertest + real PostgreSQL/Redis       |
| Web features, hooks, `lib/`                                 | Integration / unit | Colocated `*.test.ts(x)` (Rule 08)         | Vitest + Testing Library + MSW                   |
| Browser critical journeys                                   | E2E                | `src/apps/web/e2e/*.spec.ts`               | Playwright + real API/PostgreSQL/Redis (Rule 08) |

- Controllers and repositories have no unit tests; E2E is their coverage.
- Domain objects are instantiated directly, never mocked. Ports are mocked with `createMock<T>()`.
- Services are built with `new Service(...mocks)`. Use `Test.createTestingModule` only when a Nest-provided dependency is unavoidable.
- Shared test infrastructure: `src/apps/api/src/__tests__/unit/factories/mock-factory.ts` (port mocks), `domain-fixtures.ts` (aggregates via factories or `reconstitute`, never via DTOs or the DB), `src/__tests__/setup.ts` (env validation, `globalThis.e2ePrefix`).
- Import `describe`, `it`, `expect`, `vi` explicitly from `vitest`; globals are disabled.
- E2E data is namespaced with `globalThis.e2ePrefix`. E2E suites connect as `sigma_app_login` (Rule 03) and never delete rows the app role cannot delete.
- Arrange → Act → Assert. No `test.skip`/`it.only`, no sleeps. Poll deterministically or call the worker method directly (`processBatch()`).
- Boundary cases are mandatory for every limit: `$500.00` vs `$500.01`, `$100.00` vs `$99.99`, `$2,500.00` vs `$2,500.01`, `$10,000.00` vs `$9,999.99`, and Trust Score tier edges (`T = 75` vs `74`, `50` vs `49`, `30` vs `29`).

## Vitest Configuration (S3-19)

- `src/apps/api/vitest.config.mts` — unit only (`src/**/*.spec.ts`), no database. Coverage `thresholds` of 85% lines and branches on `src/modules/**/domain/**` and `src/modules/**/application/**`; `pnpm test` fails below it.
- `src/apps/api/vitest.e2e.config.mts` — includes `src/__tests__/**/*.e2e-spec.ts` **and `../../../tests/**/\*.spec.ts`** (from `src/apps/api`, three levels up is the repository root). `pnpm --filter api test:e2e` therefore runs the RTM suites against real PostgreSQL and Redis.

## Mandatory SRS RTM Suites

These names map 1:1 to SRS §8 and are exempt from the kebab-case file rule:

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

Each suite's top-level `describe` names its UR and SR IDs with a lowercase-first title, so it passes `vitest/prefer-lowercase-title` (for example `describe('withdrawal (UR-5, SR-3.1)', ...)`). The concurrency suite MUST prove: two simultaneous `$400` withdrawals against a `$200` balance with a `$500` overdraft produce exactly one `201`, one `422 ERR_INSUFFICIENT_FUNDS`, and a final balance of `-200.0000`.

## Continuous Integration

`.github/workflows/ci.yml` runs on PRs and pushes to `main`/`develop`; `conventions.yml` runs on PRs (including title/body edits) via `.github/scripts/check-conventions.sh`:

| Job           | Checks                                                                                                                                      |
| :------------ | :------------------------------------------------------------------------------------------------------------------------------------------ |
| `standards`   | JSON and Compose validity, `pnpm agents:check`, root `oxfmt --check` (docs included), dependency audit (no critical)                        |
| `conventions` | Branch name, PR title, commit subjects, `Closes #` in PR body, linked issue assigned to the PR author; PRs into `main` only from `develop`  |
| `quality`     | lint, format, typecheck, `deps`, build, unit tests with coverage thresholds                                                                 |
| `contract`    | Re-export `openapi.yaml` from code, regenerate `@workspace/api-types`, fail on any diff (ADR 0009)                                          |
| `e2e`         | `db:bootstrap` (login roles), `db:migrate` as the migrator (never `db:push`), then `test:e2e`, including RTM suites, as the app login role  |
| `web-e2e`     | `db:bootstrap`, `db:migrate`, `db:seed`, then the Playwright browser journeys (Rule 08) against the built API running as the app login role |

CodeQL (`.github/workflows/codeql.yml`) provides SAST. Dependabot opens weekly `chore(deps)` PRs against `develop`.

## Definition of Done

- Implementation matches the SRS, the relevant ADR, and the relevant rule.
- Tests cover happy path, boundaries, error codes, and concurrency where relevant.
- No secrets or PII in logs or errors.
- OpenAPI and generated types updated if the API changed.
- Migration committed and `@workspace/database` rebuilt if the schema changed.
- All CI jobs green. PR template fully filled in, including SRS/RTM traceability and AI-assistance disclosure.
