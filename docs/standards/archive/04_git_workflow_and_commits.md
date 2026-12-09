# 04. Git Workflow, Branching & Conventional Commits Specification

Your Git commit graph is directly audited for **10 Marks** in Milestone 3 (and 25 Marks in Milestone 1). Both human engineers and AI agents MUST obey these rules.

---

## 1. Branching Policy & Protection
* **`main`:** Production-ready Milestone releases ONLY. Protected — NO direct pushes. Receives PRs exclusively from `develop`.
* **`develop`:** Integration branch. Protected — NO direct pushes. Receives PRs exclusively from `feature/*`, `fix/*`, `docs/*`, `test/*`, or `chore/*` branches.
* **Branch Naming Format:** `<type>/<short-kebab-topic>`
  * Examples: `feature/db-erd-3nf`, `feature/prototype-auth-risk`, `fix/transfer-lock-order`, `docs/standards-agents`, `test/concurrent-withdrawal`

---

## 2. Strict Conventional Commits Grammar

Every commit message MUST follow the **Conventional Commits v1.0.0** specification:

```text
<type>(<scope>): <imperative lowercase summary (max 72 chars, no trailing period)>

[optional body explaining WHY the change was made, key formulas/constraints, and affected files]

[optional footers: Closes #<issue>, Co-authored-by: Name <email>]