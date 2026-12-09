# Team SIGMA — Claude Code Entry Point

Read and obey [`AGENTS.md`](./AGENTS.md) first. It is the universal constitution for every AI assistant in this repository, including the source-of-truth precedence and the rule-routing table.

Claude Code loads the path-scoped rules under `.claude/rules/` automatically:

- `00-constitution.md` — precedence, RFC 2119 language, principles, hard rules, AI-assisted work (always loaded)
- `01-monorepo-and-ddd.md` — package boundaries, opt-in DDD, progressive layering, DI contract, shared-kernel
- `02-api-rfc9457-and-durability.md` — `/api/v1`, RFC 9457, idempotency, ETag, sessions, CSRF, logging
- `03-drizzle-and-banking-math.md` — schema ownership, roles, `Money`, transactions, locking, outbox
- `04-frontend-rbac-and-types.md` — Vite SPA, TanStack Query, generated API types, RBAC UI
- `05-git-testing-and-workflow.md` — branches, commits, test strategy, RTM suites, CI (always loaded)
- `06-banking-invariants-and-error-codes.md` — error model, allowed codes, invariants, open SRS questions
- `07-contracts-and-docs.md` — SRS/SAS change control, ADRs, OpenAPI/SQL contracts, doc style
- `08-frontend-testing.md` — Vitest + Testing Library + MSW rules for the SPA

Decisions and their rationale live in [`docs/adr/`](./docs/adr/).

If `docs/local/` exists, read the relevant local execution prompt before implementing. That directory is gitignored and is not part of the committed repository.

Before writing code or documentation, state the exact files you plan to create, modify, or delete and wait for approval. Do not generate implementation from memory. When documents disagree, follow the precedence in Rule 00 and report the conflict.
