# Architecture Decision Records

**Team SIGMA — SCMP 401**

This folder holds the architecture decision records (ADRs) for the banking system. An ADR records one significant decision: its context, the options considered, the choice, and its consequences. Format: a lightweight [MADR](https://adr.github.io/madr/) variant.

## Precedence

ADRs sit between the requirements and the engineering standards:

1. `docs/software_requirements_specification.md` (SRS) — **what** the system must do
2. Accepted ADRs in this folder — **binding decisions** on how
3. `AGENTS.md`, `.agents/rules/*`, `docs/standards/*` — day-to-day rules derived from 1 and 2
4. `docs/architecture/software_architecture_specification.md` — Milestone 2 rationale and diagrams
5. `nestjs-boilerplate/` — local reference only

An ADR never changes a requirement. If a decision would require an SRS change, stop and raise it with the Product Owner.

`docs/standards/technology-choices.md` is the baseline record for the stack chosen before this folder existed (Drizzle, Vite, Base UI, Turborepo, Vitest, oxlint). Changing any of those choices requires a new ADR here.

## Index

| ADR                                                         | Title                                                    | Status   |
| :---------------------------------------------------------- | :------------------------------------------------------- | :------- |
| [0001](./0001-record-architecture-decisions.md)             | Record architecture decisions                            | Accepted |
| [0002](./0002-error-model-and-error-codes.md)               | Error model: `DomainError`, `ProblemException`, catalog  | Accepted |
| [0003](./0003-database-roles-and-schema-isolation.md)       | Database roles and schema-isolation enforcement          | Accepted |
| [0004](./0004-idempotency-processing.md)                    | Idempotency processing for financial mutations           | Accepted |
| [0005](./0005-outbox-worker-and-audit-hash-chain.md)        | Outbox worker and audit hash chain                       | Accepted |
| [0006](./0006-money-arithmetic.md)                          | Money arithmetic and the `Money` value object            | Accepted |
| [0007](./0007-concurrency-control-for-ledger-writes.md)     | Concurrency control for ledger writes                    | Accepted |
| [0008](./0008-runtime-and-dependency-baseline.md)           | Runtime and dependency version baseline                  | Accepted |
| [0009](./0009-zod-contracts-and-openapi.md)                 | Zod contracts, Standard Schema validation, and OpenAPI   | Accepted |
| [0010](./0010-tool-neutral-agent-instructions.md)           | Tool-neutral agent instructions                          | Accepted |
| [0011](./0011-issue-lifecycle-and-board-automation.md)      | Issue lifecycle and board automation                     | Accepted |
| [0012](./0012-double-entry-ledger-and-gl-accounts.md)       | Double-entry ledger enforcement and internal GL accounts | Accepted |
| [0013](./0013-separation-of-duties-admin-auditor.md)        | Separation of duties for `ADMIN_AUDITOR`                 | Accepted |
| [0014](./0014-mfa-re-enrolment-after-recovery.md)           | MFA re-enrolment after recovery                          | Proposed |
| [0015](./0015-account-freeze-blocks-owner-login.md)         | Account freeze blocks the owner's login                  | Proposed |
| [0016](./0016-read-model-and-reporting-contract-v1-1.md)    | Read-model and reporting contract v1.1                   | Proposed |
| [0017](./0017-masked-payee-resolution-and-beneficiaries.md) | Masked payee resolution and saved beneficiaries          | Proposed |
| [0018](./0018-recharts-for-data-visualisation.md)           | Recharts for data visualisation in the SPA               | Proposed |
| [0019](./0019-pdfmake-report-rendering.md)                  | pdfmake for server-side report rendering                 | Proposed |

## Statuses

- **Proposed** — written and under review. Rules that cite a proposed ADR are the working default; an agent follows them but treats the decision as open to the reviewer.
- **Accepted** — approved by the ScrumMaster or a System Architect. Binding.
- **Superseded by NNNN** — replaced; kept for history. Never delete an ADR.
- **Rejected** — considered and declined; kept so the question is not re-litigated.

A proposed ADR becomes accepted when the PR that introduces it is approved by the ScrumMaster or a System Architect. Update the status line and the index in that PR.

## Process

1. Copy the template below to `NNNN-kebab-case-title.md` with the next free number.
2. Fill every section. Name the SRS requirement(s) the decision serves.
3. Open a PR with the `docs(arch): ...` commit scope. One decision per ADR.
4. If the decision changes a rule, update the rule and the standard in the **same PR**.

## When an ADR Is Required

- Adding, removing, or replacing a framework, database, queue, or other runtime dependency in a shared package
- Changing the schema layout, database roles, or transaction model
- Changing a security control (authentication, session, CSRF, encryption, audit retention)
- Changing the HTTP contract conventions (error shape, idempotency, versioning, pagination)
- Introducing a new architectural layer, module, or cross-context port pattern

## Template

```markdown
# NNNN — Title

- **Status:** Proposed | Accepted | Superseded by NNNN | Rejected
- **Date:** YYYY-MM-DD
- **Deciders:** names and roles
- **Requirements:** SRS IDs (e.g. SR-3.4, DR-2)

## Context

What forces are at play? What problem must be solved? Cite the SRS.

## Options Considered

1. Option A — one-line summary
2. Option B — one-line summary

## Decision

The chosen option, stated in RFC 2119 terms (MUST / SHOULD / MAY).

## Consequences

- Positive:
- Negative / accepted cost:
- Follow-up work (issue IDs):
```
