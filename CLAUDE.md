# Team SIGMA — Claude Code Entry Point

Read and obey [`AGENTS.md`](./AGENTS.md) first. It is the universal constitution for every AI assistant in this repository.

Then load the path-scoped rules under `.claude/rules/`:

- `00-constitution.md` — project-wide principles and hard rules
- `01-monorepo-and-ddd.md` — package boundaries, opt-in DDD, progressive layering
- `02-api-rfc9457-and-durability.md` — `/api/v1`, RFC 9457, idempotency, ETag, auth
- `03-drizzle-and-banking-math.md` — multi-schema Drizzle, `Money`, locking, outbox
- `04-frontend-rbac-and-types.md` — Vite, TanStack Query, generated API types, RBAC UI
- `05-git-testing-and-workflow.md` — Vitest, RTM suites, branches, commits
- `06-banking-invariants-and-error-codes.md` — banking invariants; the canonical `ERR_*` catalog is owned by S3-02 (`#20`)

If `docs/local/` exists, read the relevant local execution prompt before implementing. That directory is gitignored and is not part of the committed repository.

Before writing code, state the exact files you plan to create or modify and wait for approval. Do not generate implementation from memory. The SRS and the standards under `docs/standards/` outrank the local `nestjs-boilerplate/` reference whenever they disagree.
