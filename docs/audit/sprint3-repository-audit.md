# Sprint 3 Repository Audit (`S3-27` / Issue `#45`)

**Project:** Secure Web-Based Banking System (`scmp401-2026-team-sigma`)
**Deliverable:** `S3-27` — audit of the Git commit graph, the `.drawio` + `.png` diagram pairs, and PR reviews
**Snapshot:** `develop` at `fa02e47` (after PR #154), 2026-12-13
**Status:** Audit record. It changes no requirement, code, contract, or setting; the findings in §5 are for the ScrumMaster and System Architects to decide.

---

## 1. Result

| Acceptance criterion (`#45`)                        | Result                                                                                                                                                                                                     |
| :-------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All 6 accounts have active commits/PRs in `develop` | **Met, with two caveats.** All six accounts appear in the `develop` history, but one account has a single commit and one PR to `main` (F1), and one person's commits sit under a second GitHub login (F2). |
| All `.drawio` + `.png` pairs exist                  | **Met, with one recorded exception.** 26 pairs are complete and consistent; the SRS use-case diagram has its `.png` committed but its `.drawio` is local-only (F4).                                        |
| PR reviews (title of the issue)                     | **Gap found.** 52 of 66 PRs merged into `develop` carry no approving review, although the `develop` ruleset requires one; one account can bypass it (F3).                                                  |

Dependencies `S3-20` (#41), `S3-25` (#44) and `S3-26` (#42) are closed.

---

## 2. Scope and Method

- **The six accounts** are the repository's six collaborators, read from `GET /repos/{owner}/{repo}/collaborators`: `ahm4dd`, `BavinnK`, `Honyar55`, `Natheerjaff`, `lawand2233`, `ahmadAdilData`. The repository documents state a team of six engineers ([`technology-choices.md`](../standards/technology-choices.md)) but do not name the accounts, so this roster is an assumption.
- **Commits** are attributed by GitHub login (the `author.login` the API resolves from the commit email), not by the free-text author name. Counts cover all 246 commits reachable from `develop`: 153 non-merge (including the root commit, which has no parent), 93 merge.
- **PRs** are all 84 pull requests in the repository: 66 into `develop`, 18 into `main`. Reviews are the review objects GitHub records on those PRs. Bot reviews are excluded.
- **Diagram pairs** are checked on the files tracked in Git at the snapshot: same-stem `.drawio` and `.png`, and whether both were last changed in the same commit (the [Rule 07](../../.agents/rules/07-contracts-and-docs.md) requirement that the PNG is re-exported from the source).
- Section 6 lists the commands, so every number can be reproduced.

---

## 3. Account Activity

### 3.1 Commits and pull requests

| Account         | Commits on `develop` (non-merge) | First → last commit     | PRs into `develop` | PRs into `main` | Approving reviews given |
| :-------------- | -------------------------------: | :---------------------- | -----------------: | --------------: | ----------------------: |
| `ahm4dd`        |                               99 | 2026-11-11 → 2026-12-13 |                 50 |               8 |                      12 |
| `BavinnK`       |                               23 | 2026-11-11 → 2026-12-11 |                  5 |               2 |                       1 |
| `Honyar55`      |                               10 | 2026-11-11 → 2026-12-12 |                  3 |               3 |                       2 |
| `Natheerjaff`   |                                7 | 2026-11-11 → 2026-12-12 |                  2 |               3 |                       0 |
| `lawand2233`    |                                1 | 2026-11-11              |                  6 |               1 |                       0 |
| `ahmadAdilData` |                                1 | 2026-11-11              |                  0 |               1 |                       2 |
| `lawand55` (*)  |                               12 | 2026-12-12 → 2026-12-13 |                  0 |               0 |                       0 |

(\*) Not one of the six collaborators; see F2. The 93 merge commits are not counted above; 92 are authored by `ahm4dd` and one by `Natheerjaff`. `ahm4dd`'s 99 include the root commit.

81 of the 84 PRs are merged and 3 were closed unmerged (all three into `main` on 2026-11-11); none is open. All 66 PRs into `develop` were merged by `ahm4dd`.

### 3.2 What each account contributed

| Account         | Evidence on `develop`                                                                                                                                                                                                                 |
| :-------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ahm4dd`        | Workspace, CI, ADRs, rules, auth, risk, hardening and test work; opened 50 PRs and merged all 66 PRs into `develop`; 12 approvals on teammates' PRs.                                                                                  |
| `BavinnK`       | Database: ERDs, `schema.sql`, seed, ACID transfer script, data dictionary and 3NF proof (PRs #61, #62, #64, #101, #102).                                                                                                              |
| `Honyar55`      | Accounts, transfers, payments, admin and outbox modules; OpenAPI/api-types tooling (PRs #109, #114, #119); approvals on PRs #59 and #60.                                                                                              |
| `Natheerjaff`   | SRS requirements text (UR-1…UR-9, merged through PRs into `main`), and the seeded personas and the IA map (PRs #120, #123 into `develop`).                                                                                            |
| `lawand2233`    | Opened the UI PRs #137, #140–#144 (wireframes, annotations, auth/dashboard/transfer/admin UI, flow diagrams) plus SRS section 3 (commit `dd6b62f`).                                                                                   |
| `ahmadAdilData` | The SRS requirements-traceability and change-control section (commit `39e652a`, PR #8 into `main`; numbered 7 in that commit, §8 in the current SRS); approved PRs #59 and #60 on 2026-12-10. No commit or PR on or after 2026-12-01. |

---

## 4. Diagram Pairs and PR Review Coverage

### 4.1 `.drawio` + `.png` inventory (68 tracked image/diagram files)

| Location                                  |  Pairs | Notes                                                                                                                                                                                                                              |
| :---------------------------------------- | -----: | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/architecture/`                      |      3 | `fig_1_high_level_block`, `fig_2_component_breakdown`, `fig_3_sequence_atomic_tx`                                                                                                                                                  |
| `docs/database/`                          |      3 | `erd-conceptual`, `erd-logical`, `erd-physical`                                                                                                                                                                                    |
| `docs/ui-ux/` (IA map)                    |      1 | `ia_map`                                                                                                                                                                                                                           |
| `docs/ui-ux/flows/`                       |      4 | `01`–`04` interaction flows                                                                                                                                                                                                        |
| `docs/ui-ux/wireframes/annotated/`        |     15 | annotated wireframes `01`–`15`                                                                                                                                                                                                     |
| **Total complete pairs**                  | **26** | No `.drawio` lacks its `.png`. For each pair, both files were last changed in the same commit.                                                                                                                                     |
| `docs/ui-ux/wireframes/` (base exports)   | 15 PNG | Paired with the HTML sources in `wireframes/sources/` (13 files; `07` and `10` are mobile exports of the `06` and `09` sources), as the [wireframes README](../ui-ux/wireframes/README.md) §1 and §2 document, not with `.drawio`. |
| `docs/secure_banking_usecase_diagram.png` |  1 PNG | Exception, see F4.                                                                                                                                                                                                                 |

Every `.png` and `.drawio` path that a tracked Markdown file links or names resolves to a tracked file (checked by script at the snapshot).

### 4.2 Review coverage on `develop`

The `Develop integration` ruleset (`refs/heads/develop`) requires 1 approving review, code-owner review, resolved review threads, and the required status checks. It has one bypass actor, `ahm4dd` (mode `always`). The approval requirement dates from the ruleset's creation on 2026-11-11, before the first PR into `develop`; the code-owner and status-check rules were added on 2026-12-11. The `Main release` ruleset has the same review rules and **no** bypass actor.

| PRs into `develop`  | Count | Note                                                                                                                                                                 |
| :------------------ | ----: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| With an approval    |    14 | 12 are teammates' PRs approved by `ahm4dd` (#61, #62, #64, #101, #102, #109, #114, #119, #140, #141, #143, #144); #59 and #60 are `ahm4dd`'s, approved by teammates. |
| Without an approval |    52 | 48 by `ahm4dd`, 2 by `Natheerjaff` (#120, #123), 2 by `lawand2233` (#137, #142). Merged without the required approval, which is consistent with the bypass.          |
| Total               |    66 |                                                                                                                                                                      |

None of the 18 PRs into `main` has an approving review. All were opened between 2026-11-11 and 2026-12-02, before the `Main release` ruleset was created (2026-12-11); no PR into `main` has been opened since.

---

## 5. Findings

Severity: **should-fix** means it affects the criteria of this issue or the release; **note** is informational. Nothing below was changed by this audit.

| #      | Severity   | Finding                                                                                                                                                                                                                                                                                                                      | Suggested owner action                                                                                                                                                                                      |
| :----- | :--------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F1** | should-fix | `ahmadAdilData` has one commit (2026-11-11), one merged PR into `main` (#8), and two approving reviews (#59, #60). There is no commit or PR since 2026-12-01. It meets "appears in the history" but is thin evidence of "active" for Sprint 3.                                                                               | ScrumMaster: decide whether this satisfies the course's per-member evidence, or assign a small reviewable item (for example a PR review) before the defense.                                                |
| **F2** | should-fix | The 12 commits behind `lawand2233`'s UI PRs (#137, #140–#144) are attributed by GitHub to a different login, `lawand55`, which is not a collaborator. On the contributor graph `lawand2233` shows 1 commit and 7 PRs, and `lawand55` shows 12 commits. The repository cannot show whether both logins are the same person.   | Ask the contributor. If both are theirs, link the commit email to the collaborator account (GitHub's email settings) or record the second login in the team roster; a `.mailmap` only fixes `git shortlog`. |
| **F3** | should-fix | 52 of 66 PRs into `develop` merged without an approving review although the ruleset requires one; the single bypass actor merged them. Four of these are teammates' PRs (#120, #123, #137, #142). For this audit "PR reviews" is therefore met for 14 PRs, not for the whole history.                                        | System Architects: accept and document the bypass as a solo-maintainer exception for the integration branch, or add a retrospective review. Do not remove the `Main release` rule: it has no bypass.        |
| **F4** | note       | `docs/secure_banking_usecase_diagram.drawio` exists only in the maintainer's checkout and is not committed. The committed `.png` is referenced by the SRS (Figure 7.1) and three other documents (the architecture specification, `api_contract.md`, `api_specification.md`). This is the one gap against "all pairs exist". | Recorded as a known exception. Committing the `.drawio` is a separate decision for the maintainer.                                                                                                          |
| **F5** | note       | The 15 base wireframe PNGs have no `.drawio`; their editable source is HTML under `wireframes/sources/` (documented in the wireframes README). The annotated set has full `.drawio` + `.png` pairs.                                                                                                                          | None; this is the documented design.                                                                                                                                                                        |

### Readiness note for `S3-28` (develop → main)

The `Main release` ruleset needs one approving review from a code owner who is not the PR author, resolved review threads, and the required status checks, with no bypass actor. A PR from `develop` authored by `ahm4dd` cannot be approved by `ahm4dd`, so the approval has to come from the other code owners of the touched paths. In `.github/CODEOWNERS`, `Honyar55` is an owner of every path except the SRS, which is owned by `Natheerjaff` and `ahmadAdilData`; `ahmadAdilData` also owns the default `*`, `docs/adr/`, `docs/standards/` and `.github/`. Plan that review before the rehearsal.

---

## 6. Reproducing the Numbers

Requires the GitHub CLI with read access to the repository.

```bash
# Collaborators (the six accounts)
gh api repos/ahm4dd/scmp401-2026-team-sigma/collaborators --jq '.[].login'

# Commits on develop with the resolved GitHub login and parent count (merge = 2 parents; the root commit has 0)
gh api --paginate "repos/ahm4dd/scmp401-2026-team-sigma/commits?sha=develop&per_page=100" \
  --jq '.[] | [.sha[0:7], (.author.login // "NO-LOGIN"), .commit.author.date[0:10], (.parents|length)] | @tsv'

# Every PR with its base branch, author, merger and reviews
gh pr list --state all --limit 300 \
  --json number,baseRefName,author,mergedBy,reviews,title

# Rulesets (required reviews, bypass actors)
gh api repos/ahm4dd/scmp401-2026-team-sigma/rulesets
```

Diagram pairs:

```bash
git ls-files | grep -E '\.(drawio|png)$' | sort
# a .drawio without a same-stem .png, and the commit that last changed each file of a pair:
git log -1 --format='%h' -- docs/ui-ux/ia_map.drawio docs/ui-ux/ia_map.png
```
