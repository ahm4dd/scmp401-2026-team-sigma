# 0011 — Issue Lifecycle and Board Automation

- **Status:** Proposed
- **Date:** 2026-12-10
- **Deciders:** ScrumMaster, System Architects
- **Requirements:** none (engineering process); Rule 05

## Context

The team tracks work on the GitHub Project "@ahm4dd's scmp401" with a Status field: Backlog, Ready, In Progress, In Review (PR), Done. The board did not reflect reality:

- GitHub closes an issue from `Closes #n` only when the PR merges into the **default branch**. The default branch was `main`, but every PR merges into `develop`, so issues stayed open and never reached Done without manual work.
- The "Pull request linked to issue" automation was off, so issues never moved to In Review.
- Nothing set In Progress or recorded who was working on an issue. Issues were worked on without an assignee, and nothing stopped two people (or two AI agents) from starting the same issue.

## Options Considered

1. Keep `main` as the default branch and add a workflow that closes linked issues when a PR merges into `develop`.
2. Make `develop` the default branch, which is common for teams that integrate on `develop`, so GitHub's own `Closes #n` handling works.
3. Move statuses with a GitHub Action using a personal access token, because the built-in `GITHUB_TOKEN` cannot write to a user-owned Project.
4. Move statuses with the board's built-in automations, plus a claim command that runs with each person's own `gh` login.

## Decision

Options 2 and 4.

- `develop` is the default branch. `main` still receives release PRs from `develop` only.
- Board automations (configured in the project UI, which has no API for them):
  - Item added → Backlog
  - Pull request linked to issue → In Review (PR)
  - Item closed → Done
  - Pull request merged → Done
- `pnpm issue:check <n>` (`.github/scripts/issue.mjs`) prints the owner and status. It fails when the issue is closed, assigned to someone else, or In Progress/In Review without you.
- `pnpm issue:start <n>` runs the same check and enforces a work-in-progress limit of one In Progress issue per person. It then assigns you, sets In Progress, and creates the issue's "Branch name" from `origin/develop`.
- The conventions check fails a PR whose linked issue is not assigned to the PR author. It reads issues with the workflow's `issues: read` token.
- Every agent runs `issue:check` before planning and stops on a conflict (`AGENTS.md` §7, §9).

## Consequences

- Done and In Review need no manual steps. In Progress is one command, which also creates the branch.
- No secrets are stored. Each teammate runs `gh auth refresh -s project` once so `issue:start` can edit the board.
- Ready stays a human decision (ScrumMaster or Product Owner). `issue:start` warns, but does not refuse, when an issue is still in Backlog.
- The assignee check runs when the PR is opened, edited, or pushed. Assigning the issue later requires re-running the check.
- Fresh clones and new PRs default to `develop`, which matches Rule 05.
- The project number and owner are constants in `issue.mjs`. Moving to another board means changing them there.
