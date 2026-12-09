---
paths:
  - src/apps/web/**
  - src/packages/ui/**
---

# Rule 04: Frontend Architecture, Type-Safety & RBAC

## Stack

Vite · React 19 · TypeScript · React Router · TanStack Query · React Hook Form · Zod · shadcn/ui on `@base-ui/react` · Tailwind CSS · Vitest · Testing Library · MSW.

## Feature-Based Organization

```text
src/apps/web/src/
├── app/              # router, providers, layouts
├── features/         # business modules, typically 1:1 with backend contexts
│   └── {feature}/
│       ├── components/
│       ├── hooks/
│       ├── schemas/  # Zod form schemas
│       └── {entry}.tsx
├── components/       # cross-feature shared components
├── hooks/            # cross-feature shared hooks
├── lib/              # api client, query client, rbac, formatters
├── config/           # env schema, centralized route paths
└── testing/          # renderWithProviders, MSW handlers, fixtures
```

- Route files are thin; business logic lives in `features/`.
- No barrel files under `features/`; import from source directly.
- Route paths come from `config/app-paths.ts`, not hard-coded strings.
- Promote a component to `src/components/` only when at least two features need it.

## API Types and Data Fetching

- Import request/response/error types only from `@workspace/api-types`, generated from the committed OpenAPI contract.
- Use TanStack Query hooks for all server state. Never copy API response shapes by hand.
- Use `openapi-fetch` or a typed fetch wrapper with `credentials: 'include'`.
- Invalidate the affected query keys after every mutation.
- No mock balances or fake auth state in `localStorage` or any persisted client store.

## Forms and Validation

- React Hook Form + Zod for all forms.
- Validate money as a **string** with at most two decimal places; send strings to the API.
- Never use browser `number` inputs for money without string parsing.
- Show field-level errors and an RFC 9457 `detail` banner with `role="alert"`.

## RBAC

- Roles: `CUSTOMER`, `BANK_STAFF`, `ADMIN_AUDITOR`.
- Use a shared `<RoleGate allowed={[...]}>` component or the equivalent route guard. Never hand-write role strings in components.
- Staff/admin controls (freeze, reports, exports) must be hidden or disabled for customers, and the server must enforce the same rule.

## Financial Mutation UX

- Every deposit, withdrawal, transfer, or payment attaches `X-Idempotency-Key: crypto.randomUUID()`.
- Disable submit while `isPending`; do not create a new idempotency key on retry of the same form submission.
- Destructive/high-value actions (`> $2,500`) open an accessible confirmation dialog (`aria-modal="true"`, focus trap, Escape to cancel).
- Render the RFC 9457 `errorCode` and `requestId` in the error banner so support can correlate logs.
- Do not optimistically update balances; rely on server confirmation and query invalidation.

## Accessibility (WCAG 2.1 AA)

- Keyboard-operable dialogs, menus, and tables.
- Visible focus states, sufficient contrast, labelled inputs, and semantic landmarks.
- No color-only status indicators.
- Test critical flows with Testing Library; add axe checks where practical.

## UI Components

- `packages/ui` components are built on `@base-ui/react` and managed with the shadcn CLI.
- Base UI uses the `render` prop, not Radix's `asChild`.
- Do not hand-edit generated shadcn components without a documented reason.
