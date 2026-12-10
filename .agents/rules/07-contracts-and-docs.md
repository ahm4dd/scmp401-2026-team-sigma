# Rule 07: Contracts, Specifications & Documentation

> **Applies to:** `docs/**`, `AGENTS.md`, `CLAUDE.md`, `README.md`, `.agents/**`, agent config (`opencode.json`, `.gemini/**`, `.claude/**`)

## Document Roles

| File / folder                                               | Role                                | Changed by                                                                     |
| :---------------------------------------------------------- | :---------------------------------- | :----------------------------------------------------------------------------- |
| `docs/software_requirements_specification.md`               | Requirements contract (graded, M1)  | Product Owner approval only; add a revision-history row                        |
| `docs/architecture/software_architecture_specification.md`  | Architecture rationale (graded, M2) | System Architects; add a revision-history row; notes over rewrites             |
| `docs/architecture/*.drawio` + `*.png`                      | Diagram source + export             | Commit both together; the PNG must be re-exported from the source              |
| `docs/adr/NNNN-*.md`                                        | Binding decisions                   | Any engineer via PR; accepted by ScrumMaster or System Architect               |
| `docs/standards/*.md`                                       | Human engineering guides            | Must match `.agents/rules/*` in the same PR                                    |
| `docs/database/schema.sql`, `seed.sql`, `acid_transfer.sql` | Database contract (S3-11, S3-12)    | Generated from / verified against Drizzle migrations                           |
| `docs/ui-ux/openapi.yaml`                                   | HTTP contract (S3-13)               | `pnpm openapi:export` from Zod contracts (ADR 0009); api-types regenerated too |
| `docs/local/`                                               | Local-only prompts (gitignored)     | Never committed                                                                |

## Rules

- Never change a requirement, limit, formula, error condition, or RTM row in the SRS without Product Owner approval recorded in the PR. Implementation notes MAY be added if they say "no requirement changed".
- Graded deliverables (SRS, SAS) are excluded from automatic formatting so their diffs stay reviewable. Edit them by hand; keep tables readable.
- A change to a rule in `.agents/rules/` MUST update the matching section of `docs/standards/` (and vice versa) in the same PR.
- Agent configuration has one source, `.agents/` (rules, skills, `ignore`). Never hand-edit the generated files (`AGENTS.md` import block, `CLAUDE.md`, `opencode.json`, `.gemini/settings.json`, `.geminiignore`, `.claude/settings.json`, `.claude/skills/`); run `pnpm agents:sync`. Never add tool-specific instructions (`GEMINI.md`, `AGENTS.override.md`, `.claude/rules/`, nested `AGENTS.md`/`CLAUDE.md`). `pnpm agents:check` enforces this in CI ([ADR 0010](../../docs/adr/0010-tool-neutral-agent-instructions.md)).
- A design decision that meets the ADR criteria in `docs/adr/README.md` MUST land as an ADR before or with the code.
- `openapi.yaml` and `schema.sql` are contracts: changes require the coordination named in the owning issue and a note in the PR describing consumer impact.
- Every OpenAPI operation documents its RFC 9457 problem responses and the `ERR_*` codes it can return. Money fields are `type: string` with a decimal `pattern`.
- `schema.sql` must match the committed Drizzle migrations; it includes roles, grants, and `REVOKE`s (ADR 0003).
- Use relative links between docs. Use the SRS IDs (`UR-n`, `SR-n.n`, `DR-n`, `UC-nn`) when referencing requirements.
- Do not add `TODO` text to committed docs without an issue number.
- Do not cite archived or deleted standards; git history is the archive.

## Writing Style

- English; second person or imperative for rules; RFC 2119 keywords in capitals for normative statements.
- One topic per section; prefer tables for mappings and checklists for procedures.
- Code examples MUST compile against the documented stack and follow the rules they illustrate (no `number` money, no `HttpException` in domain examples).
