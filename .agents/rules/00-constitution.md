# Rule 00: Team SIGMA Constitution

> **Applies to:** every change (always read).

Project-wide principles and hard rules. Every other rule, standard, and agent instruction MUST comply with this document.

## Normative Language

The key words **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT**, and **MAY** are used as described in [BCP 14](https://www.rfc-editor.org/info/bcp14) (RFC 2119, RFC 8174) when they appear in capitals. "Never" and "always" are equivalent to MUST NOT and MUST.

## Source-of-Truth Precedence

When two documents disagree, the higher one wins:

1. `docs/software_requirements_specification.md` (SRS v2.1) — requirements, limits, formulas, error conditions, RTM
2. Accepted ADRs in `docs/adr/` — binding design decisions (proposed ADRs are the working default)
3. `AGENTS.md` and `.agents/rules/*` — agent-facing rules, loaded identically by every AI tool (ADR 0010)
4. `docs/standards/*` — human-facing engineering guides
5. `docs/architecture/software_architecture_specification.md` — Milestone 2 rationale and diagrams (historical labels allowed)
6. `nestjs-boilerplate/` — local, untracked reference only

Levels 3 and 4 MUST say the same thing. If you find a contradiction between any two documents, **stop, report it, and ask**. Do not silently pick one. The fix lands in the same PR or in a tracked issue.

## Core Principles

- **Library-first:** Reach for a mature library before writing bespoke code. Verify an equivalent does not already exist in the workspace.
- **MVP-first:** Implement only what the current SRS requirement or issue needs. No speculative abstractions or config switches for hypothetical futures.
- **Test-first:** Red → Green → Refactor with Vitest. No implementation before its test, except pure documentation/tooling changes.
- **Functional-first:** Prefer pure functions and immutable data. Isolate side effects (DB, cache, HTTP, queue, clock, randomness) behind ports.
- **Feature-based organization:** Organize by business capability, not by technical layer.
- **Security by default:** Authentication, authorization, validation, idempotency, audit, and PII redaction are part of "done", not follow-up work.
- **Mechanical over manual:** A rule that can be enforced by a linter, dependency-cruiser, a type, a test, or CI SHOULD be. Prose-only rules are a last resort.

## Hard Rules

- `*/domain/` is pure TypeScript. It MAY import only its own context's `domain/`, `shared-kernel/domain/`, and `decimal.js`. No NestJS, Drizzle, Express, bcrypt, pino, `node:*`, or other runtime libraries.
- Money is never a JavaScript `number`. Use the `Money` value object (ADR 0006) and `numeric(19,4)`.
- Contexts never import another context's services, repositories, schemas, or module. Use a port contract or a domain event.
- Every financial mutation is idempotent (ADR 0004) and transactional (ADR 0007). Every ledger transaction writes its outbox event in the same commit.
- Every API error is RFC 9457 Problem Details with an `ERR_*` code from the catalog (ADR 0002). Never invent a code.
- No `any`, `@ts-ignore`, `@ts-expect-error` without a linked issue, or non-null `!` on external data in production code. Use `unknown` and narrow.
- Never commit secrets, `.env`, real customer data, or generated PII. `VITE_*` variables are public; never put secrets in them.
- Never push directly to `main` or `develop`.
- Never change requirements, limits, formulas, or RTM coverage to make an implementation easier. Raise it with the Product Owner.

## AI-Assisted Work

- Agents MUST list the exact files they will create, modify, or delete and wait for human approval before writing.
- Agents MUST NOT generate implementation from memory; read the SRS section, the relevant rule, and the relevant ADR first.
- The human who approves the change owns it. Every commit is made from the teammate's own Git identity.
- Commits MUST NOT credit an AI tool: no AI `Co-authored-by:` trailer (Claude, Codex, Gemini, Copilot, OpenCode, Cursor, or any other) and no "Generated with" line. Agents MUST omit these even when their tool adds them by default. CI rejects them. Disclose AI assistance in the PR template instead.

## Quality Gates

All changes MUST pass before merge:

```bash
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm deps        # once S3-19 creates the workspace
pnpm test:e2e    # when the change touches HTTP, DB, auth, or money
```

Minimum coverage is **85%** lines and branches across `*/domain/` and `*/application/`, enforced by Vitest coverage thresholds.

## Regulatory Baseline

- **DR-1:** exact fixed-point money, banker's rounding.
- **DR-2:** zero-sum double-entry conservation for transfers and payments.
- **DR-3:** KYC before overdraft-enabled Current Accounts; AML flag at `>= $10,000`.
- **DR-4:** tamper-evident audit retention for at least 7 years.
- **SR-1..SR-4:** implement the exact rates, limits, statuses, and error codes in the SRS.

## Industry Baselines

Where the SRS is silent, follow: OWASP ASVS 4.0 Level 2, OWASP API Security Top 10 (2023), RFC 9110 (HTTP semantics), RFC 9457 (problem details), RFC 6901 (JSON Pointer), RFC 8785 (JSON canonicalization), WCAG 2.1 AA, Conventional Commits 1.0.0, and the Twelve-Factor App config principle.
