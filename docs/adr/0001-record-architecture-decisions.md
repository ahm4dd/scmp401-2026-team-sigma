# 0001 — Record Architecture Decisions

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** Team SIGMA (ScrumMaster, System Architects)
- **Requirements:** NFR Organizational (CI/CD & Quality Gates), Milestone 3 traceability

## Context

Six engineers and several AI coding agents work in parallel. Decisions were previously spread across the SRS implementation notes, the Milestone 2 architecture specification, `docs/standards/technology-choices.md`, and chat history. When documents disagreed, agents chose whichever file they read first, which caused drift.

## Options Considered

1. Keep decisions inline in `technology-choices.md` — one long file, no per-decision status or history.
2. One ADR file per decision in `docs/adr/`, MADR-style, with explicit status and precedence.

## Decision

Team SIGMA MUST record significant decisions as ADRs in `docs/adr/` using the template in [`README.md`](./README.md). Accepted ADRs outrank the engineering standards and the agent rules; the SRS outranks ADRs. `technology-choices.md` remains the baseline record of the original stack.

## Consequences

- Positive: one place to find why a rule exists; reviewers can reject drift by pointing at an ADR.
- Negative: a small writing cost for each significant change.
- Follow-up: rules and standards cite ADR numbers instead of restating rationale.
