#!/usr/bin/env bash
# Enforces Rule 05: branch names, Conventional Commit subjects, PR title,
# "Closes #<issue>" in the PR body, issue ownership (ADR 0011), and Rule 00:
# no AI attribution in commits. Inputs arrive as environment variables so
# untrusted PR text is never interpolated into the shell.
#
# Required env: HEAD_REF, BASE_REF, PR_TITLE, PR_BODY, BASE_SHA, HEAD_SHA
# Optional env: PR_AUTHOR + GH_TOKEN (CI) enable the issue-ownership check.
set -euo pipefail

types='feat|fix|docs|refactor|test|chore|ci|perf|style|build|revert'
scopes='auth|accounts|risk|transfers|payments|admin|outbox|database|api-types|ui|web|standards|srs|arch|tests|release|repo|deps'
subject_re='^('"${types}"')\(('"${scopes}"')\)!?: [a-z0-9`].*[^.]$'
branch_re='^(feature|fix|docs|test|chore|ci|refactor|perf)/[a-z0-9]+(-[a-z0-9]+)*$'
max_len=72
# AI co-author trailers and "Generated with" lines (Rule 00). Human co-authors stay allowed.
ai_re='^(co-authored-by:.*(claude|anthropic|openai|codex|chatgpt|gemini|google-labs|copilot|opencode|cursor|devin|aider|windsurf|codeium)|.*generated (with|by) \[?(claude|codex|gemini|copilot|opencode|cursor|chatgpt))'
# Six commits from 2026-12-09/10 carry a Claude co-author trailer. They were merged into develop
# before the ban (PR #56, merge commit below) and cannot be rewritten without changing every later
# SHA on a protected branch. Only commits that are ancestors of that merge are exempt, so every
# commit made after it, including all new work, is still scanned.
ai_ban_commit='9d9ba4feeec50095bf47974db34878a29d481882'
status=0

error() {
  echo "::error::$1"
  status=1
}

check_subject() {
  local subject="$1" label="$2"
  if ((${#subject} > max_len)); then
    error "${label} is ${#subject} characters (max ${max_len}): ${subject}"
  fi
  if ! [[ ${subject} =~ ${subject_re} ]]; then
    error "${label} must be '<type>(<scope>): <lowercase summary>' without a trailing period: ${subject}"
  fi
}

# Branch name
if [[ ${BASE_REF} == 'main' ]]; then
  [[ ${HEAD_REF} == 'develop' ]] || error "PRs into main must come from develop (got '${HEAD_REF}')."
elif ! [[ ${HEAD_REF} =~ ${branch_re} ]]; then
  error "Branch '${HEAD_REF}' must match <type>/<kebab-topic>, e.g. feature/transfers-ordered-locks."
fi

# PR title
check_subject "${PR_TITLE}" 'PR title'

# Every non-merge commit in the PR
while IFS= read -r subject; do
  [[ -n ${subject} ]] && check_subject "${subject}" 'Commit subject'
done < <(git log --no-merges --format=%s "${BASE_SHA}..${HEAD_SHA}")

# No AI attribution in any commit message (merges included), except history that predates the ban
while IFS= read -r sha; do
  if git merge-base --is-ancestor "${sha}" "${ai_ban_commit}" 2>/dev/null; then
    continue
  fi
  # Read the message first: with pipefail, grep -q closing the pipe early would mask a match.
  message="$(git show -s --format=%B "${sha}")"
  if grep -Eiq "${ai_re}" <<<"${message}"; then
    error "Commit ${sha:0:7} credits an AI tool (Co-authored-by or 'Generated with'). Remove it: AI attribution is forbidden (Rule 00)."
  fi
done < <(git rev-list "${BASE_SHA}..${HEAD_SHA}")

# Issue link for PRs into develop
if [[ ${BASE_REF} == 'develop' ]]; then
  if ! grep -Eiq '(close[sd]?|fix(e[sd])?|resolve[sd]?) #[0-9]+' <<<"${PR_BODY}"; then
    error "PR body must link its issue with 'Closes #<issue>'."
  fi

  # The PR author must own every linked issue (claimed with `pnpm issue:start`).
  if [[ -n ${PR_AUTHOR:-} && -n ${GH_TOKEN:-} ]]; then
    while IFS= read -r issue; do
      [[ -n ${issue} ]] || continue
      assignees="$(gh issue view "${issue}" --json assignees --jq '[.assignees[].login] | join(" ")')"
      if ! [[ " ${assignees} " == *" ${PR_AUTHOR} "* ]]; then
        error "Issue #${issue} is not assigned to @${PR_AUTHOR} (assigned: ${assignees:-nobody}). Its owner opens the PR, or it is reassigned and claimed with 'pnpm issue:start ${issue}'; then re-run this check."
      fi
    done < <(grep -Eio '(close[sd]?|fix(e[sd])?|resolve[sd]?) #[0-9]+' <<<"${PR_BODY}" | grep -Eo '[0-9]+' | sort -u)
  fi
fi

if ((status == 0)); then
  echo 'All conventions satisfied.'
fi
exit "${status}"
