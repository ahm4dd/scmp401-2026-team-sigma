# Rule 04: Frontend Architecture, Type-Safety & RBAC

> **Applies to:** `src/apps/web/**`, `src/packages/ui/**`

Testing rules for the SPA live in Rule 08.

## Stack

Vite 8 · React 19 · TypeScript · React Router 8 · TanStack Query v5 · `openapi-fetch` · React Hook Form · Zod 4 (`@workspace/contracts`) · shadcn/ui on `@base-ui/react` · Tailwind CSS v4 · Vitest 5 · Testing Library · MSW v3. Versions come from the catalog (ADR 0008).

## Feature-Based Organization

```text
src/apps/web/src/
├── app/              # router, providers, layouts, error boundaries — routing only
├── features/{feature}/
│   ├── components/   # optional
│   ├── hooks/        # optional (TanStack Query hooks live here)
│   ├── schemas/      # optional (UI-only extensions of contract schemas)
│   └── {entry}.tsx   # feature entry component
├── components/       # shared by ≥ 2 features
├── hooks/            # shared by ≥ 2 features
├── lib/              # api client, query client, rbac, money/date formatters
├── config/           # env.ts (Zod), app-paths.ts
└── testing/          # renderWithProviders, MSW server/handlers, fixtures — no test cases
```

- A feature usually maps 1:1 to a backend context. **Fold into an existing feature** only if it uses the same backend context, shares the data model, and adds no top-level route. **Create a new feature** if any of these holds: a disjoint backend context, its own top-level route, or it can be removed independently.
- Features MUST NOT import each other (dependency-cruiser `no-cross-feature`). Promote shared code to `components/`, `hooks/`, or `lib/` when a second feature needs it.
- Feature directories are kebab-case; collections plural (`transactions`), workflows singular (`auth`, `transfer`).
- No barrel `index.ts` files under `features/`. No pre-created empty folders.
- Route files are thin. Route paths come from `config/app-paths.ts`.

## Configuration

- `config/env.ts` validates `import.meta.env` with Zod at startup and fails fast.
- Only `VITE_*` variables reach the browser, and every one of them is public. Never put a secret in a `VITE_*` variable.

## API Types & Data Fetching

- Request/response/error types come only from `@workspace/api-types` (`components['schemas'][...]`) or `@workspace/contracts`. Never hand-write an API shape.
- One typed `openapi-fetch` client in `lib/api-client.ts` with `credentials: 'include'`, a middleware that adds `X-CSRF-Token` on unsafe methods, and a parser that turns `application/problem+json` into a typed `ApiProblem`.
- All server state uses TanStack Query. Invalidate the affected query keys after every mutation. Query keys are defined once per feature.
- Never store balances, tokens, or auth state in `localStorage`, `sessionStorage`, IndexedDB, or a persisted store. Session state is derived from `GET /api/v1/auth/me` (or the S3-13 equivalent).
- Table and view state (page, page size, sort, filters, search, active tab, date range) lives in URL search params, parsed with a Zod schema per view through the shared `useTableUrlState` hook. It MUST NOT be held only in component state, a global store, or browser storage. Page and sort changes push a history entry; typing in a filter replaces it; a filter change resets the page (ADR 0016).

## Forms & Money

- React Hook Form + `zodResolver(<schema from @workspace/contracts>)` for every form that submits to the API. A form MAY `.extend()` a contract schema for UI-only fields; it MUST NOT loosen it (ADR 0009).
- Money is a **string** validated as `/^(0|[1-9]\d{0,14})(\.\d{1,2})?$/` and sent as a string. Never `<input type="number">`, `parseFloat`, or `Number()` on money.
- Display money with one shared formatter in `lib/` that takes the API's decimal string; do not do arithmetic in the browser.
- Show field errors from `errors[]` and an RFC 9457 banner with `role="alert"` showing `detail`, `errorCode`, and `requestId`.

## RBAC

- Roles: `CUSTOMER`, `BANK_STAFF`, `ADMIN_AUDITOR`, imported from `lib/rbac.ts`. Never hand-write role strings.
- Use `<RoleGate allowed={[...]}>` for UI and a route guard for routes. Staff/admin controls are hidden from customers; the server enforces the same rule.

## Financial Mutation UX

- Every deposit, withdrawal, transfer, or payment sends `X-Idempotency-Key`. Generate it with `crypto.randomUUID()` **once per user intent** (when the form is submitted the first time) and reuse it for retries of that same submission.
- Disable submit while `isPending`. Do not optimistically update balances; wait for the server and invalidate.
- High-value (`> $2,500`) and destructive actions open an accessible confirmation dialog (`aria-modal="true"`, focus trap, Escape cancels) and run the step-up MFA flow.

## Accessibility (WCAG 2.1 AA)

- Keyboard-operable dialogs, menus, and tables; visible focus; labelled inputs; semantic landmarks; sufficient contrast.
- No color-only status indicators (always pair with text or an icon with a label).

## UI Components (`@workspace/ui`)

- Built on `@base-ui/react` and managed with the shadcn CLI. Base UI uses the `render` prop, not Radix's `asChild`.
- Do not hand-edit generated components without a comment explaining why. No business logic or API calls in `packages/ui`.
