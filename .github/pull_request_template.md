<!--
Fill out every section. Empty or placeholder PRs will be sent back for an update.
-->

## Summary

<!-- One or two sentences: what changes and why. -->

## Type of Change

- [ ] `feat` — new feature
- [ ] `fix` — bug fix
- [ ] `refactor` — internal restructuring, no behavior change
- [ ] `perf` — performance improvement
- [ ] `docs` — documentation only
- [ ] `test` — test-only change
- [ ] `chore` — build, tooling, dependencies
- [ ] `ci` — pipeline or automation change

## Scope

- [ ] `src/apps/api`
- [ ] `src/apps/web`
- [ ] `src/packages/database`
- [ ] `src/packages/api-types`
- [ ] `src/packages/ui`
- [ ] `tests/`
- [ ] Tooling / CI / docs

## Requirements Traceability

<!-- Link the SRS requirement(s) and RTM suite(s) this PR implements or verifies. -->

- SRS:
- RTM suite:
- Issue: `Closes #<issue>`

## Changes

-
-

## Verification

<!-- Commands run, manual checks, screenshots for UI. -->

- [ ] `pnpm lint`
- [ ] `pnpm format:check`
- [ ] `pnpm typecheck`
- [ ] `pnpm test`
- [ ] Database schema changed -> `@workspace/database` rebuilt and migration committed
- [ ] Backend API changed -> `docs/ui-ux/openapi.yaml` updated and `@workspace/api-types` regenerated
- [ ] Concurrency-sensitive change -> race test added or updated
- [ ] Money/risk formula changed -> `Money`/domain tests updated

## Security Checklist

- [ ] No secrets, tokens, OTPs, PII, or raw passwords in logs/errors
- [ ] New endpoint has authentication, RBAC, and DTO validation
- [ ] Financial mutation has idempotency and transaction coverage
- [ ] No cross-module schema or repository access added

## Breaking Changes

- [ ] This PR contains no breaking changes
- [ ] This PR contains breaking changes (describe the migration path below)
