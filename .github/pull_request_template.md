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
- ADR(s):
- RTM suite:
- Issue: Closes #

<!-- CI fails if "Closes #<number>" is missing for PRs into develop. -->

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
- [ ] `pnpm deps` (after S3-19)
- [ ] `pnpm test:e2e` (HTTP, DB, auth, or money changes)
- [ ] Database schema changed -> `@workspace/database` rebuilt and migration committed
- [ ] Backend API changed -> `docs/ui-ux/openapi.yaml` updated and `@workspace/api-types` regenerated
- [ ] Concurrency-sensitive change -> race test added or updated
- [ ] Money/risk formula changed -> `Money`/domain tests updated with boundary cases

## Standards Checklist

- [ ] Only files owned by the linked issue are changed
- [ ] Business errors use `DomainError` with a code from ADR 0002; no new `ERR_*` invented
- [ ] Convention changed -> rule in `.agents/rules/` and guide in `docs/standards/` updated together; `pnpm agents:sync` run
- [ ] Decision meets the ADR criteria -> ADR added or updated in `docs/adr/`
- [ ] Contradiction between documents found -> reported here, not silently resolved

## Security Checklist

- [ ] No secrets, tokens, OTPs, PII, or raw passwords in logs/errors
- [ ] New endpoint has authentication, RBAC, and DTO validation
- [ ] Financial mutation has idempotency and transaction coverage
- [ ] No cross-module schema or repository access added

## AI Assistance

- [ ] No AI assistance
- [ ] AI-assisted (tool: \_\_\_\_). I reviewed every line, ran the checks above, and take ownership of this change.

## Breaking Changes

- [ ] This PR contains no breaking changes
- [ ] This PR contains breaking changes (describe the migration path below)
