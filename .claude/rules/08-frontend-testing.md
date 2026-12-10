---
paths:
  - src/apps/web/**/*.test.ts
  - src/apps/web/**/*.test.tsx
  - src/apps/web/src/testing/**
  - src/apps/web/e2e/**
  - src/packages/ui/**/*.test.tsx
---

# Rule 08: Frontend Testing

## Strategy

| Layer                                             | Test type                 | Tools                             |
| :------------------------------------------------ | :------------------------ | :-------------------------------- |
| Pure logic (`lib/`, formatters, rbac, schemas)    | Unit (`.test.ts`)         | Vitest                            |
| Feature components and hooks with providers       | Integration (`.test.tsx`) | Vitest + Testing Library + MSW v2 |
| Critical journeys (login + MFA, transfer, freeze) | E2E (optional, S3-26)     | Playwright in `src/apps/web/e2e/` |

Integration tests are the primary layer: render a feature, interact as a user, assert what the user sees.

## Locations & Conventions

- Unit and integration tests are colocated: `transfer-form.tsx` + `transfer-form.test.tsx`.
- Suffix `.test.ts(x)` in the web app (the API uses `.spec.ts`).
- Import `describe`, `it`, `expect`, `vi` explicitly from `vitest`; globals are disabled.
- `src/testing/` holds infrastructure only, never test cases:
  - `setup.ts` — MSW lifecycle, Testing Library `cleanup()`, mock resets.
  - `render.tsx` — `renderWithProviders` with a fresh `QueryClient` (`retry: false`, `staleTime: 0`) and a memory router.
  - `msw/server.ts` and `msw/handlers/<context>.ts` — one handler file per backend context.
  - `fixtures/` — users per role and accounts built from `@workspace/api-types` schemas.

## Rules

- Intercept HTTP with MSW. Do not mock `fetch`, the API client, or TanStack Query hooks.
- MSW runs with `onUnhandledRequest: 'error'`; every request needs a handler.
- Handler responses are typed with `components['schemas'][...]`; error handlers return real RFC 9457 bodies with `errorCode` and `requestId`.
- Drive tests with `userEvent`; query by role and accessible name (`getByRole('button', { name: /transfer/i })`), not by test IDs or class names.
- Assert behaviour that matters for the SRS: idempotency header present and reused on retry, submit disabled while pending, `role="alert"` banner shows `errorCode` and `requestId`, staff controls absent for `CUSTOMER`, no balance changes before the server confirms.
- Add an automated accessibility check (`@chialab/vitest-axe` with `axe-core`) to every dialog and form test. Do not use `vitest-axe`; it has been unmaintained since 2022.
- No `it.skip`, no `it.only`, no arbitrary `setTimeout`; use `findBy*` / `waitFor`.
